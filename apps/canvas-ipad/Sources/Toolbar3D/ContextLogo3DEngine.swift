import Metal
import QuartzCore
import UIKit

/// Demand-driven 120Hz ProMotion Metal engine for the free-floating 3D Context logo.
/// Delegates spring physics + 24-float GPU packing to Rust `canvas-client::logo_3d` and shares
/// `Icon3DMetalSurface` + `Toolbar3DMetalResources` with `Toolbar3DMetalEngine`.
@MainActor
final class ContextLogo3DEngine {
  /// Visual footprint scaled proportionally to iPad's 46pt touch top bar (matching Web's 42px
  /// logo beside a 38px bar -> ~0.93x rendered-diameter-to-bar ratio).
  static let logoVisualPt: CGFloat = 52
  /// Padded Metal layer side (`round(logoVisualPt * 1.38)`, matching Web `ContextLogo3D.svelte`)
  /// so 3D tilt and soft cast shadow never clip; instance quad fills the full `[0, 0, 1, 1]` layer.
  static let layerSidePt: CGFloat = 72

  private static let shadowOpacity: Float = 0.65

  private let surface: Icon3DMetalSurface
  private weak var layer: CAMetalLayer?
  private var displayScale: CGFloat = 2
  private var needsRedraw: Bool = true
  private var initialized: Bool = false
  private var isLightTheme: Bool = true
  private var reduceMotion: Bool = false
  private var isSceneActive: Bool = true
  private var adaptiveObsidian: Bool = true
  private var hasInitialLuminance: Bool = false
  private var hoverPoint: CGPoint?
  private var isPressed: Bool = false

  private var springFlat = [Float](repeating: 0, count: 18)
  private var inputFlat = [Float](repeating: 0, count: 12)
  private var instFloats = [Float](repeating: 0, count: 24)
  private var globFloats = [Float](repeating: 0, count: 8)

  init?(isLightTheme: Bool, reduceMotion: Bool) {
    guard
      let device = MTLCreateSystemDefaultDevice(),
      let logoPack = ToolbarMeshPack.loadContextLogo(),
      let gpu = Toolbar3DMetalResources.create(
        device: device,
        pixelFormat: .bgra8Unorm,
        asset: logoPack
      )
    else {
      return nil
    }
    self.surface = Icon3DMetalSurface(gpu: gpu)
    self.isLightTheme = isLightTheme
    self.reduceMotion = reduceMotion
    self.adaptiveObsidian = isLightTheme
    self.surface.onTick = { [weak self] in self?.stepFrame() }
  }

  func attachLayer(_ metalLayer: CAMetalLayer?, scale: CGFloat) {
    let prev = layer
    layer = metalLayer
    guard let metalLayer else {
      surface.pauseAndRelease()
      return
    }
    let clampedScale = max(1, min(3, scale))
    displayScale = clampedScale
    surface.configureLayer(metalLayer, sidePx: currentSidePx(scale: clampedScale), scale: clampedScale)
    if prev !== metalLayer {
      needsRedraw = true
      wake()
    }
  }

