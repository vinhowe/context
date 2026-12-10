import CoreGraphics
import Foundation
import MetalKit

/// Pure zoom-aware photo LOD bucket and hysteresis policy shared conceptually with WebGPU `photo-lod.ts`.
enum PhotoLodPolicy {
  nonisolated static let buckets: [Int] = [128, 256, 512, 1024, 2048, 4096]
  nonisolated static let defaultBucket = 1024
  nonisolated static let upgradeHysteresis: Double = 1.15
  nonisolated static let maxCachedTextures = 256
  nonisolated static let maxCachedImageBytes = 256 * 1024 * 1024
  nonisolated static let missingRetryCooldownSec: TimeInterval = 4.0
  nonisolated static let upgradeDebounceNs: UInt64 = 120_000_000

  nonisolated static func selectBucket(
    targetPxW: UInt32,
    targetPxH: UInt32,
    maxDim: Int = BlobCache.maxWorkingImageDim
  ) -> Int {
    let clampedMax = max(buckets.first ?? 256, maxDim)
    let reqMax = max(Int(targetPxW), Int(targetPxH))
    guard reqMax > 0 else { return min(defaultBucket, clampedMax) }
    let cappedReq = min(reqMax, clampedMax)
    return buckets.first(where: { $0 >= cappedReq }) ?? clampedMax
  }

  nonisolated static func upgradeBucketIfNeeded(
    currentBucket: Int,
    reachedCeiling: Bool,
    targetPxW: UInt32,
    targetPxH: UInt32,
    maxDim: Int = BlobCache.maxWorkingImageDim
  ) -> Int? {
    guard !reachedCeiling else { return nil }
    let reqMax = max(Int(targetPxW), Int(targetPxH))
    guard reqMax > 0 else { return nil }
    let desired = selectBucket(targetPxW: targetPxW, targetPxH: targetPxH, maxDim: maxDim)
    guard desired > currentBucket, Double(reqMax) > Double(currentBucket) * upgradeHysteresis else { return nil }
    return desired
  }
}

/// `@MainActor` zoom-bucketed Metal photo cache with visible-priority coalesced 1-at-a-time off-main-thread
/// ImageIO + mipmap uploads and non-visible-first VRAM-budgeted LRU eviction.
@MainActor
final class MetalImageTextureCache {
  private struct PhotoMeta {
    let bucket: Int
    let reachedCeiling: Bool
  }

  private let uploader: MetalTextureUploadTarget
  private let blobCache: BlobCache
  private let upgradeDebounceNs: UInt64
  private let onNeedsRedraw: @MainActor () -> Void
  private let onReportStatus: @MainActor (_ sha256: String, _ status: String) -> Void
  private let onSetHeadroom: @MainActor (_ texture: MTLTexture, _ headroom: Float) -> Void
  private let store: MetalLruTextureStore<String, PhotoMeta>

  private var visibleKeys: Set<String> = []
  private var desiredBucketByKey: [String: Int] = [:]
  private var pendingInitialKeys: [String] = []
  private var pendingUpgradeKeys: [String] = []
  private var pendingDebounceTasks: [String: Task<Void, Never>] = [:]
  private var activeDecodeKey: String?
  private var activeDecodeBucket: Int = 0

  init(
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    isLinearTarget: Bool,
    blobCache: BlobCache,
    upgradeDebounceNs: UInt64 = PhotoLodPolicy.upgradeDebounceNs,
    onNeedsRedraw: @escaping @MainActor () -> Void,
    onReportStatus: @escaping @MainActor (_ sha256: String, _ status: String) -> Void,
    onSetHeadroom: @escaping @MainActor (_ texture: MTLTexture, _ headroom: Float) -> Void,
    onRemoveHeadroom: @escaping @MainActor (_ texture: MTLTexture) -> Void
  ) {
    self.uploader = MetalTextureUploadTarget(device: device, uploadQueue: uploadQueue, isLinearTarget: isLinearTarget)
    self.blobCache = blobCache
    self.upgradeDebounceNs = upgradeDebounceNs
    self.onNeedsRedraw = onNeedsRedraw
    self.onReportStatus = onReportStatus
    self.onSetHeadroom = onSetHeadroom
    self.store = MetalLruTextureStore(
      maxCount: PhotoLodPolicy.maxCachedTextures,
      maxBytes: PhotoLodPolicy.maxCachedImageBytes,
      retryCooldownSec: PhotoLodPolicy.missingRetryCooldownSec,
      onEvict: onRemoveHeadroom
    )
  }

