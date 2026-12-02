import CoreGraphics
import Foundation
import MetalKit

/// `@MainActor` Metal texture caches for zoom-bucketed PDF pages and safe widget snapshot data URLs.
@MainActor
final class MetalPdfSnapshotCache {
  private static let maxCachedTextures = 64
  private static let maxSnapshotBytes = 512 * 1024
  private static let missingRetryCooldownSec: TimeInterval = 4.0

  private enum AssetStatus {
    case missing(Date)
    case corrupt
  }

  private let device: MTLDevice
  private let uploadQueue: MTLCommandQueue?
  private let isLinearTarget: Bool
  private let blobCache: BlobCache
  private let pdfRasterizer: PdfRasterizer
  private let onNeedsRedraw: @MainActor () -> Void
  private let onReportStatus: @MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void
  private let onSetHeadroom: @MainActor (_ texture: MTLTexture, _ headroom: Float) -> Void
  private let onRemoveHeadroom: @MainActor (_ texture: MTLTexture) -> Void

  private var pdfBuckets: [String: (bucket: Int, texture: MTLTexture)] = [:]
  private var pdfLru: [String] = []
  private var pdfFailedStates: [String: AssetStatus] = [:]

  private var snapshotTextures: [String: MTLTexture] = [:]
  private var snapshotLru: [String] = []
  private var snapshotFailed: Set<String> = []
  private var inFlightSnapshots: Set<String> = []

  init(
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    isLinearTarget: Bool,
    blobCache: BlobCache,
    pdfRasterizer: PdfRasterizer,
    onNeedsRedraw: @escaping @MainActor () -> Void,
    onReportStatus: @escaping @MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void,
    onSetHeadroom: @escaping @MainActor (_ texture: MTLTexture, _ headroom: Float) -> Void,
    onRemoveHeadroom: @escaping @MainActor (_ texture: MTLTexture) -> Void
  ) {
    self.device = device
    self.uploadQueue = uploadQueue
    self.isLinearTarget = isLinearTarget
    self.blobCache = blobCache
    self.pdfRasterizer = pdfRasterizer
    self.onNeedsRedraw = onNeedsRedraw
    self.onReportStatus = onReportStatus
    self.onSetHeadroom = onSetHeadroom
    self.onRemoveHeadroom = onRemoveHeadroom
  }

  func debugHasPdfTexture(sha256: String, pageIndex: UInt32) -> Bool {
    pdfBuckets["\(sha256.lowercased()):\(pageIndex)"] != nil
  }

