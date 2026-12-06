import Metal
import QuartzCore
import UIKit

/// Weak proxy target so `CADisplayLink` never retains `Icon3DMetalSurface`.
@MainActor
private final class DisplayLinkProxy: NSObject {
  weak var owner: Icon3DMetalSurface?

  init(owner: Icon3DMetalSurface) {
    self.owner = owner
  }

  @objc func onFrame(_ link: CADisplayLink) {
    owner?.onTick?()
  }
}

/// Shared demand-driven 120Hz ProMotion Metal submission surface used by both `Toolbar3DMetalEngine`
/// and `ContextLogo3DEngine`: owns triple-buffered frame pacing, `.memoryless` 4x MSAA tile targets,
/// `CAMetalLayer` sizing, and `CADisplayLink` lifecycle (0 FPS / 0 GPU work at idle).
@MainActor
final class Icon3DMetalSurface {
  let gpu: Toolbar3DMetalResources
  var onTick: (() -> Void)?

  private var displayLink: CADisplayLink?
  private let frameSemaphore = DispatchSemaphore(value: Toolbar3DMetalResources.maxInFlightFrames)
  private var frameSlot: Int = 0
  private var msaaColor: MTLTexture?
  private var msaaDepth: MTLTexture?
  private var msaaSidePx: Int = 0
  private(set) var usesMemorylessMsaa: Bool = false
  private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()

  init(gpu: Toolbar3DMetalResources) {
    self.gpu = gpu
  }

  func configureLayer(_ layer: CAMetalLayer, sidePx: Int, scale: CGFloat) {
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

  @discardableResult
  func ensureMsaaTargets(sidePx: Int) -> Bool {
    guard sidePx > 0 else { return false }
    if msaaSidePx == sidePx && msaaColor != nil && msaaDepth != nil { return true }
    if gpu.device.supportsFamily(.apple4),
      let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .memoryless)
    {
      msaaColor = pair.color
      msaaDepth = pair.depth
      msaaSidePx = sidePx
      usesMemorylessMsaa = true
      return true
    }
    guard let pair = gpu.makeMsaaPair(sidePx: sidePx, storageMode: .private) else { return false }
    msaaColor = pair.color
    msaaDepth = pair.depth
    msaaSidePx = sidePx
    usesMemorylessMsaa = false
    return true
  }

  func nextDt() -> Float {
    let now = CACurrentMediaTime()
    let dt = Float(min(0.033, max(0.001, now - lastFrameTime)))
    lastFrameTime = now
    return dt
  }

  func wake() {
    if displayLink == nil {
      let proxy = DisplayLinkProxy(owner: self)
      let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.onFrame(_:)))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
      link.isPaused = true
      link.add(to: .main, forMode: .common)
      displayLink = link
    }
    if displayLink?.isPaused == true {
      lastFrameTime = CACurrentMediaTime()
      displayLink?.isPaused = false
    }
  }

  func pause() {
    displayLink?.isPaused = true
  }

  func pauseAndRelease() {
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
  }

  func submitIcons(
    sidePx: Int,
    instFloats: [Float],
    globFloats: [Float],
    items: [(iconIndex: Int, layer: CAMetalLayer)]
  ) -> (encoded: Int, missed: Set<Int>)? {
    // Acquire semaphore strictly BEFORE requesting any CAMetalLayer.nextDrawable().
    guard frameSemaphore.wait(timeout: .now() + .milliseconds(16)) == .success else { return nil }
    guard
      ensureMsaaTargets(sidePx: sidePx),
      let msaaColor,
      let msaaDepth,
      let cmdBuf = gpu.commandQueue.makeCommandBuffer()
    else {
      frameSemaphore.signal()
      return nil
    }

    let semaphore = frameSemaphore
    cmdBuf.addCompletedHandler { _ in semaphore.signal() }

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

    var encoded = 0
    var missed: Set<Int> = []
    let targetSize = CGSize(width: sidePx, height: sidePx)
    for item in items {
      guard item.iconIndex < gpu.ranges.count else { continue }
      if item.layer.drawableSize != targetSize {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        item.layer.drawableSize = targetSize
        CATransaction.commit()
      }
      guard
        let drawable = item.layer.nextDrawable(),
        drawable.texture.width == sidePx,
        drawable.texture.height == sidePx
      else {
        missed.insert(item.iconIndex)
        continue
      }
      gpu.encodeSingleIconPass(
        cmdBuf: cmdBuf,
        iconIndex: item.iconIndex,
        msaaColor: msaaColor,
        msaaDepth: msaaDepth,
        resolveTexture: drawable.texture,
        instBuf: instBuf,
        globBuf: globBuf
      )
      cmdBuf.present(drawable)
      encoded += 1
    }

    cmdBuf.commit()
    return (encoded, missed)
  }
}

