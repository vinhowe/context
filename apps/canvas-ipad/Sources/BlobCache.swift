import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import UIKit

enum BlobFetchResult: Sendable, Equatable {
  case loaded(Data, mime: String)
  case missing
  case corrupt
}

struct BlobUploadResult: Sendable, Equatable {
  let sha256: String
  let mime: String
  let byteLen: Int
  let uploadedRemote: Bool
}

enum BlobCacheError: LocalizedError, Sendable, Equatable {
  case tooLarge
  case unsupportedFormat
  case invalidResponse
  case httpError(Int)

  var errorDescription: String? {
    switch self {
    case .tooLarge:
      return "File exceeds 25 MB limit."
    case .unsupportedFormat:
      return "Unsupported image or PDF format."
    case .invalidResponse:
      return "Invalid server response."
    case .httpError(let status):
      return "Server error (\(status))."
    }
  }
}

private struct UploadBlobResponse: Decodable {
  let sha256: String
  let mime: String
  let byte_len: Int
}

/// Content-addressed (`sha256`) two-tier memory + `Library/Caches/CanvasBlobs` blob store.
actor BlobCache {
  static let shared = BlobCache()
  static let maxBlobBytes = 25 * 1024 * 1024
  private static let missingRetryCooldownSec: TimeInterval = 4.0

  private let baseURLProvider: @Sendable () -> String
  private let rootDir: URL
  private let urlSession: URLSession
  private let memoryCache = NSCache<NSString, NSData>()
  private var inFlight: [String: Task<BlobFetchResult, Never>] = [:]
  private var missingTimestamps: [String: Date] = [:]
  private var corruptDigests: Set<String> = []

  init(
    baseURLProvider: @escaping @Sendable () -> String = { CanvasSyncClient.httpBaseString() },
    cacheRootURL: URL? = nil,
    urlSession: URLSession? = nil
  ) {
    self.baseURLProvider = baseURLProvider
    if let cacheRootURL {
      self.rootDir = cacheRootURL
    } else {
      let caches =
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      self.rootDir = caches.appendingPathComponent("CanvasBlobs", isDirectory: true)
    }
    if let urlSession {
      self.urlSession = urlSession
    } else {
      let config = URLSessionConfiguration.default
      config.requestCachePolicy = .reloadIgnoringLocalCacheData
      config.timeoutIntervalForRequest = 30
      config.timeoutIntervalForResource = 120
      self.urlSession = URLSession(configuration: config)
    }
    self.memoryCache.totalCostLimit = 64 * 1024 * 1024
    self.memoryCache.countLimit = 128
  }

  static func isValidSha256(_ hex: String) -> Bool {
    guard hex.utf8.count == 64 else { return false }
    return hex.utf8.allSatisfy { b in
      (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66)
    }
  }

  static func sha256Hex(_ data: Data) -> String {
    let digest = SHA256.hash(data: data)
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  static func detectMediaMime(_ data: Data) -> String? {
    let count = data.count
    guard count >= 4 else { return nil }
    var header = [UInt8](repeating: 0, count: min(12, count))
    data.copyBytes(to: &header, count: header.count)

    if header.count >= 8,
      header[0] == 0x89, header[1] == 0x50, header[2] == 0x4E, header[3] == 0x47,
      header[4] == 0x0D, header[5] == 0x0A, header[6] == 0x1A, header[7] == 0x0A
    {
      return "image/png"
    }
    if header[0] == 0xFF, header[1] == 0xD8, header[2] == 0xFF {
      return "image/jpeg"
    }
    if header.count >= 12,
      header[0] == 0x52, header[1] == 0x49, header[2] == 0x46, header[3] == 0x46,
      header[8] == 0x57, header[9] == 0x45, header[10] == 0x42, header[11] == 0x50
    {
      return "image/webp"
    }
    if header.count >= 5,
      header[0] == 0x25, header[1] == 0x50, header[2] == 0x44, header[3] == 0x46, header[4] == 0x2D
    {
      return "application/pdf"
    }
    return nil
  }

  nonisolated static func decodeOrientedCGImage(from data: Data) -> CGImage? {
    if let src = CGImageSourceCreateWithData(data as CFData, nil),
      let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
      let rawOrientation = props[kCGImagePropertyOrientation] as? UInt32,
      rawOrientation != CGImagePropertyOrientation.up.rawValue
    {
      if let uiImage = UIImage(data: data), uiImage.size.width > 0, uiImage.size.height > 0 {
        let sourceAlphaInfo =
          uiImage.cgImage?.alphaInfo
          ?? CGImageSourceCreateImageAtIndex(src, 0, nil)?.alphaInfo
          ?? .last
        let hasAlpha: Bool
        switch sourceAlphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly:
          hasAlpha = true
        case .none, .noneSkipFirst, .noneSkipLast:
          hasAlpha = false
        @unknown default:
          hasAlpha = true
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = !hasAlpha
        format.preferredRange = .standard
        let renderer = UIGraphicsImageRenderer(size: uiImage.size, format: format)
        let rendered = renderer.image { _ in
          uiImage.draw(in: CGRect(origin: .zero, size: uiImage.size))
        }
        if let cg = rendered.cgImage {
          return cg
        }
      }
    }
    if let src = CGImageSourceCreateWithData(data as CFData, nil),
      let cg = CGImageSourceCreateImageAtIndex(src, 0, nil)
    {
      return cg
    }
    return UIImage(data: data)?.cgImage
  }

  func clearMissing(sha256: String) {
    let sha = sha256.lowercased()
    missingTimestamps.removeValue(forKey: sha)
    corruptDigests.remove(sha)
  }

  @discardableResult
  func putLocal(sha256 rawSha: String, data: Data) -> Bool {
    let sha = rawSha.lowercased()
    guard Self.isValidSha256(sha),
      !data.isEmpty,
      data.count <= Self.maxBlobBytes,
      Self.detectMediaMime(data) != nil,
      Self.sha256Hex(data) == sha
    else {
      return false
    }
    missingTimestamps.removeValue(forKey: sha)
    corruptDigests.remove(sha)
    memoryCache.setObject(data as NSData, forKey: sha as NSString, cost: data.count)
    writeDiskBlob(sha: sha, data: data)
    return true
  }

  func uploadAndSeed(_ data: Data) async throws -> BlobUploadResult {
    guard !data.isEmpty, data.count <= Self.maxBlobBytes else {
      throw BlobCacheError.tooLarge
    }
    guard let mime = Self.detectMediaMime(data) else {
      throw BlobCacheError.unsupportedFormat
    }
    let sha = Self.sha256Hex(data)
    _ = putLocal(sha256: sha, data: data)

    let base = baseURLProvider().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let url = URL(string: "\(base)/api/blobs") else {
      return BlobUploadResult(sha256: sha, mime: mime, byteLen: data.count, uploadedRemote: false)
    }

    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue(mime, forHTTPHeaderField: "Content-Type")
    req.httpBody = data

    do {
      let (respData, resp) = try await urlSession.data(for: req)
      guard let http = resp as? HTTPURLResponse else {
        throw BlobCacheError.invalidResponse
      }
      if http.statusCode == 413 {
        throw BlobCacheError.tooLarge
      }
      if http.statusCode == 400 {
        throw BlobCacheError.unsupportedFormat
      }
      guard (200..<300).contains(http.statusCode) else {
        throw BlobCacheError.httpError(http.statusCode)
      }
      if let decoded = try? JSONDecoder().decode(UploadBlobResponse.self, from: respData),
        decoded.sha256.lowercased() == sha
      {
        return BlobUploadResult(
          sha256: sha,
          mime: decoded.mime,
          byteLen: decoded.byte_len,
          uploadedRemote: true
        )
      }
      return BlobUploadResult(sha256: sha, mime: mime, byteLen: data.count, uploadedRemote: true)
    } catch let err as BlobCacheError {
      throw err
    } catch {
      // Offline / unreachable server: keep local seed so offline canvas import renders immediately.
      return BlobUploadResult(sha256: sha, mime: mime, byteLen: data.count, uploadedRemote: false)
    }
  }

  func fetch(sha256 rawSha: String) async -> BlobFetchResult {
    let sha = rawSha.lowercased()
    guard Self.isValidSha256(sha) else {
      return .corrupt
    }
    if corruptDigests.contains(sha) {
      return .corrupt
    }
    if let cached = memoryCache.object(forKey: sha as NSString) {
      let data = cached as Data
      if let mime = Self.detectMediaMime(data) {
        return .loaded(data, mime: mime)
      }
      memoryCache.removeObject(forKey: sha as NSString)
    }
    if let diskResult = readDiskBlob(sha: sha) {
      return diskResult
    }
    if let missingAt = missingTimestamps[sha],
      Date().timeIntervalSince(missingAt) < Self.missingRetryCooldownSec
    {
      return .missing
    }
    if let existingTask = inFlight[sha] {
      return await existingTask.value
    }

    let base = baseURLProvider().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let session = urlSession
    let task = Task<BlobFetchResult, Never> {
      guard let url = URL(string: "\(base)/api/blobs/\(sha)") else {
        return .missing
      }
      var req = URLRequest(url: url)
      req.httpMethod = "GET"
      do {
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
          return .missing
        }
        if http.statusCode == 404 || http.statusCode == 403 || http.statusCode == 400 {
          return .missing
        }
        guard http.statusCode == 200 else {
          return .missing
        }
        guard !data.isEmpty,
          data.count <= Self.maxBlobBytes,
          Self.sha256Hex(data) == sha,
          let mime = Self.detectMediaMime(data)
        else {
          return .corrupt
        }
        return .loaded(data, mime: mime)
      } catch {
        return .missing
      }
    }

    inFlight[sha] = task
    let result = await task.value
    inFlight.removeValue(forKey: sha)

    switch result {
    case .loaded(let data, _):
      _ = putLocal(sha256: sha, data: data)
    case .missing:
      missingTimestamps[sha] = Date()
    case .corrupt:
      corruptDigests.insert(sha)
    }
    return result
  }

  private func blobFileURL(for sha: String) -> (shardDir: URL, fileURL: URL) {
    let prefix = String(sha.prefix(2))
    let shardDir = rootDir.appendingPathComponent(prefix, isDirectory: true)
    let fileURL = shardDir.appendingPathComponent(sha, isDirectory: false)
    return (shardDir, fileURL)
  }

  private func markExcludedFromBackup(_ url: URL) {
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? target.setResourceValues(values)
  }

  private func writeDiskBlob(sha: String, data: Data) {
    let fm = FileManager.default
    let (shardDir, fileURL) = blobFileURL(for: sha)
    if !fm.fileExists(atPath: rootDir.path) {
      try? fm.createDirectory(at: rootDir, withIntermediateDirectories: true)
      markExcludedFromBackup(rootDir)
    }
    if !fm.fileExists(atPath: shardDir.path) {
      try? fm.createDirectory(at: shardDir, withIntermediateDirectories: true)
      markExcludedFromBackup(shardDir)
    }
    do {
      try data.write(to: fileURL, options: [.atomic])
      markExcludedFromBackup(fileURL)
    } catch {
      // Non-fatal: memory cache still retains the validated blob.
    }
  }

  private func readDiskBlob(sha: String) -> BlobFetchResult? {
    let (_, fileURL) = blobFileURL(for: sha)
    guard FileManager.default.fileExists(atPath: fileURL.path) else {
      return nil
    }
    guard let data = try? Data(contentsOf: fileURL),
      !data.isEmpty,
      data.count <= Self.maxBlobBytes,
      Self.sha256Hex(data) == sha,
      let mime = Self.detectMediaMime(data)
    else {
      try? FileManager.default.removeItem(at: fileURL)
      return nil
    }
    memoryCache.setObject(data as NSData, forKey: sha as NSString, cost: data.count)
    return .loaded(data, mime: mime)
  }
}
