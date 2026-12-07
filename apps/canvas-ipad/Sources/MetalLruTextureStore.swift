import CoreGraphics
import Foundation
import MetalKit

/// Off-main-thread Metal texture upload target wrapping `MetalTextureUploader`
/// inside an `autoreleasepool` on a `.userInitiated` detached task.
struct MetalTextureUploadTarget: Sendable {
  private let deviceBox: MetalSendableBox<MTLDevice>
  private let queueBox: MetalSendableBox<MTLCommandQueue?>
  let isLinearTarget: Bool

  init(device: MTLDevice, uploadQueue: MTLCommandQueue?, isLinearTarget: Bool) {
    self.deviceBox = MetalSendableBox(value: device)
    self.queueBox = MetalSendableBox(value: uploadQueue)
    self.isLinearTarget = isLinearTarget
  }

  @MainActor
  func buildOffMainThread<Meta: Sendable>(
    decode: @escaping @Sendable () -> (CGImage, Meta)?
  ) async -> (MTLTexture, Float, Meta)? {
    let target = self
    let built = await Task.detached(priority: .userInitiated) {
      autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float, Meta)>? in
        guard let (cgImage, meta) = decode(),
          let (tex, headroom) = MetalTextureUploader.buildTextureOffMainThread(
            from: cgImage,
            device: target.deviceBox.value,
            uploadQueue: target.queueBox.value,
            isLinearTarget: target.isLinearTarget
          )
        else { return nil }
        return MetalSendableBox(value: (tex, headroom, meta))
      }
    }.value
    return built?.value
  }

  @MainActor
  func buildOffMainThread(decode: @escaping @Sendable () -> CGImage?) async -> (MTLTexture, Float)? {
    await buildOffMainThread(decode: { decode().map { ($0, true) } }).map { ($0.0, $0.1) }
  }
}

/// `@MainActor` generic LRU Metal texture store with optional VRAM byte budget,
/// non-visible-first eviction, and retry-cooldown failure tracking.
@MainActor
final class MetalLruTextureStore<Key: Hashable, Meta> {
  struct Entry {
    let texture: MTLTexture
    let meta: Meta
    let bytes: Int
  }

  @MainActor
  enum ActiveFailure {
    case missing, corrupt
    var passState: UInt32 { self == .missing ? MetalImagePass.stateMissing : MetalImagePass.stateCorrupt }
    var statusLabel: String { self == .missing ? "missing" : "error" }
  }

  private enum FailureStatus {
    case missing(Date)
    case corrupt
  }

  private let maxCount: Int
  private let maxBytes: Int?
  private let minCountForByteEviction: Int
  private let retryCooldownSec: TimeInterval
  private let onEvict: @MainActor (MTLTexture) -> Void

  private var entries: [Key: Entry] = [:]
  private var lastUsedTick: [Key: UInt64] = [:]
  private var accessTick: UInt64 = 0
  private var failures: [Key: FailureStatus] = [:]
  private(set) var totalBytes: Int = 0

  init(
    maxCount: Int = 64,
    maxBytes: Int? = nil,
    minCountForByteEviction: Int = 2,
    retryCooldownSec: TimeInterval = 4.0,
    onEvict: @escaping @MainActor (MTLTexture) -> Void
  ) {
    self.maxCount = maxCount
    self.maxBytes = maxBytes
    self.minCountForByteEviction = minCountForByteEviction
    self.retryCooldownSec = retryCooldownSec
    self.onEvict = onEvict
  }

  subscript(key: Key) -> Entry? { entries[key] }
  func contains(_ key: Key) -> Bool { entries[key] != nil }
  func markMissing(_ key: Key) { failures[key] = .missing(Date()) }
  func markCorrupt(_ key: Key) { failures[key] = .corrupt }

  func touch(_ key: Key) {
    accessTick &+= 1
    lastUsedTick[key] = accessTick
  }

  func store(_ texture: MTLTexture, meta: Meta, for key: Key, protectedKeys: Set<Key> = []) {
    failures.removeValue(forKey: key)
    if let prev = entries[key] {
      if ObjectIdentifier(prev.texture) != ObjectIdentifier(texture) { onEvict(prev.texture) }
      totalBytes = max(0, totalBytes - prev.bytes)
    }
    let bytes = MetalTextureUploader.estimatedTextureBytes(texture)
    entries[key] = Entry(texture: texture, meta: meta, bytes: bytes)
    totalBytes += bytes
    touch(key)
    enforceBudget(protectedKeys: protectedKeys)
  }

  func activeFailure(for key: Key) -> ActiveFailure? {
    guard let failed = failures[key] else { return nil }
    switch failed {
    case .corrupt: return .corrupt
    case .missing(let failedAt):
      if Date().timeIntervalSince(failedAt) < retryCooldownSec { return .missing }
      failures.removeValue(forKey: key)
      return nil
    }
  }

  func evictDownTo(_ targetCount: Int, protectedKeys: Set<Key> = []) {
    while entries.count > targetCount {
      guard let victim = selectVictim(protectedKeys: protectedKeys, allowProtectedFallback: true) else { break }
      evict(victim)
    }
  }

  func removeAllTextures() {
    for entry in entries.values { onEvict(entry.texture) }
    entries.removeAll()
    lastUsedTick.removeAll()
    totalBytes = 0
  }

  func removeAll() {
    removeAllTextures()
    failures.removeAll()
  }

  private func selectVictim(protectedKeys: Set<Key>, allowProtectedFallback: Bool) -> Key? {
    var bestUnprotected: (Key, UInt64)?
    var bestAny: (Key, UInt64)?
    for key in entries.keys {
      let tick = lastUsedTick[key] ?? 0
      if allowProtectedFallback && (bestAny == nil || tick < bestAny!.1) { bestAny = (key, tick) }
      if !protectedKeys.contains(key), bestUnprotected == nil || tick < bestUnprotected!.1 {
        bestUnprotected = (key, tick)
      }
    }
    return bestUnprotected?.0 ?? (allowProtectedFallback ? bestAny?.0 : nil)
  }

  private func enforceBudget(protectedKeys: Set<Key>) {
    while entries.count > maxCount
      || (maxBytes.map { totalBytes > $0 && entries.count > minCountForByteEviction } ?? false)
    {
      // Never evict currently-visible textures during normal budget enforcement (prevents reload-evict flicker loops).
      guard let victim = selectVictim(protectedKeys: protectedKeys, allowProtectedFallback: false) else { break }
      evict(victim)
    }
  }

  private func evict(_ key: Key) {
    lastUsedTick.removeValue(forKey: key)
    if let evicted = entries.removeValue(forKey: key) {
      totalBytes = max(0, totalBytes - evicted.bytes)
      onEvict(evicted.texture)
    }
  }
}

extension MetalLruTextureStore where Meta == Void {
  func store(_ texture: MTLTexture, for key: Key, protectedKeys: Set<Key> = []) {
    store(texture, meta: (), for: key, protectedKeys: protectedKeys)
  }
}
