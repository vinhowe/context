import Metal
import QuartzCore
import UIKit

@MainActor
private final class LogoDisplayLinkProxy: NSObject {
  weak var owner: ContextLogo3DEngine?

  init(owner: ContextLogo3DEngine) {
    self.owner = owner
  }

  @objc func onFrame(_ link: CADisplayLink) {
    owner?.stepFrame()
  }
}

/// Demand-driven 120Hz ProMotion Metal engine for the free-floating 3D Context logo.
/// Shares the exact same `MTLDevice`, `MTLCommandQueue`, compiled PBR pipelines, and `.memoryless`
/// 4x MSAA pattern as `Toolbar3DMetalEngine`, settling to 0 FPS / 0 GPU work at idle.
/// Smoothly morphs Porcelain <-> Obsidian material polarity against the real-time backdrop lightness.
@MainActor
final class ContextLogo3DEngine {
  /// Visual footprint scaled proportionally to iPad's 46pt touch top bar (matching Web's 42px
  /// logo beside a 38px bar -> ~0.93x rendered-diameter-to-bar ratio).
  static let logoVisualPt: CGFloat = 52
  /// Padded Metal layer side (`round(logoVisualPt * 1.38)`, matching Web `ContextLogo3D.svelte`)
  /// so 3D tilt and soft cast shadow never clip; instance quad fills the full `[0, 0, 1, 1]` layer.
  static let layerSidePt: CGFloat = 72

  private static let rotSpring = ToolbarSpringParams(k: 220, d: 20, epsV: 2e-4, epsVel: 1e-3)
  private static let liftSpring = ToolbarSpringParams(k: 240, d: 21, epsV: 5e-4, epsVel: 2e-3)
  private static let lightSpring = ToolbarSpringParams(k: 180, d: 22, epsV: 1e-3, epsVel: 2e-3)
  private static let shSpring = ToolbarSpringParams(
    k: Toolbar3DConstants.shadowSpringK,
    d: Toolbar3DConstants.shadowSpringD,
    epsV: 5e-4,
    epsVel: 2e-3
  )
  private static let awakeSpring = ToolbarSpringParams(k: 220, d: 26, epsV: 1e-3, epsVel: 2e-3)
  private static let invSpring = ToolbarSpringParams(k: 180, d: 26, epsV: 1e-3, epsVel: 2e-3)

  private static let maxLogoTiltRad: Float = 18.0 * .pi / 180.0
  private static let restAwake: Float = 0.46
  private static let hoverAwake: Float = 1.0
  private static let shadowOpacity: Float = 0.65

  private let gpu: Toolbar3DMetalResources
  private var displayLink: CADisplayLink?
  private let frameSemaphore = DispatchSemaphore(value: Toolbar3DMetalResources.maxInFlightFrames)
  private var frameSlot: Int = 0

  private var msaaColor: MTLTexture?
  private var msaaDepth: MTLTexture?
  private var msaaSidePx: Int = 0

  private weak var layer: CAMetalLayer?
  private var displayScale: CGFloat = 2
  private var needsRedraw: Bool = true
  private var isLightTheme: Bool = true
  private var reduceMotion: Bool = false
  private var isSceneActive: Bool = true
  private var adaptiveObsidian: Bool = true
  private var hasInitialLuminance: Bool = false
  private var hoverPoint: CGPoint?
  private var isPressed: Bool = false
  private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()