  func beginFrame(visibleImageShas: Set<String>) {
    visibleKeys = visibleImageShas
    for (sha, task) in pendingDebounceTasks where !visibleKeys.contains(sha) {
      task.cancel()
      pendingDebounceTasks.removeValue(forKey: sha)
    }
    pendingUpgradeKeys.removeAll { !visibleKeys.contains($0) }
  }

  func debugHasTexture(sha256: String) -> Bool { store.contains(sha256.lowercased()) }
  func debugTextureLodBucket(sha256: String) -> Int? { store[sha256.lowercased()]?.meta.bucket }
  func debugTotalBytes() -> Int { store.totalBytes }
  func handleMemoryWarning() { store.evictDownTo(2, protectedKeys: visibleKeys) }

  func debugTexturePixelSize(sha256: String) -> (Int, Int)? {
    store[sha256.lowercased()].map { ($0.texture.width, $0.texture.height) }
  }

  func resolve(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(), BlobCache.isValidSha256(rawSha) else {
      if let badSha = asset.sha256, !badSha.isEmpty { onReportStatus(badSha, "error") }
      return (MetalImagePass.stateCorrupt, nil)
    }
    let desiredBucket = PhotoLodPolicy.selectBucket(targetPxW: asset.target_px_w, targetPxH: asset.target_px_h)
    desiredBucketByKey[rawSha] = max(desiredBucketByKey[rawSha] ?? 0, desiredBucket)

    if let cached = store[rawSha] {
      store.touch(rawSha)
      onReportStatus(rawSha, "loaded")
      if let upgradeBucket = PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: cached.meta.bucket,
        reachedCeiling: cached.meta.reachedCeiling,
        targetPxW: asset.target_px_w,
        targetPxH: asset.target_px_h
      ) {
        desiredBucketByKey[rawSha] = upgradeBucket
        scheduleUpgrade(sha: rawSha, targetBucket: upgradeBucket)
      }
      return (MetalImagePass.stateTexture, cached.texture)
    }

    if let failed = store.activeFailure(for: rawSha) {
      onReportStatus(rawSha, failed.statusLabel)
      return (failed.passState, nil)
    }

