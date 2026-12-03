import Metal
import QuartzCore
import UIKit

/// Weak proxy target so `CADisplayLink` never retains `Toolbar3DMetalEngine`.
@MainActor
private final class DisplayLinkProxy: NSObject {
  weak var owner: Toolbar3DMetalEngine?

  init(owner: Toolbar3DMetalEngine) {
    self.owner = owner
  }

  @objc func onFrame(_ link: CADisplayLink) {
    owner?.stepFrame()
  }
}

/// Shared demand-driven 120Hz ProMotion Metal engine driving all 9 per-button square `CAMetalLayer`s.
/// Owns ONE `MTLDevice`, ONE `MTLCommandQueue`, ONE baked `Toolbar3DMetalResources`, ONE shared
/// `.memoryless` 4x MSAA tile target, and ONE `CADisplayLink` (paused at idle -> 0 FPS / 0 GPU work).
/// Encodes only dirty/animating icons into a single `MTLCommandBuffer` per active tick.
@MainActor
final class Toolbar3DMetalEngine {
  private let gpu: Toolbar3DMetalResources
  private var displayLink: CADisplayLink?
  private let frameSemaphore = DispatchSemaphore(value: Toolbar3DMetalResources.maxInFlightFrames)
  private var frameSlot: Int = 0

  private var msaaColor: MTLTexture?
  private var msaaDepth: MTLTexture?
  private var msaaSidePx: Int = 0
  private(set) var usesMemorylessMsaa: Bool = false

  private var layers: [CAMetalLayer?]
  private var needsRedraw: [Bool]
  private var springs: [ToolbarIconSpring]
  private var instFloats: [Float]
  private var globFloats = [Float](repeating: 0, count: 8)

  private var tileSizePt: CGFloat = 48
  private var podGapPt: CGFloat = 8
  private var isVertical: Bool = false
  private var displayScale: CGFloat = 2
  private var activeIdx: Int = 0
  private var hoverIdx: Int = -1
  private var pointerPos: CGPoint = .zero
  private var pointerNear: Bool = false
  private var isLightTheme: Bool = true
  private var reduceMotion: Bool = false
  private var isSceneActive: Bool = true
  private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()

  private(set) var lastEncodedIconCount: Int = 0

  var iconCount: Int { gpu.asset.icons.count }

  static let tileBleedMultiplier: CGFloat = 1.5

  static func layerSidePoints(for tileSize: CGFloat) -> CGFloat {
    (tileSize * tileBleedMultiplier).rounded()
  }

  init?(initialActiveIdx: Int, isLightTheme: Bool, reduceMotion: Bool) {
    guard
      let device = MTLCreateSystemDefaultDevice(),
      let gpu = Toolbar3DMetalResources.create(device: device, pixelFormat: .bgra8Unorm)
    else {
      return nil
    }
    self.gpu = gpu
    let count = gpu.asset.icons.count
    self.layers = Array(repeating: nil, count: count)
    self.needsRedraw = Array(repeating: true, count: count)
    self.instFloats = [Float](repeating: 0, count: count * 24)
    self.activeIdx = max(0, min(count - 1, initialActiveIdx))
    self.isLightTheme = isLightTheme
    self.reduceMotion = reduceMotion

    var initialSprings = (0..<count).map { _ -> ToolbarIconSpring in
      var sp = ToolbarIconSpring()
      sp.snapIdleInitial()
      return sp
    }
    if initialSprings.indices.contains(self.activeIdx) {
      initialSprings[self.activeIdx].snapActiveInitial()
    }
    self.springs = initialSprings
  }

  var device: MTLDevice { gpu.device }

  func registerLayer(_ layer: CAMetalLayer?, for index: Int, scale: CGFloat) {
    guard layers.indices.contains(index) else { return }
    let prev = layers[index]
    layers[index] = layer
    if let layer {
      let clampedScale = max(1, min(3, scale))
      if abs(displayScale - clampedScale) > 0.01 {
        displayScale = clampedScale
        markAllDirty()
      }
      configureLayer(layer, scale: clampedScale)
      if prev !== layer {
        needsRedraw[index] = true
        wake()
      }
    }
    if layers.allSatisfy({ $0 == nil }) {
      pauseAndReleaseTransientTargets()
    }
  }

  func updateLayout(tileSize: CGFloat, podGap: CGFloat, isVertical: Bool) {
    let changed =
      abs(tileSizePt - tileSize) > 0.25
      || abs(podGapPt - podGap) > 0.25
      || self.isVertical != isVertical
    guard changed else { return }
    let sizeChanged = abs(tileSizePt - tileSize) > 0.25
    tileSizePt = tileSize
    podGapPt = podGap
    self.isVertical = isVertical
    if sizeChanged {
      for layer in layers.compactMap({ $0 }) {
        configureLayer(layer, scale: displayScale)
      }
      markAllDirty()
      wake()
    }
  }