/// Shared demand-driven 120Hz ProMotion Metal engine driving all per-button square `CAMetalLayer`s.
@MainActor
final class Toolbar3DMetalEngine {
  private let surface: Icon3DMetalSurface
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

  private(set) var lastEncodedIconCount: Int = 0
  var usesMemorylessMsaa: Bool { surface.usesMemorylessMsaa }
  var iconCount: Int { surface.gpu.asset.icons.count }
  var device: MTLDevice { surface.gpu.device }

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
    self.surface = Icon3DMetalSurface(gpu: gpu)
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
    self.surface.onTick = { [weak self] in self?.stepFrame() }
  }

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
      surface.configureLayer(layer, sidePx: currentSidePx(scale: clampedScale), scale: clampedScale)
      if prev !== layer {
        needsRedraw[index] = true
        wake()
      }
    }
    if layers.allSatisfy({ $0 == nil }) {
      surface.pauseAndRelease()
    }
  }

  func updateLayout(tileSize: CGFloat, podGap: CGFloat, isVertical: Bool) {
    let sizeChanged = abs(tileSizePt - tileSize) > 0.25
    guard sizeChanged || abs(podGapPt - podGap) > 0.25 || self.isVertical != isVertical else { return }
    tileSizePt = tileSize
    podGapPt = podGap
    self.isVertical = isVertical
    if sizeChanged {
      let sidePx = currentSidePx(scale: displayScale)
      for layer in layers.compactMap({ $0 }) {
        surface.configureLayer(layer, sidePx: sidePx, scale: displayScale)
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
        if !reduceMotion { markAllDirty() }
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
        surface.pauseAndRelease()
        return
      }
      markAllDirty()
      needsWake = true
    }

    if needsWake { wake() }
  }

  func pauseAndReleaseTransientTargets() { surface.pauseAndRelease() }

  func invalidate() {
    surface.invalidate()
    for i in layers.indices { layers[i] = nil }
  }

  @discardableResult
  func ensureMsaaTargets(sidePx: Int) -> Bool {
    surface.ensureMsaaTargets(sidePx: sidePx)
  }

  func computeDirtyIndices(dt: Float) -> (dirty: [Int], anyMoving: Bool) {
    let layerSide = Float(Self.layerSidePoints(for: tileSizePt))
    let iconSize = Float(max(30, (tileSizePt * 0.88).rounded()))
    let quadSz = iconSize * 1.28
    let sidePx = Float(currentSidePx(scale: displayScale))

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
    for (idx, icon) in surface.gpu.asset.icons.enumerated() {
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
      if moving || needsRedraw[idx] { dirty.append(idx) }
    }
    return (dirty, anyMoving)
  }

  func stepFrame() {
    guard isSceneActive else {
      surface.pause()
      return
    }
    let dt = surface.nextDt()
    let (dirtyIndices, anyMoving) = computeDirtyIndices(dt: dt)
    let items: [(iconIndex: Int, layer: CAMetalLayer)] = dirtyIndices.compactMap { idx in
      guard let layer = layers[idx] else { return nil }
      return (idx, layer)
    }

    if items.isEmpty {
      lastEncodedIconCount = 0
      if !anyMoving { surface.pause() }
      return
    }

    globFloats[0] = isLightTheme ? 1.0 : 0.0
    globFloats[4] = Toolbar3DConstants.shadowOpacity
    globFloats[5] = Toolbar3DConstants.shadowSoftness

    guard
      let result = surface.submitIcons(
        sidePx: currentSidePx(scale: displayScale),
        instFloats: instFloats,
        globFloats: globFloats,
        items: items
      )
    else { return }

    for item in items {
      needsRedraw[item.iconIndex] = result.missed.contains(item.iconIndex)
    }
    lastEncodedIconCount = result.encoded

    if !anyMoving && result.missed.isEmpty && !needsRedraw.contains(true) {
      surface.pause()
    }
  }

  private func currentSidePx(scale: CGFloat) -> Int {
    max(1, Int((Self.layerSidePoints(for: tileSizePt) * scale).rounded()))
  }

  private func markAllDirty() {
    for i in needsRedraw.indices { needsRedraw[i] = true }
  }

  private func wake() {
    guard isSceneActive else { return }
    surface.wake()
  }
}
