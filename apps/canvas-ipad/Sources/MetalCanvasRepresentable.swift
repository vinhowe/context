import MetalKit
import SwiftUI
import UIKit

/// Custom demand-driven 120Hz `MTKView` handling 240Hz Apple Pencil ink, hover reticles, and simultaneous pan/pinch.
@MainActor
final class CanvasMTKView: MTKView, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
  let bridge: CanvasEngineBridge
  var renderer: MetalCanvasRenderer?

  private var activeInkTouch: UITouch?
  private var seenApplePencil = false
  private var sampleScratch: [Double] = []
  private var lastPanPoint: CGPoint = .zero
  private var lastPanTouchCount = 0
  private var lastPinchScale: CGFloat = 1.0
  private var panActive = false
  private var pinchActive = false

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    super.init(frame: .zero, device: MTLCreateSystemDefaultDevice())
    colorPixelFormat = .bgra8Unorm
    preferredFramesPerSecond = 120
    enableSetNeedsDisplay = false
    isPaused = false
    isMultipleTouchEnabled = true
    sampleScratch.reserveCapacity(128)

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    pan.delegate = self
    pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
    addGestureRecognizer(pan)

    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
    pinch.delegate = self
    addGestureRecognizer(pinch)

    let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
    addGestureRecognizer(hover)

    let dblTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    dblTap.numberOfTapsRequired = 2
    addGestureRecognizer(dblTap)

    let pencilInteraction = UIPencilInteraction()
    pencilInteraction.delegate = self
    addInteraction(pencilInteraction)
  }

  @available(*, unavailable)
  required init(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func syncInteractionState() {
    renderer?.isActivelyInteracting = (activeInkTouch != nil) || panActive || pinchActive
  }

  // MARK: - iPadOS Hardware Keyboard (`UIKeyCommand` HUD + Spring-Loaded `pressesBegan`/`pressesEnded`)

  override var canBecomeFirstResponder: Bool { true }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && !bridge.isPaletteOpen {
      becomeFirstResponder()
    }
  }

  override var keyCommands: [UIKeyCommand]? {
    var cmds: [UIKeyCommand] = []
    for action in bridge.searchActions(query: "") {
      guard let input = action.ui_key_input else { continue }
      var flags: UIKeyModifierFlags = []
      if (action.ui_key_mods & 1) != 0 { flags.insert(.command) }
      if (action.ui_key_mods & 2) != 0 { flags.insert(.shift) }
      if (action.ui_key_mods & 4) != 0 { flags.insert(.alternate) }
      let cmd = UIKeyCommand(
        title: action.fallback_title,
        action: #selector(handleRegistryKeyCommand(_:)),
        input: input,
        modifierFlags: flags,
        propertyList: action.id
      )
      cmd.wantsPriorityOverSystemBehavior = true
      cmds.append(cmd)
    }
    // Also bind Figma's `Cmd+/` alias to the unified Command Palette
    let slashPalette = UIKeyCommand(
      title: "Quick Actions",
      action: #selector(handleRegistryKeyCommand(_:)),
      input: "/",
      modifierFlags: .command,
      propertyList: "ui.command_palette"
    )
    slashPalette.wantsPriorityOverSystemBehavior = true
    cmds.append(slashPalette)
    return cmds
  }

  @objc private func handleRegistryKeyCommand(_ sender: UIKeyCommand) {
    guard let actionId = sender.propertyList as? String else { return }
    bridge.runAction(id: actionId, viewportW: bounds.width, viewportH: bounds.height)
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var handledAny = false
    for press in presses {
      guard let uiKey = press.key else { continue }
      var mods: UInt8 = 0
      if uiKey.modifierFlags.contains(.command) || uiKey.modifierFlags.contains(.control) {
        mods |= 1
      }
      if uiKey.modifierFlags.contains(.shift) { mods |= 2 }
      if uiKey.modifierFlags.contains(.alternate) { mods |= 4 }
      let code = Self.physicalCode(for: uiKey)
      let keyStr = uiKey.charactersIgnoringModifiers.isEmpty ? code : uiKey.charactersIgnoringModifiers
      if bridge.handleKeyDown(
        key: keyStr,
        code: code,
        mods: mods,
        nowMs: press.timestamp * 1000.0,
        viewportW: bounds.width,
        viewportH: bounds.height
      ) {
        handledAny = true
      }
    }
    if !handledAny {
      super.pressesBegan(presses, with: event)
    }
  }

  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var handledAny = false
    for press in presses {
      guard let uiKey = press.key else { continue }
      if bridge.handleKeyUp(code: Self.physicalCode(for: uiKey), nowMs: press.timestamp * 1000.0) {
        handledAny = true
      }
    }
    if !handledAny {
      super.pressesEnded(presses, with: event)
    }
  }

  private static func physicalCode(for key: UIKey) -> String {
    switch key.keyCode {
    case .keyboardSpacebar: return "Space"
    case .keyboard1: return "Digit1"
    case .keyboard2: return "Digit2"
    case .keyboard3: return "Digit3"
    case .keyboardOpenBracket: return "BracketLeft"
    case .keyboardCloseBracket: return "BracketRight"
    case .keyboardE: return "KeyE"
    case .keyboardP: return "KeyP"
    case .keyboardV: return "KeyV"
    case .keyboardH: return "KeyH"
    case .keyboardS: return "KeyS"
    default: return key.charactersIgnoringModifiers
    }
  }

  @objc private func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
    guard recognizer.state == .ended, bridge.toolMode == .select else { return }
    let pt = recognizer.location(in: self)
    bridge.beginEditing(atX: pt.x, y: pt.y)
  }

  // MARK: - Apple Pencil / Pointer Hover Reticle

  @objc private func handleHover(_ recognizer: UIHoverGestureRecognizer) {
    switch recognizer.state {
    case .began, .changed:
      // Show live hover profile whenever not actively drawing an ink stroke.
      if activeInkTouch == nil || bridge.toolMode == .eraser {
        renderer?.hoverPoint = recognizer.location(in: self)
      }
      renderer?.markActive()
    case .ended, .cancelled:
      if activeInkTouch == nil {
        renderer?.hoverPoint = nil
        renderer?.markActive()
      }
    default:
      break
    }
  }

  // MARK: - Apple Pencil / Ink Touch Fast Path (240Hz coalesced + predicted)

  private func shouldInk(touch: UITouch, allTouchCount: Int) -> Bool {
    if touch.type == .pencil {
      seenApplePencil = true
      return true
    }
    if seenApplePencil || allTouchCount > 1 {
      return false
    }
    return bridge.toolMode == .ink || bridge.toolMode == .eraser
  }

  private func cancelActiveInk() {
    guard activeInkTouch != nil else { return }
    activeInkTouch = nil
    renderer?.predictedInkFloats.removeAll(keepingCapacity: true)
    renderer?.hoverPoint = nil
    bridge.pointerCancel()
    syncInteractionState()
  }

  private func pressure(of touch: UITouch) -> Float {
    guard touch.maximumPossibleForce > 0 else { return 0.55 }
    return Float(max(0.15, min(1.0, touch.force / touch.maximumPossibleForce)))
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    renderer?.markActive()
    let allCount = event?.allTouches?.count ?? touches.count
    if allCount > 1, let active = activeInkTouch, active.type != .pencil {
      cancelActiveInk()
      super.touchesBegan(touches, with: event)
      return
    }
    guard activeInkTouch == nil,
      let touch = touches.first(where: { shouldInk(touch: $0, allTouchCount: allCount) })
    else {
      super.touchesBegan(touches, with: event)
      return
    }
    if touch.type == .pencil && bridge.toolMode == .select {
      bridge.setToolMode(.ink)
    }
    activeInkTouch = touch
    syncInteractionState()
    let pt = touch.location(in: self)
    renderer?.hoverPoint = bridge.toolMode == .eraser ? pt : nil
    bridge.pointerDown(x: pt.x, y: pt.y, tsMs: touch.timestamp * 1000.0, pressure: pressure(of: touch))
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activeInkTouch, touches.contains(active) else {
      super.touchesMoved(touches, with: event)
      return
    }
    let coalesced = event?.coalescedTouches(for: active) ?? [active]
    sampleScratch.removeAll(keepingCapacity: true)
    for sample in coalesced {
      let pt = sample.location(in: self)
      sampleScratch.append(pt.x)
      sampleScratch.append(pt.y)
      sampleScratch.append(sample.timestamp * 1000.0)
      sampleScratch.append(Double(pressure(of: sample)))
    }
    if bridge.toolMode == .eraser {
      renderer?.hoverPoint = active.location(in: self)
    }
    bridge.pointerMoveBatch(sampleScratch)
    updatePredictedTip(from: active, event: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activeInkTouch, touches.contains(active) else {
      super.touchesEnded(touches, with: event)
      return
    }
    activeInkTouch = nil
    renderer?.predictedInkFloats.removeAll(keepingCapacity: true)
    if bridge.toolMode == .eraser {
      renderer?.hoverPoint = nil
    }
    let pt = active.location(in: self)
    bridge.pointerUp(x: pt.x, y: pt.y, tsMs: active.timestamp * 1000.0, pressure: pressure(of: active))
    syncInteractionState()
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activeInkTouch, touches.contains(active) else {
      super.touchesCancelled(touches, with: event)
      return
    }
    activeInkTouch = nil
    renderer?.predictedInkFloats.removeAll(keepingCapacity: true)
    renderer?.hoverPoint = nil
    bridge.pointerCancel()
    syncInteractionState()
  }

  private func updatePredictedTip(from active: UITouch, event: UIEvent?) {
    guard let renderer else { return }
    renderer.predictedInkFloats.removeAll(keepingCapacity: true)
    guard bridge.toolMode == .ink else { return }
    guard let predicted = event?.predictedTouches(for: active), !predicted.isEmpty else { return }
    let frame = bridge.prepareFrame(viewportW: bounds.width, viewportH: bounds.height)
    let zoom = max(Float(frame.zoom), 0.02)
    let r = max(frame.active_pen_width * 0.42, 0.8)
    var prev = active.location(in: self)
    for nextTouch in predicted {
      let next = nextTouch.location(in: self)
      let p0x = Float(prev.x) / zoom
      let p0y = Float(prev.y) / zoom
      let p1x = Float(next.x) / zoom
      let p1y = Float(next.y) / zoom
      renderer.predictedInkFloats.append(contentsOf: [
        p0x, p0y, p1x, p1y,
        frame.active_color_r, frame.active_color_g, frame.active_color_b, frame.active_color_a * 0.85,
        r, r, 0.0, 0.0,
      ])
      prev = next
    }
  }

  // MARK: - Simultaneous Pan + Pinch Gestures

  @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
    let touches = recognizer.numberOfTouches
    if !bridge.isSpacePanning && touches == 1 && (bridge.toolMode == .ink || bridge.toolMode == .eraser) && !seenApplePencil {
      return
    }
    switch recognizer.state {
    case .began:
      panActive = true
      syncInteractionState()
      if activeInkTouch?.type != .pencil { cancelActiveInk() }
      lastPanPoint = recognizer.location(in: self)
      lastPanTouchCount = touches
      renderer?.markActive()
    case .changed:
      let pt = recognizer.location(in: self)
      if touches != lastPanTouchCount {
        lastPanPoint = pt
        lastPanTouchCount = touches
        return
      }
      bridge.pan(dx: pt.x - lastPanPoint.x, dy: pt.y - lastPanPoint.y)
      lastPanPoint = pt
    default:
      panActive = false
      lastPanTouchCount = 0
      syncInteractionState()
    }
  }

  @objc private func handlePinch(_ recognizer: UIPinchGestureRecognizer) {
    guard recognizer.numberOfTouches >= 2 else {
      if recognizer.state != .changed {
        pinchActive = false
        syncInteractionState()
      }
      lastPinchScale = recognizer.scale
      return
    }
    let mid = recognizer.location(in: self)
    switch recognizer.state {
    case .began:
      pinchActive = true
      syncInteractionState()
      if activeInkTouch?.type != .pencil { cancelActiveInk() }
      lastPinchScale = recognizer.scale
      renderer?.markActive()
    case .changed:
      let factor = Double(recognizer.scale / max(lastPinchScale, 0.001))
      lastPinchScale = recognizer.scale
      bridge.zoom(anchorX: mid.x, anchorY: mid.y, factor: factor)
    default:
      pinchActive = false
      syncInteractionState()
    }
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }

  func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
    switch UIPencilInteraction.preferredTapAction {
    case .ignore:
      break
    case .switchPrevious:
      bridge.togglePreviousTool()
    case .switchEraser:
      bridge.toggleEraser()
    default:
      bridge.toggleEraser()
    }
  }
}

struct MetalCanvasRepresentable: UIViewRepresentable {
  let bridge: CanvasEngineBridge

  func makeUIView(context: Context) -> CanvasMTKView {
    let view = CanvasMTKView(bridge: bridge)
    let renderer = MetalCanvasRenderer(mtkView: view, bridge: bridge)
    view.renderer = renderer
    view.delegate = renderer
    bridge.onNeedsRedraw = { [weak renderer] in
      renderer?.markActive()
    }
    return view
  }

  func updateUIView(_ uiView: CanvasMTKView, context: Context) {
    if !bridge.isPaletteOpen && bridge.editSession == nil && uiView.window != nil && !uiView.isFirstResponder {
      uiView.becomeFirstResponder()
    }
  }
}