  private var rx = ToolbarSpringAxis(v: 0)
  private var ry = ToolbarSpringAxis(v: 0)
  private var lift = ToolbarSpringAxis(v: 0)
  private var lx = ToolbarSpringAxis(v: Toolbar3DConstants.baseLx)
  private var ly = ToolbarSpringAxis(v: Toolbar3DConstants.baseLy)
  private var shLx = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLx)
  private var shLy = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLy)
  private var awake = ToolbarSpringAxis(v: restAwake)
  private var invMix = ToolbarSpringAxis(v: 0)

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
    self.gpu = gpu
    self.isLightTheme = isLightTheme
    self.reduceMotion = reduceMotion
    self.adaptiveObsidian = isLightTheme
  }

  func attachLayer(_ metalLayer: CAMetalLayer?, scale: CGFloat) {
    let prev = layer
    layer = metalLayer
    guard let metalLayer else {
      pauseAndReleaseTransientTargets()
      return
    }
    let clampedScale = max(1, min(3, scale))
    displayScale = clampedScale
    configureLayer(metalLayer, scale: clampedScale)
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
      invMix = ToolbarSpringAxis(v: nextObs != isLightTheme ? 1.0 : 0.0)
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
        invMix = ToolbarSpringAxis(v: targetInv)
        needsRedraw = true
        shouldWake = true
      } else if nextObs != adaptiveObsidian {
        adaptiveObsidian = nextObs
        if reduceMotion {
          invMix = ToolbarSpringAxis(v: targetInv)
        }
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
      if isPressed && !reduceMotion {
        lift.vel += 1.6
      }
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
        pauseAndReleaseTransientTargets()
        return
      }
      needsRedraw = true
      shouldWake = true
    }

    if shouldWake { wake() }
  }

  func invalidate() {
    displayLink?.invalidate()
    displayLink = nil
    msaaColor = nil
    msaaDepth = nil
    msaaSidePx = 0
    layer = nil
  }

  private func pauseAndReleaseTransientTargets() {
    displayLink?.isPaused = true
    msaaColor = nil
    msaaDepth = nil
    msaaSidePx = 0
  }

  private func configureLayer(_ metalLayer: CAMetalLayer, scale: CGFloat) {
    let sidePx = max(1, Int((Self.layerSidePt * scale).rounded()))
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    metalLayer.device = gpu.device
    metalLayer.pixelFormat = .bgra8Unorm
    metalLayer.framebufferOnly = true
    metalLayer.isOpaque = false
    metalLayer.presentsWithTransaction = false
    metalLayer.contentsScale = scale
    metalLayer.drawableSize = CGSize(width: sidePx, height: sidePx)
    CATransaction.commit()
  }

  private func ensureMsaaTargets(sidePx: Int) -> Bool {
    guard sidePx > 0 else { return false }
    if msaaSidePx == sidePx && msaaColor != nil && msaaDepth != nil { return true }
    if gpu.device.supportsFamily(.apple4),
      let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .memoryless)
    {
      msaaColor = pair.color
      msaaDepth = pair.depth
      msaaSidePx = sidePx
      return true
    }
    guard let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .private) else { return false }
    msaaColor = pair.color
    msaaDepth = pair.depth
    msaaSidePx = sidePx
    return true
  }

  private func stepAxis(_ ax: inout ToolbarSpringAxis, target: Float, params: ToolbarSpringParams, dt: Float) -> Bool {
    let acc = -params.k * (ax.v - target) - params.d * ax.vel
    ax.vel += acc * dt
    ax.v += ax.vel * dt
    if abs(ax.v - target) < params.epsV && abs(ax.vel) < params.epsVel {
      ax.v = target
      ax.vel = 0
      return false
    }
    return true
  }

  private func stepPhysics(dt: Float) -> Bool {
    let targetInv: Float = adaptiveObsidian != isLightTheme ? 1.0 : 0.0
    var tRx: Float = 0
    var tRy: Float = 0
    var tLift: Float = isPressed ? 0.22 : 0
    var tLx: Float = Toolbar3DConstants.baseLx
    var tLy: Float = Toolbar3DConstants.baseLy
    var tShLx: Float = Toolbar3DConstants.fixShLx
    var tShLy: Float = Toolbar3DConstants.fixShLy
    var tAwake: Float = isPressed ? Self.hoverAwake : Self.restAwake

    if !reduceMotion, let pt = hoverPoint {
      let half = Float(Self.logoVisualPt * 0.5)
      let nx = max(-1, min(1, (Float(pt.x) - half) / max(1, half)))
      let ny = max(-1, min(1, (Float(pt.y) - half) / max(1, half)))
      tRx = ny * Self.maxLogoTiltRad
      tRy = -nx * Self.maxLogoTiltRad
      tLift = 0.26
      tLx = Toolbar3DConstants.baseLx + nx * Toolbar3DConstants.lightFollow
      tLy = Toolbar3DConstants.baseLy + ny * Toolbar3DConstants.lightFollow
      tShLx = Toolbar3DConstants.fixShLx + nx * 0.35
      tShLy = Toolbar3DConstants.fixShLy + ny * 0.35
      tAwake = Self.hoverAwake
    }

    if reduceMotion {
      rx = ToolbarSpringAxis(v: 0)
      ry = ToolbarSpringAxis(v: 0)
      lift = ToolbarSpringAxis(v: 0)
      lx = ToolbarSpringAxis(v: Toolbar3DConstants.baseLx)
      ly = ToolbarSpringAxis(v: Toolbar3DConstants.baseLy)
      shLx = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLx)
      shLy = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLy)
      awake = ToolbarSpringAxis(v: Self.restAwake)
      invMix = ToolbarSpringAxis(v: targetInv)
      return false
    }

    var moving = false
    if stepAxis(&rx, target: tRx, params: Self.rotSpring, dt: dt) { moving = true }
    if stepAxis(&ry, target: tRy, params: Self.rotSpring, dt: dt) { moving = true }
    if stepAxis(&lift, target: tLift, params: Self.liftSpring, dt: dt) { moving = true }
    if stepAxis(&lx, target: tLx, params: Self.lightSpring, dt: dt) { moving = true }
    if stepAxis(&ly, target: tLy, params: Self.lightSpring, dt: dt) { moving = true }
    if stepAxis(&shLx, target: tShLx, params: Self.shSpring, dt: dt) { moving = true }
    if stepAxis(&shLy, target: tShLy, params: Self.shSpring, dt: dt) { moving = true }
    if stepAxis(&awake, target: tAwake, params: Self.awakeSpring, dt: dt) { moving = true }
    if stepAxis(&invMix, target: targetInv, params: Self.invSpring, dt: dt) { moving = true }
    return moving
  }

  private func packInstance(sidePx: Float) {
    guard let icon = gpu.asset.icons.first else { return }
    let lz = Toolbar3DConstants.baseLz
    let lLen = sqrt(lx.v * lx.v + ly.v * ly.v + lz * lz)
    let shLen = sqrt(shLx.v * shLx.v + shLy.v * shLy.v + lz * lz)

    instFloats[0] = 0.0
    instFloats[1] = 0.0
    instFloats[2] = 1.0
    instFloats[3] = 1.0
    instFloats[4] = rx.v
    instFloats[5] = ry.v
    instFloats[6] = lift.v
    instFloats[7] = isPressed ? 0.35 : 0.0
    instFloats[8] = Float(icon.chunkStart)
    instFloats[9] = Float(icon.chunkCount)
    instFloats[10] = icon.rEst
    instFloats[11] = 128.0 / max(1.0, sidePx)
    instFloats[12] = lx.v / max(1e-4, lLen)
    instFloats[13] = ly.v / max(1e-4, lLen)
    instFloats[14] = lz / max(1e-4, lLen)
    instFloats[15] = Toolbar3DConstants.perspFactor
    instFloats[16] = shLx.v / max(1e-4, shLen)
    instFloats[17] = shLy.v / max(1e-4, shLen)
    instFloats[18] = lz / max(1e-4, shLen)
    instFloats[19] = 0.0
    instFloats[20] = max(0.0, min(1.0, invMix.v))
    instFloats[21] = max(0.0, min(1.0, awake.v))
    instFloats[22] = 0.0
    instFloats[23] = 0.0
  }

  func stepFrame() {
    guard isSceneActive, let metalLayer = layer else {
      displayLink?.isPaused = true
      return
    }
    let now = CACurrentMediaTime()
    let dt = Float(min(0.033, max(0.001, now - lastFrameTime)))
    lastFrameTime = now

    let moving = stepPhysics(dt: dt)
    guard moving || needsRedraw else {
      displayLink?.isPaused = true
      return
    }

    if frameSemaphore.wait(timeout: .now() + .milliseconds(16)) != .success {
      return
    }

    let sidePx = max(1, Int((Self.layerSidePt * displayScale).rounded()))
    guard
      ensureMsaaTargets(sidePx: sidePx),
      let msaaColor,
      let msaaDepth,
      let cmdBuf = gpu.commandQueue.makeCommandBuffer()
    else {
      frameSemaphore.signal()
      return
    }

    let targetSize = CGSize(width: sidePx, height: sidePx)
    if metalLayer.drawableSize != targetSize {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      metalLayer.drawableSize = targetSize
      CATransaction.commit()
    }
    guard let drawable = metalLayer.nextDrawable(),
      drawable.texture.width == sidePx,
      drawable.texture.height == sidePx
    else {
      frameSemaphore.signal()
      needsRedraw = true
      return
    }

    let semaphore = frameSemaphore
    cmdBuf.addCompletedHandler { _ in semaphore.signal() }

    packInstance(sidePx: Float(sidePx))
    globFloats[0] = isLightTheme ? 1.0 : 0.0
    globFloats[4] = Self.shadowOpacity
    globFloats[5] = Toolbar3DConstants.shadowSoftness

    let slot = frameSlot
    frameSlot = (frameSlot + 1) % Toolbar3DMetalResources.maxInFlightFrames
    let instBuf = gpu.instBuffers[slot]
    let globBuf = gpu.globalsBuffers[slot]
    instFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress { memcpy(instBuf.contents(), base, bytes.count) }
    }
    globFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress { memcpy(globBuf.contents(), base, bytes.count) }
    }

    gpu.encodeSingleIconPass(
      cmdBuf: cmdBuf,
      iconIndex: 0,
      msaaColor: msaaColor,
      msaaDepth: msaaDepth,
      resolveTexture: drawable.texture,
      instBuf: instBuf,
      globBuf: globBuf
    )
    cmdBuf.present(drawable)
    cmdBuf.commit()
    needsRedraw = false

    if !moving {
      displayLink?.isPaused = true
    }
  }

  private func ensureDisplayLink() {
    guard displayLink == nil else { return }
    let proxy = LogoDisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(LogoDisplayLinkProxy.onFrame(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    link.isPaused = true
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func wake() {
    guard isSceneActive else { return }
    ensureDisplayLink()
    if displayLink?.isPaused == true {
      lastFrameTime = CACurrentMediaTime()
      displayLink?.isPaused = false
    }
  }
}
