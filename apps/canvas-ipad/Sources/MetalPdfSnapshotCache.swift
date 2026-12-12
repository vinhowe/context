import CoreGraphics
import CryptoKit
import Foundation
import MetalKit

/// `@MainActor` Metal texture caches for zoom-bucketed PDF pages and safe widget snapshot data URLs.
@MainActor
final class MetalPdfSnapshotCache {
  private static let allowedSnapshotHeaders: Set<String> = [
    "data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64", "data:image/avif;base64",
  ]

  private let uploader: MetalTextureUploadTarget
  private let blobCache: BlobCache
  private let pdfRasterizer: PdfRasterizer
  private weak var host: (any MetalImageAssetHost)?

  private let pdfStore: MetalLruTextureStore<String, Int>
  private let snapshotStore: MetalLruTextureStore<UInt64, Void>
  private var inFlightSnapshots: Set<UInt64> = []
  private var lastSnapshotEpoch: UInt64 = 0
  private var snapshotKeyByTextureId: [UInt32: UInt64] = [:]

  init(
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    isLinearTarget: Bool,
    blobCache: BlobCache,
    pdfRasterizer: PdfRasterizer,
    host: any MetalImageAssetHost
  ) {
    self.uploader = MetalTextureUploadTarget(device: device, uploadQueue: uploadQueue, isLinearTarget: isLinearTarget)
    self.blobCache = blobCache
    self.pdfRasterizer = pdfRasterizer
    self.host = host
    let onEvict: @MainActor (MTLTexture) -> Void = { [weak host] tex in host?.imageAssetDidEvict(tex) }
    self.pdfStore = MetalLruTextureStore(onEvict: onEvict)
    self.snapshotStore = MetalLruTextureStore(onEvict: onEvict)
  }

  func debugHasPdfTexture(sha256: String, pageIndex: UInt32) -> Bool {
    pdfStore.contains("\(sha256.lowercased()):\(pageIndex)")
  }

  func resolvePdfPage(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(), BlobCache.isValidSha256(rawSha), let pageIndex = asset.page_index else {
      if let badSha = asset.sha256, !badSha.isEmpty {
        host?.imageAssetReportStatus(sha256: badSha, pageIndex: asset.page_index, status: "error")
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

    let prior = pdfStore[key]
    if let prior, prior.meta >= bucket {
      pdfRasterizer.cancelPending(sha256: rawSha, pageIndex: Int(pageIndex))
      pdfStore.touch(key)
      host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
      return (MetalImagePass.stateTexture, prior.texture)
    }
    if prior == nil, let failed = pdfStore.activeFailure(for: key) {
      host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: failed.statusLabel)
      return (failed.passState, nil)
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
        let uploader = self.uploader
        let imgBox = MetalSendableBox(value: cgImage)
        Task { @MainActor [weak self] in
          let built = await uploader.buildOffMainThread { imgBox.value }
          guard let self else { return }
          if let (tex, headroom) = built {
            self.host?.imageAssetSetHeadroom(tex, headroom: headroom)
            self.pdfStore.store(tex, meta: readyBucket, for: key)
            self.host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
          } else {
            self.pdfStore.markCorrupt(key)
            self.host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: "error")
          }
          self.host?.imageAssetNeedsRedraw()
        }
      },
      onStatus: { [weak self] status in
        guard let self else { return }
        if status == .corrupt { self.pdfStore.markCorrupt(key) } else { self.pdfStore.markMissing(key) }
        self.host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: status == .corrupt ? "error" : "missing")
        self.host?.imageAssetNeedsRedraw()
      }
    )

    if let prior {
      pdfStore.touch(key)
      host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
      return (MetalImagePass.stateTexture, prior.texture)
    }
    host?.imageAssetReportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loading")
    return (MetalImagePass.stateLoading, nil)
  }

  private static func snapshotDigestKey(for url: String) -> UInt64 {
    let acc = SHA256.hash(data: Data(url.utf8)).prefix(8).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    return acc == 0 ? 1 : acc
  }

  private func resolveSnapshotKey(for asset: CanvasImageAssetDescriptor, epoch: UInt64) -> UInt64? {
    if let h = asset.data_url_hash, h != 0 { return h }
    guard let url = asset.data_url, !url.isEmpty else { return nil }
    guard epoch > 0 else { return Self.snapshotDigestKey(for: url) }
    if epoch != lastSnapshotEpoch {
      snapshotKeyByTextureId.removeAll(keepingCapacity: true)
      lastSnapshotEpoch = epoch
    }
    if let cachedKey = snapshotKeyByTextureId[asset.texture_id] { return cachedKey }
    let key = Self.snapshotDigestKey(for: url)
    snapshotKeyByTextureId[asset.texture_id] = key
    return key
  }

  func resolveWidgetSnapshot(_ asset: CanvasImageAssetDescriptor, epoch: UInt64 = 0) -> (UInt32, MTLTexture?) {
    guard let key = resolveSnapshotKey(for: asset, epoch: epoch) else { return (MetalImagePass.stateMissing, nil) }
    if let cached = snapshotStore[key] {
      snapshotStore.touch(key)
      return (MetalImagePass.stateTexture, cached.texture)
    }
    if let failed = snapshotStore.activeFailure(for: key) { return (failed.passState, nil) }
    if inFlightSnapshots.contains(key) { return (MetalImagePass.stateLoading, nil) }
    guard let url = asset.data_url ?? host?.imageAssetSnapshotDataUrl(forTextureId: asset.texture_id), !url.isEmpty else {
      return (MetalImagePass.stateMissing, nil)
    }
    guard Self.isSafeSnapshotDataUrl(url),
      let comma = url.firstIndex(of: ","),
      Self.allowedSnapshotHeaders.contains(url[..<comma].lowercased())
    else {
      snapshotStore.markCorrupt(key)
      return (MetalImagePass.stateCorrupt, nil)
    }
    let b64 = String(url[url.index(after: comma)...])
    inFlightSnapshots.insert(key)
    let uploader = self.uploader
    Task { @MainActor [weak self] in
      let built = await uploader.buildOffMainThread {
        Data(base64Encoded: b64).flatMap { BlobCache.decodeOrientedCGImage(from: $0) }
      }
      guard let self else { return }
      self.inFlightSnapshots.remove(key)
      if let (tex, headroom) = built {
        self.host?.imageAssetSetHeadroom(tex, headroom: headroom)
        self.snapshotStore.store(tex, for: key)
      } else {
        self.snapshotStore.markCorrupt(key)
      }
      self.host?.imageAssetNeedsRedraw()
    }
    return (MetalImagePass.stateLoading, nil)
  }

  func handleMemoryWarning() {
    pdfStore.removeAllTextures()
    snapshotStore.removeAllTextures()
    snapshotKeyByTextureId.removeAll()
    lastSnapshotEpoch = 0
  }

  func dispose() {
    pdfStore.removeAll()
    snapshotStore.removeAll()
    snapshotKeyByTextureId.removeAll()
    lastSnapshotEpoch = 0
    inFlightSnapshots.removeAll()
  }

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(url)
  }
}
