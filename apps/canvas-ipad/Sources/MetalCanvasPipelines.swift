import MetalKit
import simd

struct CameraUniforms {
  var origin: SIMD2<Float>
  var viewport: SIMD2<Float>
  var zoom: Float
  var dpr: Float
  var isDark: Float
  var isLinear: Float = 0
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
  let reticle: MTLRenderPipelineState
  let composite: MTLRenderPipelineState
  let compositeSampler: MTLSamplerState

  init?(device: MTLDevice, library: MTLLibrary, pixelFormat: MTLPixelFormat) {
    let sampDesc = MTLSamplerDescriptor()
    sampDesc.minFilter = .nearest
    sampDesc.magFilter = .nearest
    sampDesc.sAddressMode = .clampToEdge
    sampDesc.tAddressMode = .clampToEdge
    guard let compSamp = device.makeSamplerState(descriptor: sampDesc) else { return nil }
    compositeSampler = compSamp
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
      reticle = try Self.makePipeline(
        device: device, library: library, vs: "reticle_vs", fs: "reticle_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      composite = try Self.makePipeline(
        device: device, library: library, vs: "composite_vs", fs: "composite_fs",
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