  func resolvePdfPage(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(),
      BlobCache.isValidSha256(rawSha),
      let pageIndex = asset.page_index
    else {
      if let badSha = asset.sha256, !badSha.isEmpty {
        onReportStatus(badSha, asset.page_index, "error")
      }
      return (MetalImagePass.stateCorrupt, nil)
    }
    let key = "\(rawSha):\(pageIndex)"
    let (bucket, _, _) = PdfRasterizer.bucketedTargetSize(
      worldWidth: asset.world_width,
      worldHeight: asset.world_height,
      targetPxW: asset.target_px_w,
      targetPxH: asset.target_px_h
    )

    let prior = pdfBuckets[key]
    if let prior, prior.bucket >= bucket {
      pdfRasterizer.cancelPending(sha256: rawSha, pageIndex: Int(pageIndex))
      touchLru(&pdfLru, key: key)
      onReportStatus(rawSha, pageIndex, "loaded")
      return (MetalImagePass.stateTexture, prior.texture)
    }

    if prior == nil, let failed = pdfFailedStates[key] {
      switch failed {
      case .corrupt:
        onReportStatus(rawSha, pageIndex, "error")
        return (MetalImagePass.stateCorrupt, nil)
      case .missing(let failedAt):
        if Date().timeIntervalSince(failedAt) < Self.missingRetryCooldownSec {
          onReportStatus(rawSha, pageIndex, "missing")
          return (MetalImagePass.stateMissing, nil)
        }
        pdfFailedStates.removeValue(forKey: key)
      }
    }

    pdfRasterizer.requestPageCGImage(
      sha256: rawSha,
      pageIndex: Int(pageIndex),
      worldWidth: asset.world_width,
      worldHeight: asset.world_height,
      targetPxW: asset.target_px_w,
      targetPxH: asset.target_px_h,
      hasPriorTexture: prior != nil,
      blobCache: blobCache,
      onReady: { [weak self] readyBucket, cgImage in
        guard let self else { return }
        let devBox = MetalSendableBox(value: self.device)
        let queueBox = MetalSendableBox(value: self.uploadQueue)
        let imgBox = MetalSendableBox(value: cgImage)
        let linearTarget = self.isLinearTarget
        Task { @MainActor [weak self] in
          let built = await Task.detached(priority: .userInitiated) {
            autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float)>? in
              guard let res = MetalTextureUploader.buildTextureOffMainThread(
                from: imgBox.value,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              ) else {
                return nil
              }
              return MetalSendableBox(value: res)
            }
          }.value
          guard let self else { return }
          guard let (tex, headroom) = built?.value else {
            self.pdfFailedStates[key] = .corrupt
            self.onReportStatus(rawSha, pageIndex, "error")
            self.onNeedsRedraw()
            return
          }
          self.pdfFailedStates.removeValue(forKey: key)
          self.onSetHeadroom(tex, headroom)
          self.storePdfTexture(tex, bucket: readyBucket, for: key)
          self.onReportStatus(rawSha, pageIndex, "loaded")
          self.onNeedsRedraw()
        }
      },
      onStatus: { [weak self] status in
        guard let self else { return }
        self.pdfFailedStates[key] = (status == .corrupt) ? .corrupt : .missing(Date())
        self.onReportStatus(rawSha, pageIndex, (status == .corrupt) ? "error" : "missing")
        self.onNeedsRedraw()
      }
    )

    if let prior {
      touchLru(&pdfLru, key: key)
      onReportStatus(rawSha, pageIndex, "loaded")
      return (MetalImagePass.stateTexture, prior.texture)
    }
    onReportStatus(rawSha, pageIndex, "loading")
    return (MetalImagePass.stateLoading, nil)
  }

  func resolveWidgetSnapshot(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let url = asset.data_url, !url.isEmpty else {
      return (MetalImagePass.stateMissing, nil)
    }
    if let cached = snapshotTextures[url] {
      touchLru(&snapshotLru, key: url)
      return (MetalImagePass.stateTexture, cached)
    }
    if snapshotFailed.contains(url) {
      return (MetalImagePass.stateCorrupt, nil)
    }
    guard Self.isSafeSnapshotDataUrl(url),
      let comma = url.firstIndex(of: ",")
    else {
      snapshotFailed.insert(url)
      return (MetalImagePass.stateCorrupt, nil)
    }
    let header = url[..<comma].lowercased()
    guard header == "data:image/png;base64"
      || header == "data:image/jpeg;base64"
      || header == "data:image/webp;base64"
      || header == "data:image/avif;base64"
    else {
      snapshotFailed.insert(url)
      return (MetalImagePass.stateCorrupt, nil)
    }
    let b64 = String(url[url.index(after: comma)...])
    if !inFlightSnapshots.contains(url) {
      inFlightSnapshots.insert(url)
      let devBox = MetalSendableBox(value: device)
      let queueBox = MetalSendableBox(value: uploadQueue)
      let linearTarget = isLinearTarget
      Task { @MainActor [weak self] in
        let built = await Task.detached(priority: .userInitiated) {
          autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float)>? in
            guard let data = Data(base64Encoded: b64),
              let cgImage = BlobCache.decodeOrientedCGImage(from: data),
              let res = MetalTextureUploader.buildTextureOffMainThread(
                from: cgImage,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              )
            else {
              return nil
            }
            return MetalSendableBox(value: res)
          }
        }.value
        guard let self else { return }
        self.inFlightSnapshots.remove(url)
        if let (tex, headroom) = built?.value {
          self.onSetHeadroom(tex, headroom)
          self.storeSnapshotTexture(tex, for: url)
        } else {
          self.snapshotFailed.insert(url)
        }
        self.onNeedsRedraw()
      }
    }
    return (MetalImagePass.stateLoading, nil)
  }

  func handleMemoryWarning() {
    for entry in pdfBuckets.values {
      onRemoveHeadroom(entry.texture)
    }
    pdfBuckets.removeAll()
    pdfLru.removeAll()
    for tex in snapshotTextures.values {
      onRemoveHeadroom(tex)
    }
    snapshotTextures.removeAll()
    snapshotLru.removeAll()
  }

  func dispose() {
    handleMemoryWarning()
    pdfFailedStates.removeAll()
    snapshotFailed.removeAll()
    inFlightSnapshots.removeAll()
  }

  private func storePdfTexture(_ tex: MTLTexture, bucket: Int, for key: String) {
    if let prev = pdfBuckets[key]?.texture, ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      onRemoveHeadroom(prev)
    }
    pdfBuckets[key] = (bucket: bucket, texture: tex)
    touchLru(&pdfLru, key: key)
    while pdfLru.count > Self.maxCachedTextures {
      let oldest = pdfLru.removeFirst()
      if let evicted = pdfBuckets.removeValue(forKey: oldest)?.texture {
        onRemoveHeadroom(evicted)
      }
    }
  }

  private func storeSnapshotTexture(_ tex: MTLTexture, for key: String) {
    if let prev = snapshotTextures[key], ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      onRemoveHeadroom(prev)
    }
    snapshotTextures[key] = tex
    touchLru(&snapshotLru, key: key)
    while snapshotLru.count > Self.maxCachedTextures {
      let oldest = snapshotLru.removeFirst()
      if let evicted = snapshotTextures.removeValue(forKey: oldest) {
        onRemoveHeadroom(evicted)
      }
    }
  }

  private func touchLru(_ lru: inout [String], key: String) {
    lru.removeAll { $0 == key }
    lru.append(key)
  }

  // MARK: - Widget Snapshot URL Safety (Parity with WidgetOverlayView & canvas-schema)

  private static func hexNibble(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 0x30...0x39: return byte - 0x30
    case 0x61...0x66: return byte - 0x61 + 10
    case 0x41...0x46: return byte - 0x41 + 10
    default: return nil
    }
  }

  private static func percentDecodeLossy(_ input: String) -> String {
    let bytes = Array(input.utf8)
    var out: [UInt8] = []
    out.reserveCapacity(bytes.count)
    var idx = 0
    while idx < bytes.count {
      if bytes[idx] == 0x25, idx + 2 < bytes.count,
        let d1 = hexNibble(bytes[idx + 1]),
        let d2 = hexNibble(bytes[idx + 2])
      {
        out.append((d1 << 4) | d2)
        idx += 3
      } else {
        out.append(bytes[idx])
        idx += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func isSafeSvgFragment(_ lower: String) -> Bool {
    let blocked = [
      "<script", "<foreignobject", "<iframe", "<object", "<embed",
      "<use", "<set", "<animate", "&#", "javascript:", "vbscript:",
      "data:text/html", "text/html",
    ]
    if blocked.contains(where: { lower.contains($0) }) {
      return false
    }
    return lower.range(of: "(?:^|[^a-z0-9_-])on[a-z]+\\s*=", options: .regularExpression) == nil
  }

  private static func isSafeInlineSvgHeader(_ headerLower: String) -> Bool {
    let parts = headerLower.split(separator: ";", omittingEmptySubsequences: false).map {
      $0.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard parts.first == "data:image/svg+xml" else { return false }
    return parts.dropFirst().allSatisfy { param in
      !param.contains("base64") && (param == "charset=utf-8" || param == "utf8")
    }
  }

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    guard !url.isEmpty, url.utf8.count <= maxSnapshotBytes, let comma = url.firstIndex(of: ",")
    else {
      return false
    }
    let headerLower = url[..<comma].lowercased()
    let payload = String(url[url.index(after: comma)...])
    guard !payload.isEmpty else { return false }
    if headerLower == "data:image/png;base64"
      || headerLower == "data:image/jpeg;base64"
      || headerLower == "data:image/webp;base64"
      || headerLower == "data:image/avif;base64"
    {
      return payload.unicodeScalars.allSatisfy {
        ($0.value >= 65 && $0.value <= 90)
          || ($0.value >= 97 && $0.value <= 122)
          || ($0.value >= 48 && $0.value <= 57)
          || $0 == "+" || $0 == "/" || $0 == "="
      }
    }
    guard isSafeInlineSvgHeader(headerLower) else { return false }
    if !isSafeSvgFragment(payload.lowercased()) { return false }
    var cur = payload
    for _ in 0..<3 {
      let next = percentDecodeLossy(cur)
      if next == cur { break }
      if !isSafeSvgFragment(next.lowercased()) { return false }
      cur = next
    }
    return true
  }
}