  func updateState(
    activeIdx: Int,
    hoverIdx: Int,
    pressedIdx: Int?,
    pointerPos: CGPoint?,
    isLightTheme: Bool,
    reduceMotion: Bool,
    isSceneActive: Bool
  ) {
    let clampedActive = max(0, min(iconCount - 1, activeIdx))
    var needsWake = false

    if clampedActive != self.activeIdx {
      let prevActive = self.activeIdx
      self.activeIdx = clampedActive
      if !reduceMotion && springs.indices.contains(clampedActive) {
        springs[clampedActive].lift.vel += 1.4
      }
      if needsRedraw.indices.contains(prevActive) { needsRedraw[prevActive] = true }
      needsRedraw[clampedActive] = true
      needsWake = true
    }

    if hoverIdx != self.hoverIdx {
      if needsRedraw.indices.contains(self.hoverIdx) { needsRedraw[self.hoverIdx] = true }
      if needsRedraw.indices.contains(hoverIdx) { needsRedraw[hoverIdx] = true }
      self.hoverIdx = hoverIdx
      needsWake = true
    }

    for i in springs.indices {
      let nextPressed = (pressedIdx == i)
      if springs[i].pressed != nextPressed {
        springs[i].pressed = nextPressed
        needsRedraw[i] = true
        needsWake = true
      }
    }

    if let pos = pointerPos {
      if !self.pointerNear || abs(pos.x - self.pointerPos.x) > 0.25 || abs(pos.y - self.pointerPos.y) > 0.25 {
        self.pointerPos = pos
        self.pointerNear = true
        markPointerAffectedDirty()
        needsWake = true
      }
    } else if self.pointerNear {
      self.pointerNear = false
      markAllDirty()
      needsWake = true
    }

    if isLightTheme != self.isLightTheme {
      self.isLightTheme = isLightTheme
      markAllDirty()
      needsWake = true
    }

    if reduceMotion != self.reduceMotion {
      self.reduceMotion = reduceMotion
      markAllDirty()
      needsWake = true
    }

    if isSceneActive != self.isSceneActive {
      self.isSceneActive = isSceneActive
      if !isSceneActive {
        pauseAndReleaseTransientTargets()
        return
      }
      markAllDirty()
      needsWake = true
    }

    if needsWake {
      wake()
    }
  }

  func pauseAndReleaseTransientTargets() {
    displayLink?.isPaused = true
    msaaColor = nil
    msaaDepth = nil
    msaaSidePx = 0
  }

  func invalidate() {
    displayLink?.invalidate()
    displayLink = nil
    msaaColor = nil
    msaaDepth = nil
    msaaSidePx = 0
    for i in layers.indices { layers[i] = nil }
  }

  /// Exposed for deterministic unit testing of MSAA target allocation (`.memoryless` preferred).
  @discardableResult
  func ensureMsaaTargets(sidePx: Int) -> Bool {
    guard sidePx > 0 else { return false }
    if msaaSidePx == sidePx && msaaColor != nil && msaaDepth != nil {
      return true
    }

    if gpu.device.supportsFamily(.apple4),
      let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .memoryless)
    {
      msaaColor = pair.color
      msaaDepth = pair.depth
      msaaSidePx = sidePx
      usesMemorylessMsaa = true
      return true
    }