    enqueueInitial(sha: rawSha)
    onReportStatus(rawSha, "loading")
    return (MetalImagePass.stateLoading, nil)
  }

  func dispose() {
    for task in pendingDebounceTasks.values { task.cancel() }
    pendingDebounceTasks.removeAll()
    store.removeAll()
    visibleKeys.removeAll()
    desiredBucketByKey.removeAll()
    pendingInitialKeys.removeAll()
    pendingUpgradeKeys.removeAll()
    activeDecodeKey = nil
    activeDecodeBucket = 0
  }

  private func enqueueInitial(sha: String) {
    guard activeDecodeKey != sha, !pendingInitialKeys.contains(sha) else { return }
    pendingInitialKeys.append(sha)
    drainNextDecode()
  }

  private func scheduleUpgrade(sha: String, targetBucket: Int) {
    guard !(activeDecodeKey == sha && activeDecodeBucket >= targetBucket), !pendingUpgradeKeys.contains(sha) else { return }
    if upgradeDebounceNs == 0 {
      pendingUpgradeKeys.append(sha)
      drainNextDecode()
      return
    }
    guard pendingDebounceTasks[sha] == nil else { return }
    let delay = upgradeDebounceNs
    pendingDebounceTasks[sha] = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: delay)
      guard let self, !Task.isCancelled else { return }
      self.pendingDebounceTasks.removeValue(forKey: sha)
      guard self.visibleKeys.contains(sha),
        let cached = self.store[sha],
        !cached.meta.reachedCeiling,
        let desired = self.desiredBucketByKey[sha],
        desired > cached.meta.bucket,
        !(self.activeDecodeKey == sha && self.activeDecodeBucket >= desired)
      else { return }
      if !self.pendingUpgradeKeys.contains(sha) { self.pendingUpgradeKeys.append(sha) }
      self.drainNextDecode()
    }
  }

  private func nextDecodeJob() -> (sha: String, bucket: Int, isUpgrade: Bool)? {
    if let idx = pendingInitialKeys.firstIndex(where: { visibleKeys.contains($0) }) {
      let sha = pendingInitialKeys.remove(at: idx)
      return (sha, desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket, false)
    }
    if !pendingInitialKeys.isEmpty {
      let sha = pendingInitialKeys.removeFirst()
      return (sha, desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket, false)
    }
    pendingUpgradeKeys.removeAll { sha in
      guard visibleKeys.contains(sha), let cached = store[sha], !cached.meta.reachedCeiling else { return true }
      return (desiredBucketByKey[sha] ?? cached.meta.bucket) <= cached.meta.bucket
    }
    guard !pendingUpgradeKeys.isEmpty else { return nil }
    var bestIdx = 0
    var bestRatio = 0.0
    for (idx, sha) in pendingUpgradeKeys.enumerated() {
      let ratio = Double(desiredBucketByKey[sha] ?? 0) / Double(max(1, store[sha]?.meta.bucket ?? 1))
      if ratio > bestRatio {
        bestRatio = ratio
        bestIdx = idx
      }
    }
    let sha = pendingUpgradeKeys.remove(at: bestIdx)
    return (sha, desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket, true)
  }

  /// Strictly 1-at-a-time off-main-thread decode/upload so multiple large HDR photos never spike RAM.
  private func drainNextDecode() {
    guard activeDecodeKey == nil, let job = nextDecodeJob() else { return }
    activeDecodeKey = job.sha
    activeDecodeBucket = job.bucket
    let cache = blobCache
    let uploader = self.uploader

    Task { @MainActor [weak self] in
      let result = await cache.fetch(sha256: job.sha)
      guard let self else { return }
      switch result {
      case .missing:
        if !job.isUpgrade {
          self.store.markMissing(job.sha)
          self.onReportStatus(job.sha, "missing")
        }
      case .corrupt:
        if !job.isUpgrade {
          self.store.markCorrupt(job.sha)
          self.onReportStatus(job.sha, "error")
        }
      case .loaded(let data, _):
        let built = await uploader.buildOffMainThread {
          BlobCache.decodeOrientedCGImageWithMetrics(from: data, maxPixelSize: job.bucket)
            .map { ($0.cgImage, $0.reachedCeiling) }
        }
        if let (tex, headroom, reachedCeiling) = built {
          self.onSetHeadroom(tex, headroom)
          self.store.store(
            tex,
            meta: PhotoMeta(bucket: job.bucket, reachedCeiling: reachedCeiling),
            for: job.sha,
            protectedKeys: self.visibleKeys
          )
          self.onReportStatus(job.sha, "loaded")
          if !reachedCeiling,
            self.visibleKeys.contains(job.sha),
            let latestDesired = self.desiredBucketByKey[job.sha],
            latestDesired > job.bucket
          {
            self.scheduleUpgrade(sha: job.sha, targetBucket: latestDesired)
          }
        } else if !job.isUpgrade {
          self.store.markCorrupt(job.sha)
          self.onReportStatus(job.sha, "error")
        }
      }

      self.activeDecodeKey = nil
      self.activeDecodeBucket = 0
      self.onNeedsRedraw()
      self.drainNextDecode()
    }
  }
}
