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

/// Multi-slot shared Metal storage ring (3 in-flight frames × up to 2 tile bakes + 1 main pass)
/// that skips copying the immutable static prefix (`0..<staticFloatLen`) whenever a slot already
/// holds `staticEpoch`.
struct PrefixTailRingBuffer {
  static let slotCount = 9
  private var buffers: [MTLBuffer?] = Array(repeating: nil, count: slotCount)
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
    let idx = ((slot % Self.slotCount) + Self.slotCount) % Self.slotCount
    var reallocated = false
    if buffers[idx] == nil || (buffers[idx]?.length ?? 0) < totalBytes {
      var cap = max(4096, buffers[idx]?.length ?? 4096)
      while cap < totalBytes { cap *= 2 }
      buffers[idx] = device.makeBuffer(length: cap, options: .storageModeShared)
      reallocated = true
    }
    guard let buf = buffers[idx] else { return nil }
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

@MainActor
final class ImageRedrawRelay {
  var fire: (@MainActor () -> Void)?
  var fireStatus: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)?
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
      let tileSamp = device.makeSamplerState(descriptor: tileSampDesc)
    else { return nil }
    compositeSampler = compSamp
    tileCompositeSampler = tileSamp
    do {
      grid = try Self.makePipeline(
        device: device, library: library, vs: "grid_vs", fs: "grid_fs",
        format: pixelFormat, blend: .none
      )
      rect = try Self.makePipeline(
        device: device, library: library, vs: "rect_vs", fs: "rect_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      ink = try Self.makePipeline(
        device: device, library: library, vs: "ink_vs", fs: "ink_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      inkAtlas = try Self.makePipeline(
        device: device, library: library, vs: "ink_atlas_vs", fs: "ink_atlas_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      reticle = try Self.makePipeline(
        device: device, library: library, vs: "reticle_vs", fs: "reticle_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      composite = try Self.makePipeline(
        device: device, library: library, vs: "composite_vs", fs: "composite_fs",
        format: pixelFormat, blend: .premultipliedAlpha
      )
      tileComposite = try Self.makePipeline(
        device: device, library: library, vs: "tile_composite_vs", fs: "tile_composite_fs",
        format: pixelFormat, blend: .premultipliedAlpha
      )
    } catch {
      return nil
    }
  }

  private static func makePipeline(
    device: MTLDevice,
    library: MTLLibrary,
    vs: String,
    fs: String,
    format: MTLPixelFormat,
    blend: CanvasMetalBlendMode
  ) throws -> MTLRenderPipelineState {
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = library.makeFunction(name: vs)
    desc.fragmentFunction = library.makeFunction(name: fs)
    let att = desc.colorAttachments[0]
    att?.pixelFormat = format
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
    return try device.makeRenderPipelineState(descriptor: desc)
  }
}