    guard let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .private) else {
      return false
    }
    msaaColor = pair.color
    msaaDepth = pair.depth
    msaaSidePx = sidePx
    usesMemorylessMsaa = false
    return true
  }

  /// Exposed for unit testing selective dirty-icon calculation.
  func computeDirtyIndices(dt: Float) -> (dirty: [Int], anyMoving: Bool) {
    let layerSide = Float(Self.layerSidePoints(for: tileSizePt))
    let iconSize = Float(max(30, (tileSizePt * 0.88).rounded()))
    let quadSz = iconSize * 1.28
    let sidePx = Float(max(1, Int((CGFloat(layerSide) * displayScale).rounded())))

    let ptr = ToolbarPointerState(
      pointerX: Float(pointerPos.x),
      pointerY: Float(pointerPos.y),
      pointerNear: pointerNear,
      activeIdx: activeIdx,
      hoverIdx: hoverIdx,
      canvasPtW: layerSide,
      canvasPtH: layerSide,
      canvasPxW: sidePx,
      reduceMotion: reduceMotion
    )

    var dirty: [Int] = []
    var anyMoving = false
    for (idx, icon) in gpu.asset.icons.enumerated() {
      guard idx < springs.count else { continue }
      let dockCenter = IslandPodsDockGeometry.buttonCenter(
        index: idx,
        isVertical: isVertical,
        tileSize: tileSizePt,
        podGap: podGapPt
      )
      let metric = ToolbarButtonMetric(
        cx: layerSide * 0.5,
        cy: layerSide * 0.5,
        quadSz: quadSz,
        dockCx: Float(dockCenter.x),
        dockCy: Float(dockCenter.y),
        size: Float(max(1, tileSizePt))
      )
      let moving = Toolbar3DPhysics.stepAndPackIcon(
        index: idx,
        icon: icon,
        spring: &springs[idx],
        metric: metric,
        ptr: ptr,
        dt: dt,
        out: &instFloats
      )
      if moving { anyMoving = true }
      if moving || needsRedraw[idx] {
        dirty.append(idx)
      }
    }
    return (dirty, anyMoving)
  }

  func stepFrame() {
    guard isSceneActive else {
      displayLink?.isPaused = true
      return
    }

    let now = CACurrentMediaTime()
    let dt = Float(min(0.033, max(0.001, now - lastFrameTime)))
    lastFrameTime = now

    let (dirtyIndices, anyMoving) = computeDirtyIndices(dt: dt)
    let readyDirty = dirtyIndices.filter { layers[$0] != nil }

    if readyDirty.isEmpty {
      lastEncodedIconCount = 0
      if !anyMoving {
        displayLink?.isPaused = true
      }
      return
    }

    // Acquire semaphore strictly BEFORE requesting any CAMetalLayer.nextDrawable().
    if frameSemaphore.wait(timeout: .now() + .milliseconds(16)) != .success {
      return
    }

    let layerSidePt = Self.layerSidePoints(for: tileSizePt)
    let sidePx = max(1, Int((layerSidePt * displayScale).rounded()))

    guard
      ensureMsaaTargets(sidePx: sidePx),
      let msaaColor,
      let msaaDepth,
      let cmdBuf = gpu.commandQueue.makeCommandBuffer()
    else {
      frameSemaphore.signal()
      return
    }

    let semaphore = frameSemaphore
    cmdBuf.addCompletedHandler { _ in
      semaphore.signal()
    }

    globFloats[0] = isLightTheme ? 1.0 : 0.0
    globFloats[4] = Toolbar3DConstants.shadowOpacity
    globFloats[5] = Toolbar3DConstants.shadowSoftness

    let slot = frameSlot
    frameSlot = (frameSlot + 1) % Toolbar3DMetalResources.maxInFlightFrames
    let instBuf = gpu.instBuffers[slot]
    let globBuf = gpu.globalsBuffers[slot]
    instFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress {
        memcpy(instBuf.contents(), base, bytes.count)
      }
    }
    globFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress {
        memcpy(globBuf.contents(), base, bytes.count)
      }
    }

    var encodedCount = 0
    var missedDrawable = false
    for idx in readyDirty {
      guard let layer = layers[idx], idx < gpu.ranges.count else { continue }
      let targetDrawableSize = CGSize(width: sidePx, height: sidePx)
      if layer.drawableSize != targetDrawableSize {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.drawableSize = targetDrawableSize
        CATransaction.commit()
      }
      guard let drawable = layer.nextDrawable() else {
        needsRedraw[idx] = true
        missedDrawable = true
        continue
      }
      if drawable.texture.width != sidePx || drawable.texture.height != sidePx {
        needsRedraw[idx] = true
        missedDrawable = true
        continue
      }
      gpu.encodeSingleIconPass(
        cmdBuf: cmdBuf,
        iconIndex: idx,
        msaaColor: msaaColor,
        msaaDepth: msaaDepth,
        resolveTexture: drawable.texture,
        instBuf: instBuf,
        globBuf: globBuf
      )
      cmdBuf.present(drawable)
      needsRedraw[idx] = false
      encodedCount += 1
    }

    cmdBuf.commit()
    lastEncodedIconCount = encodedCount

    if !anyMoving && !missedDrawable && !needsRedraw.contains(true) {
      displayLink?.isPaused = true
    }
  }

  private func configureLayer(_ layer: CAMetalLayer, scale: CGFloat) {
    let sidePt = Self.layerSidePoints(for: tileSizePt)
    let sidePx = max(1, Int((sidePt * scale).rounded()))
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.device = gpu.device
    layer.pixelFormat = .bgra8Unorm
    layer.framebufferOnly = true
    layer.isOpaque = false
    layer.presentsWithTransaction = false
    layer.contentsScale = scale
    layer.drawableSize = CGSize(width: sidePx, height: sidePx)
    CATransaction.commit()
  }

  private func markAllDirty() {
    for i in needsRedraw.indices { needsRedraw[i] = true }
  }

  private func markPointerAffectedDirty() {
    if reduceMotion { return }
    // Pointer proximity relights all icons within 260pt (entire dock); mark registered icons dirty.
    markAllDirty()
  }

  private func ensureDisplayLink() {
    guard displayLink == nil else { return }
    let proxy = DisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.onFrame(_:)))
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
