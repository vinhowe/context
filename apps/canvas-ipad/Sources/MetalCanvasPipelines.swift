import MetalKit
import simd

struct CameraUniforms {
  var origin: SIMD2<Float>
  var viewport: SIMD2<Float>
  var zoom: Float
  var dpr: Float
  var isDark: Float
  var isLinear: Float = 0
  var anchorOffsetRel: SIMD2<Float> = .zero
  var pad: SIMD2<Float> = .zero
}

/// Grow-only power-of-2 `.storageModeShared` buffer allocator shared across Metal passes.
@discardableResult
func ensureSharedMetalBuffer(
  _ slot: inout MTLBuffer?,
  device: MTLDevice,
  bytes: Int,
  minCapacity: Int = 4096
) -> (buffer: MTLBuffer, reallocated: Bool)? {
  let required = max(1, bytes)
  if let existing = slot, existing.length >= required {
    return (existing, false)
  }
  var cap = max(minCapacity, slot?.length ?? minCapacity)
  while cap < required { cap *= 2 }
  guard let next = device.makeBuffer(length: cap, options: .storageModeShared) else { return nil }
  slot = next
  return (next, true)
}

/// Multi-slot `.storageModeShared` buffer ring (3 in-flight frames × up to 2 tile bakes + 1 main pass).
struct MetalSharedBufferRing {
  static let defaultSlotCount = 9
  private var buffers: [MTLBuffer?]
  private let minCapacity: Int

  init(slotCount: Int = defaultSlotCount, minCapacity: Int = 4096) {
    self.buffers = Array(repeating: nil, count: slotCount)
    self.minCapacity = minCapacity
  }

  func normalizedSlot(_ slot: Int) -> Int {
    ((slot % buffers.count) + buffers.count) % buffers.count
  }

  subscript(slot: Int) -> MTLBuffer? {
    buffers[normalizedSlot(slot)]
  }

  mutating func ensure(device: MTLDevice, slot: Int, bytes: Int) -> (buffer: MTLBuffer, reallocated: Bool)? {
    let idx = normalizedSlot(slot)
    return ensureSharedMetalBuffer(&buffers[idx], device: device, bytes: bytes, minCapacity: minCapacity)
  }

  mutating func reset() {
    buffers = Array(repeating: nil, count: buffers.count)
  }
}

/// Multi-slot shared Metal storage ring that skips copying the immutable static prefix
/// (`0..<staticFloatLen`) whenever a slot already holds `staticEpoch`.
struct PrefixTailRingBuffer {
  static let slotCount = MetalSharedBufferRing.defaultSlotCount
  private var ring = MetalSharedBufferRing(slotCount: slotCount)
  private var epochs: [UInt64] = Array(repeating: 0, count: slotCount)
  private var staticLens: [Int] = Array(repeating: 0, count: slotCount)

  mutating func upload(
    device: MTLDevice,
    slot: Int,
    ptr: UnsafePointer<Float>?,
    baseFloats: Int,
    staticFloats: Int,
    staticEpoch: UInt64,
    extraTail: [Float] = []
  ) -> MTLBuffer? {
    let totalFloats = baseFloats + extraTail.count
    guard totalFloats > 0 else { return nil }
    let totalBytes = totalFloats * MemoryLayout<Float>.stride
    let idx = ring.normalizedSlot(slot)
    guard let (buf, reallocated) = ring.ensure(device: device, slot: idx, bytes: totalBytes) else { return nil }
    let clampedStatic = min(max(0, staticFloats), baseFloats)
    let skipStatic =
      !reallocated && staticEpoch > 0 && epochs[idx] == staticEpoch && staticLens[idx] == clampedStatic
    let dst = buf.contents()
    if let ptr, baseFloats > 0 {
      if skipStatic {
        let tailFloats = baseFloats - clampedStatic
        if tailFloats > 0 {
          memcpy(
            dst.advanced(by: clampedStatic * MemoryLayout<Float>.stride),
            ptr.advanced(by: clampedStatic),
            tailFloats * MemoryLayout<Float>.stride
          )
        }
      } else {
        memcpy(dst, ptr, baseFloats * MemoryLayout<Float>.stride)
        epochs[idx] = staticEpoch
        staticLens[idx] = clampedStatic
      }
    } else {
      epochs[idx] = staticEpoch
      staticLens[idx] = 0
    }
    if !extraTail.isEmpty {
      extraTail.withUnsafeBytes { raw in
        if let src = raw.baseAddress {
          memcpy(dst.advanced(by: baseFloats * MemoryLayout<Float>.stride), src, raw.count)
        }
      }
    }
    return buf
  }
}

struct ReticleUniforms {
  var posPt: SIMD2<Float>
  var radiusPt: Float
  var kind: Float
  var color: SIMD4<Float>
}

struct CompositeEntry {
  var minPt: SIMD2<Float>
  var maxPt: SIMD2<Float>
  var uvMin: SIMD2<Float>
  var uvMax: SIMD2<Float>
  var viewport: SIMD2<Float>
  var opacity: Float
  var pad: Float = 0

  init(minPt: SIMD2<Float>, maxPt: SIMD2<Float>, viewport: SIMD2<Float>, opacity: Float) {
    let invVp = SIMD2<Float>(1.0 / max(1.0, viewport.x), 1.0 / max(1.0, viewport.y))
    self.minPt = minPt
    self.maxPt = maxPt
    self.uvMin = minPt * invVp
    self.uvMax = maxPt * invVp
    self.viewport = viewport
    self.opacity = opacity
  }

