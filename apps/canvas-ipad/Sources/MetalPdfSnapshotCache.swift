import CoreGraphics
import CryptoKit
import Foundation
import MetalKit

/// `@MainActor` Metal texture caches for zoom-bucketed PDF pages and safe widget snapshot data URLs.
@MainActor
final class MetalPdfSnapshotCache {
  private static let maxCachedTextures = 64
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
  var onFetchSnapshotDataUrl: (@MainActor (_ textureId: UInt32) -> String?)? = nil

  private var pdfBuckets: [String: (bucket: Int, texture: MTLTexture)] = [:]
  private var pdfLru: [String] = []
  private var pdfFailedStates: [String: AssetStatus] = [:]

  private var snapshotTextures: [UInt64: MTLTexture] = [:]
  private var snapshotLru: [UInt64] = []
  private var snapshotFailed: Set<UInt64> = []
  private var inFlightSnapshots: Set<UInt64> = []
  private var lastSnapshotEpoch: UInt64 = 0
  private var snapshotKeyByTextureId: [UInt32: UInt64] = [:]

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

  private static func snapshotDigestKey(for url: String) -> UInt64 {
    let digest = SHA256.hash(data: Data(url.utf8))
    var acc: UInt64 = 0
    for byte in digest.prefix(8) {
      acc = (acc << 8) | UInt64(byte)
    }
    return acc == 0 ? 1 : acc
  }

  private func resolveSnapshotKey(for asset: CanvasImageAssetDescriptor, epoch: UInt64) -> UInt64? {
    if let h = asset.data_url_hash, h != 0 {
      return h
    }
    guard let url = asset.data_url, !url.isEmpty else { return nil }
    if epoch > 0 {
      if epoch != lastSnapshotEpoch {
        snapshotKeyByTextureId.removeAll(keepingCapacity: true)
        lastSnapshotEpoch = epoch
      }
      if let cachedKey = snapshotKeyByTextureId[asset.texture_id] {
        return cachedKey
      }
      let key = Self.snapshotDigestKey(for: url)
      snapshotKeyByTextureId[asset.texture_id] = key
      return key
    }
    return Self.snapshotDigestKey(for: url)
  }

  func resolveWidgetSnapshot(_ asset: CanvasImageAssetDescriptor, epoch: UInt64 = 0) -> (UInt32, MTLTexture?) {
    guard let key = resolveSnapshotKey(for: asset, epoch: epoch) else {
      return (MetalImagePass.stateMissing, nil)
    }
    if let cached = snapshotTextures[key] {
      touchLru(&snapshotLru, key: key)
      return (MetalImagePass.stateTexture, cached)
    }
    if snapshotFailed.contains(key) {
      return (MetalImagePass.stateCorrupt, nil)
    }
    if inFlightSnapshots.contains(key) {
      return (MetalImagePass.stateLoading, nil)
    }
    guard let url = asset.data_url ?? onFetchSnapshotDataUrl?(asset.texture_id), !url.isEmpty else {
      return (MetalImagePass.stateMissing, nil)
    }
    guard Self.isSafeSnapshotDataUrl(url),
      let comma = url.firstIndex(of: ",")
    else {
      snapshotFailed.insert(key)
      return (MetalImagePass.stateCorrupt, nil)
    }
    let header = url[..<comma].lowercased()
    guard header == "data:image/png;base64"
      || header == "data:image/jpeg;base64"
      || header == "data:image/webp;base64"
      || header == "data:image/avif;base64"
    else {
      snapshotFailed.insert(key)
      return (MetalImagePass.stateCorrupt, nil)
    }
    let b64 = String(url[url.index(after: comma)...])
    inFlightSnapshots.insert(key)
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
      self.inFlightSnapshots.remove(key)
      if let (tex, headroom) = built?.value {
        self.onSetHeadroom(tex, headroom)
        self.storeSnapshotTexture(tex, for: key)
      } else {
        self.snapshotFailed.insert(key)
      }
      self.onNeedsRedraw()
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
    snapshotKeyByTextureId.removeAll()
    lastSnapshotEpoch = 0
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

  private func storeSnapshotTexture(_ tex: MTLTexture, for key: UInt64) {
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

  private func touchLru<K: Equatable>(_ lru: inout [K], key: K) {
    if lru.last == key { return }
    lru.removeAll { $0 == key }
    lru.append(key)
  }

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(url)
  }
}
