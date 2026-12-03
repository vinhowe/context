import CoreGraphics
import Foundation
import Metal

private struct MetalTileSendableBox<T>: @unchecked Sendable {
  let value: T
}

/// Lightweight @MainActor channel connecting `LiveWidgetTilePool` to `MetalImagePass` and `CanvasEngineBridge`.
@MainActor
final class LiveWidgetTileBridge {
  var onUpload: (@MainActor (_ nodeId: String, _ cgImage: CGImage, _ uvRect: LiveWidgetUvRect) -> Void)?
  var onRetain: (@MainActor (Set<String>) -> Void)?
  var onCameraMovingChange: (@MainActor (Bool) -> Void)?
  private var lastCameraMoving = false
  var lastWidgetRefreshKey: WidgetRefreshKey?
  var lastSelectionRefreshKey: WidgetRefreshKey?
  var lastZoomPublishTime: CFTimeInterval = 0
  var debugWidgetRefreshCount = 0
  var debugSelectionRefreshCount = 0

  func publish(nodeId: String, cgImage: CGImage, uvRect: LiveWidgetUvRect) {
    onUpload?(nodeId, cgImage, uvRect)
  }

  func retainOnly(_ activeIds: Set<String>) {
    onRetain?(activeIds)
  }

  func setCameraMoving(_ moving: Bool) {
    guard moving != lastCameraMoving else { return }
    lastCameraMoving = moving
    onCameraMovingChange?(moving)
  }

  func invalidateWidgetRefreshCache() {
    lastWidgetRefreshKey = nil
    lastSelectionRefreshKey = nil
  }

  func detach() {
    onUpload = nil
    onRetain = nil
    onCameraMovingChange = nil
    lastCameraMoving = false
    lastWidgetRefreshKey = nil
    lastSelectionRefreshKey = nil
    lastZoomPublishTime = 0
  }
}

/// Bounded LRU store of crisp viewport-clipped live HTML widget Metal textures tagged with their exact `uvRect`.
@MainActor
final class MetalLiveWidgetTileStore {
  struct Entry {
    let texture: MTLTexture
    let uvRect: LiveWidgetUvRect
  }

  private static let maxCachedTiles = 4
  private var entries: [String: Entry] = [:]
  private var lru: [String] = []
  private var genById: [String: Int] = [:]
  private var disposed = false

  func resolve(nodeId: String) -> Entry? {
    guard !disposed, let entry = entries[nodeId] else { return nil }
    touchLru(nodeId)
    return entry
  }

  func upload(
    nodeId: String,
    cgImage: CGImage,
    uvRect: LiveWidgetUvRect,
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    isLinearTarget: Bool,
    onCommitted: @escaping @MainActor (MTLTexture, Float, MTLTexture?) -> Void
  ) {
    guard !disposed else { return }
    let nextGen = (genById[nodeId] ?? 0) + 1
    genById[nodeId] = nextGen
    let imgBox = MetalTileSendableBox(value: cgImage)
    let devBox = MetalTileSendableBox(value: device)
    let queueBox = MetalTileSendableBox(value: uploadQueue)
    Task { @MainActor [weak self] in
      let built = await Task.detached(priority: .userInitiated) {
        autoreleasepool { () -> MetalTileSendableBox<(MTLTexture, Float)>? in
          guard let res = MetalTextureUploader.buildTextureOffMainThread(
            from: imgBox.value,
            device: devBox.value,
            uploadQueue: queueBox.value,
            isLinearTarget: isLinearTarget
          ) else {
            return nil
          }
          return MetalTileSendableBox(value: res)
        }
      }.value
      guard let self, !self.disposed, self.genById[nodeId] == nextGen else { return }
      guard let (tex, headroom) = built?.value else { return }
      let evictedPrev = self.store(nodeId: nodeId, entry: Entry(texture: tex, uvRect: uvRect))
      onCommitted(tex, headroom, evictedPrev)
    }
  }

  func storeDirectForTesting(nodeId: String, texture: MTLTexture, uvRect: LiveWidgetUvRect) {
    _ = store(nodeId: nodeId, entry: Entry(texture: texture, uvRect: uvRect))
  }

  func retainOnly(_ activeIds: Set<String>) -> [MTLTexture] {
    var removed: [MTLTexture] = []
    for key in Array(entries.keys) where !activeIds.contains(key) {
      if let entry = entries.removeValue(forKey: key) {
        removed.append(entry.texture)
      }
      lru.removeAll { $0 == key }
      genById.removeValue(forKey: key)
    }
    return removed
  }

  func clear() -> [MTLTexture] {
    let all = entries.values.map(\.texture)
    entries.removeAll()
    lru.removeAll()
    genById.removeAll()
    return all
  }

  func dispose() -> [MTLTexture] {
    disposed = true
    return clear()
  }

  private func store(nodeId: String, entry: Entry) -> MTLTexture? {
    let prev = entries[nodeId]?.texture
    entries[nodeId] = entry
    touchLru(nodeId)
    while lru.count > Self.maxCachedTiles {
      let oldest = lru.removeFirst()
      entries.removeValue(forKey: oldest)
      genById.removeValue(forKey: oldest)
    }
    return prev
  }

  private func touchLru(_ key: String) {
    lru.removeAll { $0 == key }
    lru.append(key)
  }

  /// Write remapped `uv_min`/`uv_max` into floats `4..7` of the staged 16-float `ImageQuadInstance`.
  static func writeRemappedUvs(
    to rawContents: UnsafeMutableRawPointer,
    quadIndex: Int,
    floatsPerQuad: Int,
    uvRect: LiveWidgetUvRect
  ) {
    let remapped = uvRect.remapQuadUvs()
    let baseFloat = quadIndex * floatsPerQuad
    let stride = MemoryLayout<Float>.stride
    rawContents.storeBytes(of: remapped.uMin, toByteOffset: (baseFloat + 4) * stride, as: Float.self)
    rawContents.storeBytes(of: remapped.vMin, toByteOffset: (baseFloat + 5) * stride, as: Float.self)
    rawContents.storeBytes(of: remapped.uMax, toByteOffset: (baseFloat + 6) * stride, as: Float.self)
    rawContents.storeBytes(of: remapped.vMax, toByteOffset: (baseFloat + 7) * stride, as: Float.self)
  }
}