  init(
    minPt: SIMD2<Float>,
    maxPt: SIMD2<Float>,
    uvMin: SIMD2<Float>,
    uvMax: SIMD2<Float>,
    viewport: SIMD2<Float>,
    opacity: Float
  ) {
    self.minPt = minPt
    self.maxPt = maxPt
    self.uvMin = uvMin
    self.uvMax = uvMax
    self.viewport = viewport
    self.opacity = opacity
  }
}

enum CanvasMetalBlendMode {
  case none
  case straightAlpha
  case premultipliedAlpha
}

/// Host delegate for `MetalImageTextureCache` and `MetalPdfSnapshotCache`,
/// replacing per-cache closure bags with one weak protocol reference.
@MainActor
protocol MetalImageAssetHost: AnyObject {
  func imageAssetNeedsRedraw()
  func imageAssetReportStatus(sha256: String, pageIndex: UInt32?, status: String)
  func imageAssetSetHeadroom(_ texture: MTLTexture, headroom: Float)
  func imageAssetDidEvict(_ texture: MTLTexture)
  func imageAssetSnapshotDataUrl(forTextureId textureId: UInt32) -> String?
}

/// Core Metal render pipeline states shared by `MetalCanvasRenderer`.
struct MetalCanvasPipelines {
  let grid: MTLRenderPipelineState
  let rect: MTLRenderPipelineState
  let ink: MTLRenderPipelineState
  let inkAtlas: MTLRenderPipelineState
  let reticle: MTLRenderPipelineState
  let composite: MTLRenderPipelineState
  let compositeSampler: MTLSamplerState
  let tileComposite: MTLRenderPipelineState
  let tileCompositeSampler: MTLSamplerState

  init?(device: MTLDevice, library: MTLLibrary, pixelFormat: MTLPixelFormat) {
    let sampDesc = MTLSamplerDescriptor()
    sampDesc.minFilter = .nearest
    sampDesc.magFilter = .nearest
    sampDesc.sAddressMode = .clampToEdge
    sampDesc.tAddressMode = .clampToEdge
    let tileSampDesc = MTLSamplerDescriptor()
    tileSampDesc.minFilter = .linear
    tileSampDesc.magFilter = .linear
    tileSampDesc.sAddressMode = .clampToEdge
    tileSampDesc.tAddressMode = .clampToEdge
    guard let compSamp = device.makeSamplerState(descriptor: sampDesc),
      let tileSamp = device.makeSamplerState(descriptor: tileSampDesc),
      let grid = Self.makePipeline(device: device, library: library, vs: "grid_vs", fs: "grid_fs", format: pixelFormat, blend: .none),
      let rect = Self.makePipeline(device: device, library: library, vs: "rect_vs", fs: "rect_fs", format: pixelFormat, blend: .straightAlpha),
      let ink = Self.makePipeline(device: device, library: library, vs: "ink_vs", fs: "ink_fs", format: pixelFormat, blend: .straightAlpha),
      let inkAtlas = Self.makePipeline(device: device, library: library, vs: "ink_atlas_vs", fs: "ink_atlas_fs", format: pixelFormat, blend: .straightAlpha),
      let reticle = Self.makePipeline(device: device, library: library, vs: "reticle_vs", fs: "reticle_fs", format: pixelFormat, blend: .straightAlpha),
      let composite = Self.makePipeline(device: device, library: library, vs: "composite_vs", fs: "composite_fs", format: pixelFormat, blend: .premultipliedAlpha),
      let tileComposite = Self.makePipeline(device: device, library: library, vs: "tile_composite_vs", fs: "tile_composite_fs", format: pixelFormat, blend: .premultipliedAlpha)
    else { return nil }
    self.compositeSampler = compSamp
    self.tileCompositeSampler = tileSamp
    self.grid = grid
    self.rect = rect
    self.ink = ink
    self.inkAtlas = inkAtlas
    self.reticle = reticle
    self.composite = composite
    self.tileComposite = tileComposite
  }

  static func makePipeline(
    device: MTLDevice,
    library: MTLLibrary,
    vs: String,
    fs: String?,
    format: MTLPixelFormat,
    blend: CanvasMetalBlendMode,
    sampleCount: Int = 1,
    depthFormat: MTLPixelFormat = .invalid,
    writeMask: MTLColorWriteMask = .all
  ) -> MTLRenderPipelineState? {
    guard let vsFunc = library.makeFunction(name: vs) else { return nil }
    let fsFunc: MTLFunction?
    if let fs {
      guard let fn = library.makeFunction(name: fs) else { return nil }
      fsFunc = fn
    } else {
      fsFunc = nil
    }
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vsFunc
    desc.fragmentFunction = fsFunc
    if sampleCount > 1 { desc.rasterSampleCount = sampleCount }
    if depthFormat != .invalid { desc.depthAttachmentPixelFormat = depthFormat }
    let att = desc.colorAttachments[0]
    att?.pixelFormat = format
    att?.writeMask = writeMask
    switch blend {
    case .none:
      break
    case .straightAlpha:
      att?.isBlendingEnabled = true
      att?.rgbBlendOperation = .add
      att?.alphaBlendOperation = .add
      att?.sourceRGBBlendFactor = .sourceAlpha
      att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
      att?.sourceAlphaBlendFactor = .one
      att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    case .premultipliedAlpha:
      att?.isBlendingEnabled = true
      att?.rgbBlendOperation = .add
      att?.alphaBlendOperation = .add
      att?.sourceRGBBlendFactor = .one
      att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
      att?.sourceAlphaBlendFactor = .one
      att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    }
    return try? device.makeRenderPipelineState(descriptor: desc)
  }
}
