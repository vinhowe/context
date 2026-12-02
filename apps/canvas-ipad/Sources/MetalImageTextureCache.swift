import CoreGraphics
import Foundation
import MetalKit

/// Pure zoom-aware photo LOD bucket and hysteresis policy shared conceptually with WebGPU `photo-lod.ts`.
enum PhotoLodPolicy {
  nonisolated static let buckets: [Int] = [256, 512, 1024, 2048, 4096]
  nonisolated static let defaultBucket = 1024
  nonisolated static let upgradeHysteresis: Double = 1.15
  nonisolated static let maxCachedTextures = 64
  nonisolated static let maxCachedImageBytes = 256 * 1024 * 1024
  nonisolated static let missingRetryCooldownSec: TimeInterval = 4.0
  nonisolated static let upgradeDebounceNs: UInt64 = 120_000_000

  /// Pick the smallest power-of-2 bucket covering `max(targetPxW, targetPxH)`, clamped to `maxDim`.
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

  /// Return a higher LOD bucket only when zooming in past hysteresis AND the resident photo has not
  /// already hit its native or HDR ceiling. Zooming out never re-decodes (GPU mipmaps handle it).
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
    guard desired > currentBucket else { return nil }
    guard Double(reqMax) > Double(currentBucket) * upgradeHysteresis else { return nil }
    return desired
  }
}

/// `@MainActor` zoom-bucketed Metal photo cache with visible-priority coalesced 1-at-a-time off-main-thread
/// ImageIO + mipmap uploads and non-visible-first VRAM-budgeted LRU eviction.
@MainActor
final class MetalImageTextureCache {
  private struct CachedPhoto {
    let texture: MTLTexture
    let bucket: Int
    let reachedCeiling: Bool
    let bytes: Int
  }

  private enum AssetStatus {
    case missing(Date)
    case corrupt
  }

  private let device: MTLDevice
  private let uploadQueue: MTLCommandQueue?
  private let isLinearTarget: Bool
  private let blobCache: BlobCache
  private let upgradeDebounceNs: UInt64
  private let onNeedsRedraw: @MainActor () -> Void
  private let onReportStatus: @MainActor (_ sha256: String, _ status: String) -> Void
  private let onSetHeadroom: @MainActor (_ texture: MTLTexture, _ headroom: Float) -> Void
  private let onRemoveHeadroom: @MainActor (_ texture: MTLTexture) -> Void

