import CoreGraphics
import MetalKit
import QuartzCore

/// Dynamic Metal canvas swapchain color mode mirroring WebGPU `webgpu-surface.ts`:
/// - `.sdr8`: fast 32-bit `.bgra8Unorm` (`displayP3`, EDR off) halving framebuffer/blur bandwidth while
///   preserving wide-gamut Display P3 vector inks and native perceptual text blending without HDR media.
/// - `.hdr16`: 64-bit `.rgba16Float` (`extendedLinearSRGB`, EDR on) promoted automatically whenever
///   wide-gamut or HDR media is visible on screen, with 1.5s demote hysteresis.
enum CanvasSurfaceMode: Equatable, Sendable {
  case sdr8
  case hdr16

  var pixelFormat: MTLPixelFormat {
    switch self {
    case .sdr8: return .bgra8Unorm
    case .hdr16: return .rgba16Float
    }
  }

  var isLinear: Bool {
    self == .hdr16
  }

  static func from(pixelFormat: MTLPixelFormat) -> CanvasSurfaceMode {
    (pixelFormat == .rgba16Float || pixelFormat == .rgba32Float) ? .hdr16 : .sdr8
  }

  @MainActor
  func apply(to view: MTKView) {
    if view.colorPixelFormat != pixelFormat {
      view.colorPixelFormat = pixelFormat
    }
    guard let metalLayer = view.layer as? CAMetalLayer else { return }
    let targetSpaceName: CFString =
      isLinear ? CGColorSpace.extendedLinearSRGB : CGColorSpace.displayP3
    if metalLayer.colorspace?.name != targetSpaceName {
      metalLayer.colorspace = CGColorSpace(name: targetSpaceName)
    }
    if metalLayer.wantsExtendedDynamicRangeContent != isLinear {
      metalLayer.wantsExtendedDynamicRangeContent = isLinear
    }
    if metalLayer.maximumDrawableCount != 3 {
      metalLayer.maximumDrawableCount = 3
    }
  }
}

/// Hysteresis tracker deciding when to promote/demote between `.sdr8` and `.hdr16`.
struct CanvasHdrPromotionTracker: Sendable {
  static let demoteHysteresisSec: CFTimeInterval = 1.5
  private var lastHdrVisibleAt: CFTimeInterval = 0

  mutating func desiredMode(
    current: CanvasSurfaceMode,
    hasVisibleHdr: Bool,
    now: CFTimeInterval
  ) -> CanvasSurfaceMode {
    if hasVisibleHdr {
      lastHdrVisibleAt = now
      return .hdr16
    }
    if current == .hdr16 && lastHdrVisibleAt > 0 && (now - lastHdrVisibleAt) < Self.demoteHysteresisSec {
      return .hdr16
    }
    return .sdr8
  }
}

/// Lightweight cache of `.bgra8Unorm` <-> `.bgra8Unorm_srgb` `MTLTexture` views so switching between
/// `.sdr8` and `.hdr16` surfaces requires zero texture re-uploads or VRAM copies.
@MainActor
final class MetalTextureViewBridge {
  private var views: [ObjectIdentifier: (pixelFormat: MTLPixelFormat, texture: MTLTexture)] = [:]

  func resolveSamplingTexture(_ tex: MTLTexture, isLinearTarget: Bool) -> MTLTexture {
    let desired: MTLPixelFormat?
    if isLinearTarget && tex.pixelFormat == .bgra8Unorm {
      desired = .bgra8Unorm_srgb
    } else if !isLinearTarget && tex.pixelFormat == .bgra8Unorm_srgb {
      desired = .bgra8Unorm
    } else {
      desired = nil
    }
    guard let targetFormat = desired else { return tex }
    let id = ObjectIdentifier(tex)
    if let cached = views[id], cached.pixelFormat == targetFormat {
      return cached.texture
    }
    guard tex.usage.contains(.pixelFormatView),
      let view = tex.makeTextureView(pixelFormat: targetFormat)
    else {
      return tex
    }
    views[id] = (targetFormat, view)
    return view
  }

  func remove(for tex: MTLTexture) {
    views.removeValue(forKey: ObjectIdentifier(tex))
  }

  func removeAll() {
    views.removeAll()
  }
}
