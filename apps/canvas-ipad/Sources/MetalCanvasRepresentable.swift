import MetalKit
import SwiftUI
import UIKit

/// Custom demand-driven 120Hz `MTKView` forwarding unified pointer gestures straight into Rust,
/// with 240Hz Apple Pencil coalescing/prediction, simultaneous 2-finger pan/pinch, and native `UIContextMenuInteraction`.
@MainActor
final class CanvasMTKView: MTKView, UIGestureRecognizerDelegate, UIPencilInteractionDelegate,
  UIContextMenuInteractionDelegate
{
  let bridge: CanvasEngineBridge
  var renderer: MetalCanvasRenderer?

  private var activePointerTouch: UITouch?
  private var seenApplePencil = false
  private var sampleScratch: [Double] = []
  private var lastPanPoint: CGPoint = .zero
  private var lastPanTouchCount = 0
  private var lastPinchScale: CGFloat = 1.0
  private var panActive = false
  private var pinchActive = false
  private var panRecognizer: UIPanGestureRecognizer?
  private var cachedA11yElements: [UIAccessibilityElement] = []
  private var lastA11yStructureKey: String = ""
  private var lastA11yGeometryKey: String = ""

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
    pan.cancelsTouchesInView = false
    pan.minimumNumberOfTouches = 2
    pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
    panRecognizer = pan
    addGestureRecognizer(pan)

    let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
    pinch.delegate = self
    pinch.cancelsTouchesInView = false
    addGestureRecognizer(pinch)

    let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
    addGestureRecognizer(hover)

    let dblTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    dblTap.numberOfTapsRequired = 2
    dblTap.cancelsTouchesInView = false
    addGestureRecognizer(dblTap)

    let pencilInteraction = UIPencilInteraction()
    pencilInteraction.delegate = self
    addInteraction(pencilInteraction)

    let contextMenu = UIContextMenuInteraction(delegate: self)
    addInteraction(contextMenu)
  }

  @available(*, unavailable)
  required init(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func syncInteractionState() {
    renderer?.isActivelyInteracting = (activePointerTouch != nil) || panActive || pinchActive
  }

  // MARK: - Native iPadOS Context Menu (Long-Press & Magic Keyboard Secondary-Click)

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    cancelActivePointer()
    let actions = bridge.prepareContextMenu(atX: location.x, y: location.y)
    guard !actions.isEmpty else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self else { return nil }
      let items = actions.map { action in
        UIAction(
          title: action.fallback_title,
          image: UIImage(systemName: Self.symbolName(for: action.id)),
          attributes: action.destructive ? .destructive : []
        ) { [weak self] _ in
          guard let self else { return }
          self.bridge.runAction(
            id: action.id,
            viewportW: self.bounds.width,
            viewportH: self.bounds.height
          )
        }
      }
      return UIMenu(title: "", children: items)
    }
  }

  private static func symbolName(for actionId: String) -> String {
    switch actionId {
    case "edit.delete_selection": return "trash"
    case "edit.duplicate_selection": return "plus.square.on.square"
    case "arrange.group": return "square.on.square.dashed"
    case "arrange.ungroup": return "rectangle.on.rectangle.slash"
    case "connector.cycle_caps": return "arrow.left.and.right"
    case "connector.edit_label": return "tag"
    case "arrange.bring_forward", "edit.bring_forward": return "square.2.layers.3d.top.filled"
    case "arrange.send_backward", "edit.send_backward": return "square.2.layers.3d.bottom.filled"
    case "edit.edit_selected_card": return "pencil"
    case "editor.toggle_card_chrome", "edit.toggle_card_chrome": return "square.dashed"
    case "board.create_card": return "plus.rectangle"
    case "tool.section": return "rectangle.dashed"
    case "edit.select_all": return "checkmark.square"
    case "edit.undo": return "arrow.uturn.backward"
    case "edit.redo": return "arrow.uturn.forward"
    case "view.zoom_reset": return "1.magnifyingglass"
    default: return "command"
    }
  }

  // MARK: - iPadOS Hardware Keyboard (`UIKeyCommand` HUD + Spring-Loaded `pressesBegan`/`pressesEnded`)

  override var canBecomeFirstResponder: Bool { true }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let hasModal = window?.rootViewController?.presentedViewController != nil
    if window != nil
      && !hasModal
      && !bridge.isPaletteOpen
      && bridge.editSession == nil
      && bridge.editingSectionId == nil
      && bridge.editingConnectorId == nil
      && bridge.activeWidget == nil
    {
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
    let slashPalette = UIKeyCommand(
      title: "Quick Actions",
      action: #selector(handleRegistryKeyCommand(_:)),
      input: "/",
      modifierFlags: .command,
      propertyList: "ui.command_palette"
    )
    slashPalette.wantsPriorityOverSystemBehavior = true
    cmds.append(slashPalette)
    let tabNext = UIKeyCommand(
      title: "Select Next Sibling",
      action: #selector(handleTabKeyCommand(_:)),
      input: "\t",
      modifierFlags: [],
      propertyList: false
    )
    tabNext.wantsPriorityOverSystemBehavior = true
    cmds.append(tabNext)
    let tabPrev = UIKeyCommand(
      title: "Select Previous Sibling",
      action: #selector(handleTabKeyCommand(_:)),
      input: "\t",
      modifierFlags: .shift,
      propertyList: true
    )
    tabPrev.wantsPriorityOverSystemBehavior = true
    cmds.append(tabPrev)
    return cmds
  }

  @objc private func handleTabKeyCommand(_ sender: UIKeyCommand) {
    let reverse = (sender.propertyList as? Bool) ?? false
    _ = bridge.handleKeyDown(
      key: "Tab",
      code: "Tab",
      mods: reverse ? 2 : 0,
      nowMs: ProcessInfo.processInfo.systemUptime * 1000.0,
      viewportW: bounds.width,
      viewportH: bounds.height
    )
  }

  @objc private func handleRegistryKeyCommand(_ sender: UIKeyCommand) {
    guard let actionId = sender.propertyList as? String else { return }
    bridge.runAction(id: actionId, viewportW: bounds.width, viewportH: bounds.height)
  }

  private static func encodeMods(_ flags: UIKeyModifierFlags?) -> UInt8 {
    guard let flags else { return 0 }
    var mods: UInt8 = 0
    if flags.contains(.command) || flags.contains(.control) { mods |= 1 }
    if flags.contains(.shift) { mods |= 2 }
    if flags.contains(.alternate) { mods |= 4 }
    return mods
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var handledAny = false
    for press in presses {
      guard let uiKey = press.key else { continue }
      let mods = Self.encodeMods(uiKey.modifierFlags)
      let code = Self.physicalCode(for: uiKey)
      let keyStr = Self.logicalKey(for: uiKey, fallbackCode: code)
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

  private static func logicalKey(for key: UIKey, fallbackCode: String) -> String {
    switch key.keyCode {
    case .keyboardReturnOrEnter, .keypadEnter: return "Enter"
    case .keyboardEscape: return "Escape"
    case .keyboardTab: return "Tab"
    case .keyboardDeleteOrBackspace: return "Backspace"
    case .keyboardDeleteForward: return "Delete"
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    case .keyboardSpacebar: return " "
    default:
      return key.charactersIgnoringModifiers.isEmpty ? fallbackCode : key.charactersIgnoringModifiers
    }
  }

  private static func physicalCode(for key: UIKey) -> String {
    switch key.keyCode {
    case .keyboardSpacebar: return "Space"
    case .keyboardTab: return "Tab"
    case .keyboard1: return "Digit1"
    case .keyboard2: return "Digit2"
    case .keyboard3: return "Digit3"
    case .keyboardOpenBracket: return "BracketLeft"
    case .keyboardCloseBracket: return "BracketRight"
    case .keyboardC: return "KeyC"
    case .keyboardE: return "KeyE"
    case .keyboardP: return "KeyP"
    case .keyboardV: return "KeyV"
    case .keyboardH: return "KeyH"
    case .keyboardT: return "KeyT"
    case .keyboardS: return "KeyS"
    case .keyboardA: return "KeyA"
    case .keyboardD: return "KeyD"
    case .keyboardL: return "KeyL"
    case .keyboardG: return "KeyG"
    case .keyboardX: return "KeyX"
    case .keyboardDeleteOrBackspace: return "Backspace"
    case .keyboardDeleteForward: return "Delete"
    case .keyboardEscape: return "Escape"
    case .keyboardReturnOrEnter, .keypadEnter: return "Enter"
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    default: return key.charactersIgnoringModifiers
    }
  }

  @objc private func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
    guard recognizer.state == .ended else { return }
    if bridge.activeWidget != nil || bridge.isCapturingWidgetSnapshot {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      return
    }
    guard bridge.toolMode == .select else { return }
    cancelActivePointer()
    let pt = recognizer.location(in: self)
    if !bridge.beginEditing(atX: pt.x, y: pt.y) {
      bridge.beginWidgetInteraction(atX: pt.x, y: pt.y)
    }
  }

  // MARK: - Apple Pencil / Pointer Hover

  @objc private func handleHover(_ recognizer: UIHoverGestureRecognizer) {
    switch recognizer.state {
    case .began, .changed:
      let pt = recognizer.location(in: self)
      bridge.pointerHoverUnified(x: pt.x, y: pt.y)
      if bridge.toolMode == .ink || bridge.toolMode == .eraser {
        if activePointerTouch == nil || bridge.toolMode == .eraser {
          renderer?.hoverPoint = pt
        }
      } else {
        renderer?.hoverPoint = nil
      }
      renderer?.markActive()
    case .ended, .cancelled:
      if activePointerTouch == nil {
        renderer?.hoverPoint = nil
        renderer?.markActive()
      }
    default:
      break
    }
  }

  // MARK: - Unified Pointer Fast Path (Select, Text, Hand, Ink, Eraser -> Rust)

  private func cancelActivePointer() {
    guard activePointerTouch != nil else {
      syncInteractionState()
      return
    }
    activePointerTouch = nil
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
    if let active = activePointerTouch,
      active.phase == .ended || active.phase == .cancelled
        || !(event?.allTouches?.contains(active) ?? false)
    {
      cancelActivePointer()
    }
    if bridge.activeWidget != nil || bridge.isCapturingWidgetSnapshot {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      return
    }
    let allCount = event?.allTouches?.count ?? touches.count
    if allCount > 1 {
      if activePointerTouch?.type != .pencil {
        cancelActivePointer()
      }
      super.touchesBegan(touches, with: event)
      return
    }

    guard activePointerTouch == nil, let touch = touches.first else {
      super.touchesBegan(touches, with: event)
      return
    }

    // Clicking/tapping anywhere outside an active editor commits text cleanly (Figma semantics).
    if bridge.editSession != nil || bridge.editingSectionId != nil || bridge.editingConnectorId != nil {
      window?.endEditing(true)
      if bridge.editSession != nil {
        bridge.endEditing()
      }
      if bridge.toolMode == .text {
        bridge.setToolMode(.select)
      }
    }
    let hasModal = window?.rootViewController?.presentedViewController != nil
    if !isFirstResponder
      && !hasModal
      && !bridge.isPaletteOpen
      && bridge.editSession == nil
      && bridge.editingSectionId == nil
      && bridge.editingConnectorId == nil
      && bridge.activeWidget == nil
      && window != nil
    {
      becomeFirstResponder()
    }

    let mods = Self.encodeMods(event?.modifierFlags)

    if touch.type == .pencil {
      seenApplePencil = true
      if bridge.toolMode == .hand {
        bridge.setToolMode(.ink)
      }
    } else if seenApplePencil && (bridge.toolMode == .ink || bridge.toolMode == .eraser) {
      // Palm/finger rejection while Apple Pencil is active in drawing modes: route finger as hand pan!
      activePointerTouch = touch
      syncInteractionState()
      let pt = touch.location(in: self)
      bridge.pointerDownUnified(
        x: pt.x,
        y: pt.y,
        tsMs: touch.timestamp * 1000.0,
        pressure: pressure(of: touch),
        mods: mods,
        forcePan: true
      )
      return
    }

    let pt = touch.location(in: self)
    // Figma Text (`T`) tool: single tap on an existing card/text enters editing immediately.
    if bridge.toolMode == .text && bridge.beginEditing(atX: pt.x, y: pt.y) {
      return
    }

    activePointerTouch = touch
    syncInteractionState()
    renderer?.hoverPoint = bridge.toolMode == .eraser ? pt : nil
    bridge.pointerDownUnified(
      x: pt.x,
      y: pt.y,
      tsMs: touch.timestamp * 1000.0,
      pressure: pressure(of: touch),
      mods: mods,
      forcePan: false
    )
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activePointerTouch, touches.contains(active) else {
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
    let mods = Self.encodeMods(event?.modifierFlags)
    bridge.pointerMoveUnifiedBatch(sampleScratch, mods: mods)
    updatePredictedTip(from: active, event: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activePointerTouch, touches.contains(active) else {
      super.touchesEnded(touches, with: event)
      return
    }
    activePointerTouch = nil
    renderer?.predictedInkFloats.removeAll(keepingCapacity: true)
    if bridge.toolMode == .eraser {
      renderer?.hoverPoint = nil
    }
    let pt = active.location(in: self)
    bridge.pointerUpUnified(
      x: pt.x,
      y: pt.y,
      tsMs: active.timestamp * 1000.0,
      pressure: pressure(of: active)
    )
    syncInteractionState()
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let active = activePointerTouch, touches.contains(active) else {
      super.touchesCancelled(touches, with: event)
      return
    }
    cancelActivePointer()
  }

  private func updatePredictedTip(from active: UITouch, event: UIEvent?) {
    guard let renderer else { return }
    renderer.predictedInkFloats.removeAll(keepingCapacity: true)
    guard bridge.toolMode == .ink, active.type == .pencil || !seenApplePencil else { return }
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

  // MARK: - Simultaneous 2-Finger Pan + Pinch Gestures

  @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
    guard bridge.activeWidget == nil && !bridge.isCapturingWidgetSnapshot else {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      panActive = false
      lastPanTouchCount = 0
      syncInteractionState()
      return
    }
    let touches = recognizer.numberOfTouches
    switch recognizer.state {
    case .began:
      panActive = true
      syncInteractionState()
      if activePointerTouch?.type != .pencil { cancelActivePointer() }
      lastPanPoint = recognizer.location(in: self)
      lastPanTouchCount = touches
      renderer?.markActive()
    case .changed:
      let pt = recognizer.location(in: self)
      if !panActive || touches != lastPanTouchCount {
        panActive = true
        syncInteractionState()
        lastPanPoint = pt
        lastPanTouchCount = touches
        renderer?.markActive()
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
    guard bridge.activeWidget == nil && !bridge.isCapturingWidgetSnapshot else {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      pinchActive = false
      lastPinchScale = recognizer.scale
      syncInteractionState()
      return
    }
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
      if activePointerTouch?.type != .pencil { cancelActivePointer() }
      lastPinchScale = recognizer.scale
      renderer?.markActive()
    case .changed:
      if !pinchActive {
        pinchActive = true
        syncInteractionState()
        lastPinchScale = recognizer.scale
        renderer?.markActive()
        return
      }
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

  // MARK: - VoiceOver SemanticTree Projection

  override var isAccessibilityElement: Bool {
    get { false }
    set {}
  }

  override var accessibilityElements: [Any]? {
    get { cachedA11yElements }
    set {}
  }

  func updateSemanticAccessibility(tree: CanvasSemanticTree) {
    let structureKey = tree.reading_order
      .map { "\($0.id):\($0.role):\($0.label)" }
      .joined(separator: "|")
    let geomKey = tree.reading_order
      .map { "\(Int($0.screen_rect.x)),\(Int($0.screen_rect.y)),\(Int($0.screen_rect.width)),\(Int($0.screen_rect.height))" }
      .joined(separator: "|")
    guard structureKey != lastA11yStructureKey || geomKey != lastA11yGeometryKey else {
      return
    }
    let structureChanged = structureKey != lastA11yStructureKey
    lastA11yStructureKey = structureKey
    lastA11yGeometryKey = geomKey

    cachedA11yElements = tree.reading_order.map { node in
      let element = UIAccessibilityElement(accessibilityContainer: self)
      element.accessibilityLabel = node.label
      element.accessibilityFrameInContainerSpace = CGRect(
        x: node.screen_rect.x,
        y: node.screen_rect.y,
        width: max(24.0, node.screen_rect.width),
        height: max(24.0, node.screen_rect.height)
      )
      if node.role == "section" || node.heading_level != nil {
        element.accessibilityTraits = .header
      } else if node.role == "widget" {
        let nodeId = node.id
        element.accessibilityTraits = .button
        element.accessibilityCustomActions = [
          UIAccessibilityCustomAction(name: "Activate Widget") { [weak self] _ in
            MainActor.assumeIsolated {
              self?.bridge.beginWidgetInteraction(nodeId: nodeId) ?? false
            }
          }
        ]
      } else if node.role == "card" {
        element.accessibilityTraits = .staticText
        let centerX = node.screen_rect.x + node.screen_rect.width * 0.5
        let centerY = node.screen_rect.y + node.screen_rect.height * 0.5
        element.accessibilityCustomActions = [
          UIAccessibilityCustomAction(name: "Edit Card") { [weak self] _ in
            MainActor.assumeIsolated {
              self?.bridge.beginEditing(atX: centerX, y: centerY) ?? false
            }
          }
        ]
      } else {
        element.accessibilityTraits = .staticText
      }
      return element
    }

    if structureChanged {
      UIAccessibility.post(notification: .layoutChanged, argument: nil)
    }
  }
}

struct MetalCanvasRepresentable: UIViewRepresentable {
  let bridge: CanvasEngineBridge
  let semanticTree: CanvasSemanticTree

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
    uiView.updateSemanticAccessibility(tree: semanticTree)
    let hasModal = uiView.window?.rootViewController?.presentedViewController != nil
    if !hasModal
      && !bridge.isPaletteOpen
      && bridge.editSession == nil
      && bridge.editingSectionId == nil
      && bridge.editingConnectorId == nil
      && bridge.activeWidget == nil
      && uiView.window != nil
      && !uiView.isFirstResponder
    {
      uiView.becomeFirstResponder()
    }
  }

  static func dismantleUIView(_ uiView: CanvasMTKView, coordinator: ()) {
    uiView.isPaused = true
    uiView.delegate = nil
    uiView.renderer = nil
    uiView.resignFirstResponder()
  }
}