  func updateState(
    isLightTheme: Bool,
    backdropLuminance: Double?,
    hoverPoint: CGPoint?,
    isPressed: Bool,
    reduceMotion: Bool,
    isSceneActive: Bool
  ) {
    var shouldWake = false

    if isLightTheme != self.isLightTheme {
      self.isLightTheme = isLightTheme
      let nextObs = BackdropLuminanceProbe.resolveAdaptiveObsidian(
        luminance: backdropLuminance,
        currentObsidian: adaptiveObsidian,
        isLightTheme: isLightTheme
      )
      adaptiveObsidian = nextObs
      snapInvMix(nextObs != isLightTheme ? 1.0 : 0.0)
      needsRedraw = true
      shouldWake = true
    }

    if let lum = backdropLuminance {
      let nextObs = BackdropLuminanceProbe.resolveAdaptiveObsidian(
        luminance: lum,
        currentObsidian: adaptiveObsidian,
        isLightTheme: self.isLightTheme
      )
      let targetInv: Float = nextObs != self.isLightTheme ? 1.0 : 0.0
      if !hasInitialLuminance {
        hasInitialLuminance = true
        adaptiveObsidian = nextObs
        snapInvMix(targetInv)
        needsRedraw = true
        shouldWake = true
      } else if nextObs != adaptiveObsidian {
        adaptiveObsidian = nextObs
        if reduceMotion { snapInvMix(targetInv) }
        needsRedraw = true
        shouldWake = true
      }
    }

    if hoverPoint != self.hoverPoint {
      self.hoverPoint = hoverPoint
      needsRedraw = true
      shouldWake = true
    }

    if isPressed != self.isPressed {
      self.isPressed = isPressed
      if isPressed && !reduceMotion { springFlat[5] += 1.6 }
      needsRedraw = true
      shouldWake = true
    }

    if reduceMotion != self.reduceMotion {
      self.reduceMotion = reduceMotion
      needsRedraw = true
      shouldWake = true
    }

    if isSceneActive != self.isSceneActive {
      self.isSceneActive = isSceneActive
      if !isSceneActive {
        surface.pauseAndRelease()
        return
      }
      needsRedraw = true
      shouldWake = true
    }

    if shouldWake { wake() }
  }

  func invalidate() {
    surface.invalidate()
    layer = nil
  }

  func stepFrame() {
    guard isSceneActive, let metalLayer = layer, let icon = surface.gpu.asset.icons.first else {
      surface.pause()
      return
    }
    let dt = surface.nextDt()
    let sidePx = currentSidePx(scale: displayScale)
    let half = Float(Self.logoVisualPt * 0.5)
    let hasPtr = hoverPoint != nil
    let rawDx = hoverPoint.map { Float($0.x) - half } ?? 0
    let rawDy = hoverPoint.map { Float($0.y) - half } ?? 0

    inputFlat[0] = hasPtr ? 1 : 0
    inputFlat[1] = rawDx
    inputFlat[2] = rawDy
    inputFlat[3] = max(1, half)
    inputFlat[4] = 0
    inputFlat[5] = isPressed ? 1 : 0
    inputFlat[6] = adaptiveObsidian != isLightTheme ? 1 : 0
    inputFlat[7] = (reduceMotion || !initialized) ? 1 : 0
    inputFlat[8] = Float(icon.chunkStart)
    inputFlat[9] = Float(icon.chunkCount)
    inputFlat[10] = icon.rEst
    inputFlat[11] = Float(sidePx)

    let moving: Bool = springFlat.withUnsafeMutableBufferPointer { sBuf in
      inputFlat.withUnsafeBufferPointer { iBuf in
        instFloats.withUnsafeMutableBufferPointer { oBuf in
          guard let s = sBuf.baseAddress, let i = iBuf.baseAddress, let o = oBuf.baseAddress else { return false }
          return CanvasClientFFI.stepAndPackLogo3D(spring: s, input: i, dt: dt, out: o)
        }
      }
    }
    initialized = true

    guard moving || needsRedraw else {
      surface.pause()
      return
    }

    globFloats[0] = isLightTheme ? 1.0 : 0.0
    globFloats[4] = Self.shadowOpacity
    globFloats[5] = Toolbar3DConstants.shadowSoftness

    guard
      let result = surface.submitIcons(
        sidePx: sidePx,
        instFloats: instFloats,
        globFloats: globFloats,
        items: [(0, metalLayer)]
      )
    else { return }

    needsRedraw = !result.missed.isEmpty
    if !moving && !needsRedraw { surface.pause() }
  }

  private func snapInvMix(_ value: Float) {
    springFlat[16] = value
    springFlat[17] = 0
  }

  private func currentSidePx(scale: CGFloat) -> Int {
    max(1, Int((Self.layerSidePt * scale).rounded()))
  }

  private func wake() {
    guard isSceneActive else { return }
    surface.wake()
  }
}