  private var photos: [String: CachedPhoto] = [:]
  private var lru: [String] = []
  private var totalBytes = 0
  private var failedStates: [String: AssetStatus] = [:]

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
    self.device = device
    self.uploadQueue = uploadQueue
    self.isLinearTarget = isLinearTarget
    self.blobCache = blobCache
    self.upgradeDebounceNs = upgradeDebounceNs
    self.onNeedsRedraw = onNeedsRedraw
    self.onReportStatus = onReportStatus
    self.onSetHeadroom = onSetHeadroom
    self.onRemoveHeadroom = onRemoveHeadroom
  }

  func beginFrame(visibleImageShas: Set<String>) {
    visibleKeys = visibleImageShas
    // Cancel pending debounced upgrades for photos that scrolled off screen.
    for (sha, task) in pendingDebounceTasks where !visibleKeys.contains(sha) {
      task.cancel()
      pendingDebounceTasks.removeValue(forKey: sha)
    }
    pendingUpgradeKeys.removeAll { !visibleKeys.contains($0) }
  }

  func debugHasTexture(sha256: String) -> Bool {
    photos[sha256.lowercased()] != nil
  }

  func debugTextureLodBucket(sha256: String) -> Int? {
    photos[sha256.lowercased()]?.bucket
  }

  func debugTexturePixelSize(sha256: String) -> (Int, Int)? {
    guard let tex = photos[sha256.lowercased()]?.texture else { return nil }
    return (tex.width, tex.height)
  }

  func debugTotalBytes() -> Int {
    totalBytes
  }

  func resolve(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(), BlobCache.isValidSha256(rawSha) else {
      if let badSha = asset.sha256, !badSha.isEmpty {
        onReportStatus(badSha, "error")
      }
      return (MetalImagePass.stateCorrupt, nil)
    }

    let desiredBucket = PhotoLodPolicy.selectBucket(
      targetPxW: asset.target_px_w,
      targetPxH: asset.target_px_h
    )
    desiredBucketByKey[rawSha] = max(desiredBucketByKey[rawSha] ?? 0, desiredBucket)

    if let cached = photos[rawSha] {
      touchLru(key: rawSha)
      onReportStatus(rawSha, "loaded")
      if let upgradeBucket = PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: cached.bucket,
        reachedCeiling: cached.reachedCeiling,
        targetPxW: asset.target_px_w,
        targetPxH: asset.target_px_h
      ) {
        desiredBucketByKey[rawSha] = upgradeBucket
        scheduleUpgrade(sha: rawSha, targetBucket: upgradeBucket)
      }
      return (MetalImagePass.stateTexture, cached.texture)
    }

    if let failed = failedStates[rawSha] {
      switch failed {
      case .corrupt:
        onReportStatus(rawSha, "error")
        return (MetalImagePass.stateCorrupt, nil)
      case .missing(let failedAt):
        if Date().timeIntervalSince(failedAt) < PhotoLodPolicy.missingRetryCooldownSec {
          onReportStatus(rawSha, "missing")
          return (MetalImagePass.stateMissing, nil)
        }
        failedStates.removeValue(forKey: rawSha)
      }
    }

    enqueueInitial(sha: rawSha)
    onReportStatus(rawSha, "loading")
    return (MetalImagePass.stateLoading, nil)
  }

  func handleMemoryWarning() {
    evictNonVisible(targetCount: 2)
    while lru.count > 2 {
      evictKey(lru[0])
    }
  }

  func dispose() {
    for task in pendingDebounceTasks.values {
      task.cancel()
    }
    pendingDebounceTasks.removeAll()
    for photo in photos.values {
      onRemoveHeadroom(photo.texture)
    }
    photos.removeAll()
    lru.removeAll()
    totalBytes = 0
    failedStates.removeAll()
    visibleKeys.removeAll()
    desiredBucketByKey.removeAll()
    pendingInitialKeys.removeAll()
    pendingUpgradeKeys.removeAll()
    activeDecodeKey = nil
    activeDecodeBucket = 0
  }

  private func enqueueInitial(sha: String) {
    if activeDecodeKey == sha || pendingInitialKeys.contains(sha) {
      return
    }
    pendingInitialKeys.append(sha)
    drainNextDecode()
  }

  private func scheduleUpgrade(sha: String, targetBucket: Int) {
    if activeDecodeKey == sha && activeDecodeBucket >= targetBucket {
      return
    }
    if pendingUpgradeKeys.contains(sha) {
      return
    }
    if upgradeDebounceNs == 0 {
      pendingUpgradeKeys.append(sha)
      drainNextDecode()
      return
    }
    if pendingDebounceTasks[sha] != nil {
      // Already debouncing an upgrade for this photo; it will read the latest desiredBucket when it fires.
      return
    }
    let delay = upgradeDebounceNs
    pendingDebounceTasks[sha] = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: delay)
      guard let self, !Task.isCancelled else { return }
      self.pendingDebounceTasks.removeValue(forKey: sha)
      guard self.visibleKeys.contains(sha),
        let cached = self.photos[sha],
        !cached.reachedCeiling,
        let desired = self.desiredBucketByKey[sha],
        desired > cached.bucket
      else {
        return
      }
      if self.activeDecodeKey == sha && self.activeDecodeBucket >= desired {
        return
      }
      if !self.pendingUpgradeKeys.contains(sha) {
        self.pendingUpgradeKeys.append(sha)
      }
      self.drainNextDecode()
    }
  }

  private func nextDecodeJob() -> (sha: String, bucket: Int, isUpgrade: Bool)? {
    // 1. Initial loads always beat upgrades; prefer currently visible initial loads first.
    if let idx = pendingInitialKeys.firstIndex(where: { visibleKeys.contains($0) }) {
      let sha = pendingInitialKeys.remove(at: idx)
      let bucket = desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket
      return (sha, bucket, false)
    }
    if !pendingInitialKeys.isEmpty {
      let sha = pendingInitialKeys.removeFirst()
      let bucket = desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket
      return (sha, bucket, false)
    }
    // 2. Visible upgrades ordered by largest sharpness deficit (desired / current).
    pendingUpgradeKeys.removeAll { sha in
      guard visibleKeys.contains(sha), let cached = photos[sha], !cached.reachedCeiling else {
        return true
      }
      return (desiredBucketByKey[sha] ?? cached.bucket) <= cached.bucket
    }
    guard !pendingUpgradeKeys.isEmpty else { return nil }
    var bestIdx = 0
    var bestRatio = 0.0
    for (idx, sha) in pendingUpgradeKeys.enumerated() {
      let current = Double(max(1, photos[sha]?.bucket ?? 1))
      let desired = Double(desiredBucketByKey[sha] ?? 0)
      let ratio = desired / current
      if ratio > bestRatio {
        bestRatio = ratio
        bestIdx = idx
      }
    }
    let sha = pendingUpgradeKeys.remove(at: bestIdx)
    let bucket = desiredBucketByKey[sha] ?? PhotoLodPolicy.defaultBucket
    return (sha, bucket, true)
  }

  /// Strictly 1-at-a-time off-main-thread decode/upload so multiple large HDR photos never spike RAM.
  private func drainNextDecode() {
    guard activeDecodeKey == nil, let job = nextDecodeJob() else { return }
    activeDecodeKey = job.sha
    activeDecodeBucket = job.bucket
    let cache = blobCache
    let devBox = MetalSendableBox(value: device)
    let queueBox = MetalSendableBox(value: uploadQueue)
    let linearTarget = isLinearTarget
    let targetBucket = job.bucket
    let rawSha = job.sha
    let isUpgrade = job.isUpgrade

    Task { @MainActor [weak self] in
      let result = await cache.fetch(sha256: rawSha)
      guard let self else { return }
      switch result {
      case .missing:
        if !isUpgrade {
          self.failedStates[rawSha] = .missing(Date())
          self.onReportStatus(rawSha, "missing")
        }
      case .corrupt:
        if !isUpgrade {
          self.failedStates[rawSha] = .corrupt
          self.onReportStatus(rawSha, "error")
        }
      case .loaded(let data, _):
        let built = await Task.detached(priority: .userInitiated) {
          autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float, Bool)>? in
            guard
              let decoded = BlobCache.decodeOrientedCGImageWithMetrics(
                from: data,
                maxPixelSize: targetBucket
              ),
              let (tex, headroom) = MetalTextureUploader.buildTextureOffMainThread(
                from: decoded.cgImage,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              )
            else {
              return nil
            }
            return MetalSendableBox(value: (tex, headroom, decoded.reachedCeiling))
          }
        }.value

        if let (tex, headroom, reachedCeiling) = built?.value {
          self.failedStates.removeValue(forKey: rawSha)
          self.onSetHeadroom(tex, headroom)
          self.storePhoto(
            tex,
            bucket: targetBucket,
            reachedCeiling: reachedCeiling,
            for: rawSha
          )
          self.onReportStatus(rawSha, "loaded")
          if !reachedCeiling,
            self.visibleKeys.contains(rawSha),
            let latestDesired = self.desiredBucketByKey[rawSha],
            latestDesired > targetBucket
          {
            self.scheduleUpgrade(sha: rawSha, targetBucket: latestDesired)
          }
        } else if !isUpgrade {
          self.failedStates[rawSha] = .corrupt
          self.onReportStatus(rawSha, "error")
        }
      }

      self.activeDecodeKey = nil
      self.activeDecodeBucket = 0
      self.onNeedsRedraw()
      self.drainNextDecode()
    }
  }

  private func storePhoto(_ tex: MTLTexture, bucket: Int, reachedCeiling: Bool, for key: String) {
    if let prev = photos[key] {
      if ObjectIdentifier(prev.texture) != ObjectIdentifier(tex) {
        onRemoveHeadroom(prev.texture)
      }
      totalBytes = max(0, totalBytes - prev.bytes)
    }
    let bytes = MetalTextureUploader.estimatedTextureBytes(tex)
    photos[key] = CachedPhoto(texture: tex, bucket: bucket, reachedCeiling: reachedCeiling, bytes: bytes)
    totalBytes += bytes
    touchLru(key: key)
    enforceBudget()
  }

  private func enforceBudget() {
    while lru.count > PhotoLodPolicy.maxCachedTextures
      || (totalBytes > PhotoLodPolicy.maxCachedImageBytes && lru.count > 2)
    {
      if let offscreenIdx = lru.firstIndex(where: { !visibleKeys.contains($0) }) {
        evictKey(lru[offscreenIdx])
      } else {
        evictKey(lru[0])
      }
    }
  }

  private func evictNonVisible(targetCount: Int) {
    var idx = 0
    while lru.count > targetCount && idx < lru.count {
      let key = lru[idx]
      if !visibleKeys.contains(key) {
        evictKey(key)
      } else {
        idx += 1
      }
    }
  }

  private func evictKey(_ key: String) {
    lru.removeAll { $0 == key }
    if let evicted = photos.removeValue(forKey: key) {
      totalBytes = max(0, totalBytes - evicted.bytes)
      onRemoveHeadroom(evicted.texture)
    }
  }

  private func touchLru(key: String) {
    lru.removeAll { $0 == key }
    lru.append(key)
  }
}
