import MetalKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Custom demand-driven 120Hz `MTKView` forwarding unified pointer gestures straight into Rust,
/// with 240Hz Apple Pencil coalescing/prediction, simultaneous 2-finger touch/trackpad pan/pinch,
/// right-click `UIContextMenuInteraction`, and non-blocking touch long-press `UIEditMenuInteraction`.
@MainActor
final class CanvasMTKView: MTKView, UIGestureRecognizerDelegate, UIPencilInteractionDelegate,
  UIContextMenuInteractionDelegate, UIEditMenuInteractionDelegate, UIDropInteractionDelegate
{
  private static let contextMenuAnchorId = "canvas-context-anchor"
  private static let touchLongPressDelayNs: UInt64 = 550_000_000
  private static let touchLongPressMoveSlopPt: Double = 10.0
  private static let transformHandleHitRadiusPt: Double = 20.0
  private static let rotateHandleHitRadiusPt: Double = 24.0
  private static let selectionCornerInnerHitPt: Double = 12.0
  private static let selectionCornerRotateOuterPt: Double = 28.0
  private static let selectionCornerRotateOverlapPt: Double = 8.0
  private static let selectionEdgeOuterHitPt: Double = 14.0
  private static let selectionEdgeInnerHitPt: Double = 6.0
  private static let scrollWheelZoomGain: Double = 0.0045
  private static let maxScrollZoomStepPt: Double = 220.0

  let bridge: CanvasEngineBridge
  var renderer: MetalCanvasRenderer?
  var onDropProviders: (([NSItemProvider], CGPoint) -> Void)?

  private var activePointerTouch: UITouch?
  private var trackedTouches: Set<UITouch> = []
  private var pointerGeneration: UInt64 = 0
  private var pointerDownLocation: CGPoint = .zero
  private var pointerMovedBeyondSlop = false
  private var longPressTask: Task<Void, Never>?
  private var editMenuInteraction: UIEditMenuInteraction?
  private var activeEditMenuId: String?
  private var touchEditMenuPresented = false
  private var pendingEditMenuActions: [CanvasContextAction] = []
  private var pendingEditMenuPoint: CGPoint = .zero
  private let contextMenuAnchor = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
  private var seenApplePencil = false
  private var lastHoverPoint: CGPoint?
  private var sampleScratch: [Double] = []
  private var lastPanPoint: CGPoint = .zero
  private var lastPanTouchCount = 0
  private var lastTrackpadScrollTranslation: CGPoint = .zero
  private var lastPinchScale: CGFloat = 1.0
  private var panActive = false
  private var trackpadScrollActive = false
  private var pinchActive = false
  private var pinchStartedWithTrackpad = false
  private var panRecognizer: UIPanGestureRecognizer?
  private var trackpadScrollRecognizer: UIPanGestureRecognizer?
  private var cachedA11yElements: [UIAccessibilityElement] = []
  private var lastA11yStructureKey: String = ""
  private var lastA11yGeometryKey: String = ""
  private var brightnessObserver: NSObjectProtocol?
  private var activeObserver: NSObjectProtocol?

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    super.init(frame: .zero, device: MTLCreateSystemDefaultDevice())
    accessibilityIdentifier = "canvas-viewport"
    colorPixelFormat = .rgba16Float
    if let metalLayer = layer as? CAMetalLayer {
      metalLayer.colorspace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB)
      metalLayer.wantsExtendedDynamicRangeContent = true
    }
    preferredFramesPerSecond = 120
    enableSetNeedsDisplay = false
    isPaused = false
    isMultipleTouchEnabled = true
    sampleScratch.reserveCapacity(128)

    contextMenuAnchor.backgroundColor = .clear
    contextMenuAnchor.isUserInteractionEnabled = false
    addSubview(contextMenuAnchor)

    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    pan.delegate = self
    pan.cancelsTouchesInView = false
    pan.minimumNumberOfTouches = 2
    pan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
    panRecognizer = pan
    addGestureRecognizer(pan)

    let trackpadScroll = UIPanGestureRecognizer(
      target: self,
      action: #selector(handleTrackpadScroll(_:))
    )
    trackpadScroll.delegate = self
    trackpadScroll.cancelsTouchesInView = false
    trackpadScroll.allowedTouchTypes = []
    trackpadScroll.allowedScrollTypesMask = .all
    trackpadScrollRecognizer = trackpadScroll
    addGestureRecognizer(trackpadScroll)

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

    let editMenu = UIEditMenuInteraction(delegate: self)
    addInteraction(editMenu)
    editMenuInteraction = editMenu

    let dropInteraction = UIDropInteraction(delegate: self)
    addInteraction(dropInteraction)
  }

  @available(*, unavailable)
  required init(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func syncInteractionState() {
    renderer?.isActivelyInteracting =
      (activePointerTouch != nil) || panActive || trackpadScrollActive || pinchActive
  }

  // MARK: - Native iPadOS Menus (Trackpad Right-Click Context Menu & Non-Blocking Touch Long-Press)

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    // Reject UIContextMenuInteraction's ~150ms direct-touch preview probe so pausing on an object
    // never cancels active touches or drags. Trackpad/mouse secondary clicks (and Control-clicks)
    // arrive with no active primary touch and open the full native context menu immediately.
    pruneEndedTrackedTouches(event: nil)
    guard activePointerTouch == nil, trackedTouches.isEmpty, !panActive, !trackpadScrollActive,
      !pinchActive
    else {
      return nil
    }
    dismissTouchEditMenu()
    let actions = bridge.prepareContextMenu(atX: location.x, y: location.y)
    guard !actions.isEmpty else { return nil }
    contextMenuAnchor.center = location
    return UIContextMenuConfiguration(
      identifier: Self.contextMenuAnchorId as NSString,
      previewProvider: nil
    ) { [weak self] _ in
      self?.makeContextMenu(from: actions)
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    contextMenuAnchorPreview()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    dismissalPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    contextMenuAnchorPreview()
  }

  private func contextMenuAnchorPreview() -> UITargetedPreview? {
    guard contextMenuAnchor.window != nil else { return nil }
    let params = UIPreviewParameters()
    params.backgroundColor = .clear
    params.shadowPath = UIBezierPath()
    return UITargetedPreview(view: contextMenuAnchor, parameters: params)
  }

  nonisolated func editMenuInteraction(
    _ interaction: UIEditMenuInteraction,
    menuFor configuration: UIEditMenuConfiguration,
    suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    MainActor.assumeIsolated {
      guard !pendingEditMenuActions.isEmpty else { return nil }
      return makeContextMenu(from: pendingEditMenuActions)
    }
  }

  nonisolated func editMenuInteraction(
    _ interaction: UIEditMenuInteraction,
    targetRectFor configuration: UIEditMenuConfiguration
  ) -> CGRect {
    MainActor.assumeIsolated {
      CGRect(
        x: pendingEditMenuPoint.x - 12,
        y: pendingEditMenuPoint.y - 12,
        width: 24,
        height: 24
      )
    }
  }

  nonisolated func editMenuInteraction(
    _ interaction: UIEditMenuInteraction,
    willDismissMenuFor configuration: UIEditMenuConfiguration,
    animator: any UIEditMenuInteractionAnimating
  ) {
    MainActor.assumeIsolated {
      if let dismissedId = configuration.identifier as? String, dismissedId == activeEditMenuId {
        activeEditMenuId = nil
        touchEditMenuPresented = false
        pendingEditMenuActions = []
      }
    }
  }

  // MARK: - Drag & Drop (`UIDropInteractionDelegate`)

  nonisolated func dropInteraction(
    _ interaction: UIDropInteraction,
    canHandle session: any UIDropSession
  ) -> Bool {
    nonisolated(unsafe) let dropSession = session
    return MainActor.assumeIsolated {
      dropSession.hasItemsConforming(toTypeIdentifiers: [
        UTType.image.identifier,
        UTType.pdf.identifier,
      ])
    }
  }

  nonisolated func dropInteraction(
    _ interaction: UIDropInteraction,
    sessionDidUpdate session: any UIDropSession
  ) -> UIDropProposal {
    MainActor.assumeIsolated {
      UIDropProposal(operation: .copy)
    }
  }

  nonisolated func dropInteraction(
    _ interaction: UIDropInteraction,
    performDrop session: any UIDropSession
  ) {
    nonisolated(unsafe) let dropSession = session
    MainActor.assumeIsolated {
      let providers = dropSession.items.map(\.itemProvider)
      let loc = dropSession.location(in: self)
      onDropProviders?(providers, loc)
    }
  }

  private func makeContextMenu(from actions: [CanvasContextAction]) -> UIMenu {
    let items = actions.map { action in
      UIAction(
        title: action.fallback_title,
        image: UIImage(systemName: Self.symbolName(for: action)),
        attributes: action.destructive ? .destructive : []
      ) { [weak self] _ in
        guard let self else { return }
        self.bridge.runAction(
          id: action.id,
          viewportW: self.bounds.width,
          viewportH: self.bounds.height,
          source: .menu
        )
      }
    }
    return UIMenu(title: "", children: items)
  }

  private func cancelPendingLongPress() {
    longPressTask?.cancel()
    longPressTask = nil
  }

  private func dismissTouchEditMenu() {
    guard touchEditMenuPresented || activeEditMenuId != nil || !pendingEditMenuActions.isEmpty else {
      return
    }
    activeEditMenuId = nil
    touchEditMenuPresented = false
    pendingEditMenuActions = []
    editMenuInteraction?.dismissMenu()
  }

  private func scheduleTouchLongPress(generation: UInt64, origin: CGPoint) {
    cancelPendingLongPress()
    longPressTask = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: Self.touchLongPressDelayNs)
      guard !Task.isCancelled, let self else { return }
      self.presentTouchEditMenuIfStationary(generation: generation, origin: origin)
    }
  }

  private func presentTouchEditMenuIfStationary(generation: UInt64, origin: CGPoint) {
    guard pointerGeneration == generation,
      let active = activePointerTouch,
      active.type == .direct,
      active.phase != .ended,
      active.phase != .cancelled,
      !pointerMovedBeyondSlop,
      !panActive,
      !trackpadScrollActive,
      !pinchActive,
      bridge.toolMode == .select,
      bridge.editSession == nil
    else { return }

    let current = active.location(in: self)
    let travel = hypot(Double(current.x - origin.x), Double(current.y - origin.y))
    guard travel < Self.touchLongPressMoveSlopPt else {
      pointerMovedBeyondSlop = true
      return
    }

    let actions = bridge.prepareContextMenu(atX: origin.x, y: origin.y)
    guard !actions.isEmpty else { return }

    let menuId = "canvas-touch-menu-\(generation)"
    activeEditMenuId = menuId
    pendingEditMenuActions = actions
    pendingEditMenuPoint = origin
    touchEditMenuPresented = true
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
    UIImpactFeedbackGenerator(style: .light, view: self).impactOccurred(at: origin)
    let config = UIEditMenuConfiguration(identifier: menuId as NSString, sourcePoint: origin)
    editMenuInteraction?.presentEditMenu(with: config)
  }

  private func isNearSelectionTransformHandle(_ pt: CGPoint) -> Bool {
    let overlay = bridge.selectionOverlay
    let px = Double(pt.x)
    let py = Double(pt.y)
    let radius = Self.transformHandleHitRadiusPt
    if let rot = overlay.rotate_handle,
      hypot(px - rot.x, py - rot.y) <= Self.rotateHandleHitRadiusPt
    {
      return true
    }
    if let conn = overlay.connector_handles {
      if hypot(px - conn.start.x, py - conn.start.y) <= radius
        || hypot(px - conn.end.x, py - conn.end.y) <= radius
      {
        return true
      }
    }
    if let sb = overlay.selection_box, overlay.connector_handles == nil {
      return isNearSelectionBoxBorder(sb, px: px, py: py)
    }
    for handle in overlay.handles where hypot(px - handle.x, py - handle.y) <= radius {
      return true
    }
    return false
  }

  private func isNearSelectionBoxBorder(_ sb: CanvasScreenBox, px: Double, py: Double) -> Bool {
    let cx = sb.x + sb.width * 0.5
    let cy = sb.y + sb.height * 0.5
    let dx = px - cx
    let dy = py - cy
    let cosR = cos(-sb.rotation_rad)
    let sinR = sin(-sb.rotation_rad)
    let lx = dx * cosR - dy * sinR + sb.width * 0.5
    let ly = dx * sinR + dy * cosR + sb.height * 0.5

    let cornerInnerX = min(Self.selectionCornerInnerHitPt, sb.width * 0.25)
    let cornerInnerY = min(Self.selectionCornerInnerHitPt, sb.height * 0.25)
    let radius = Self.transformHandleHitRadiusPt
    let corners: [(Double, Double, Double, Double)] = [
      (0, 0, 1, 1),
      (sb.width, 0, -1, 1),
      (sb.width, sb.height, -1, -1),
      (0, sb.height, 1, -1),
    ]
    let rotateOverlapX = min(Self.selectionCornerRotateOverlapPt, sb.width * 0.25)
    let rotateOverlapY = min(Self.selectionCornerRotateOverlapPt, sb.height * 0.25)
    for (cx0, cy0, sx, sy) in corners {
      let cdx = lx - cx0
      let cdy = ly - cy0
      if hypot(cdx, cdy) <= radius && cdx * sx <= cornerInnerX && cdy * sy <= cornerInnerY {
        return true
      }
      let ox = cdx * -sx
      let oy = cdy * -sy
      if (ox > 0 || oy > 0)
        && ox >= -rotateOverlapX && ox <= Self.selectionCornerRotateOuterPt
        && oy >= -rotateOverlapY && oy <= Self.selectionCornerRotateOuterPt
      {
        return true
      }
    }

    let edgeInnerX = min(Self.selectionEdgeInnerHitPt, sb.width * 0.25)
    let edgeInnerY = min(Self.selectionEdgeInnerHitPt, sb.height * 0.25)
    let outer = Self.selectionEdgeOuterHitPt
    let onVerticalEdge =
      ly >= 0 && ly <= sb.height
      && ((lx >= -outer && lx <= edgeInnerX)
        || (lx >= sb.width - edgeInnerX && lx <= sb.width + outer))
    let onHorizontalEdge =
      lx >= 0 && lx <= sb.width
      && ((ly >= -outer && ly <= edgeInnerY)
        || (ly >= sb.height - edgeInnerY && ly <= sb.height + outer))
    return onVerticalEdge || onHorizontalEdge
  }

  private func pruneEndedTrackedTouches(event: UIEvent?) {
    trackedTouches = trackedTouches.filter { touch in
      if touch.phase == .ended || touch.phase == .cancelled {
        return false
      }
      if let all = event?.allTouches, !all.contains(touch) {
        return false
      }
      return true
    }
  }

  private static func symbolName(for action: CanvasContextAction) -> String {
    if action.id == "arrange.toggle_lock" {
      return action.copy_id == "action.unlock_selection" ? "lock.open" : "lock"
    }
    if action.id == "arrange.toggle_aspect_lock" {
      return action.copy_id == "action.unlock_aspect_ratio" ? "aspectratio.fill" : "aspectratio"
    }
    return symbolName(for: action.id)
  }

  private static func symbolName(for actionId: String) -> String {
    switch actionId {
    case "edit.delete_selection": return "trash"
    case "edit.duplicate_selection": return "plus.square.on.square"
    case "arrange.group": return "square.on.square.dashed"
    case "arrange.ungroup": return "rectangle.on.rectangle.slash"
    case "arrange.toggle_lock": return "lock"
    case "arrange.toggle_aspect_lock": return "aspectratio"
    case "arrange.unlock_all_media": return "lock.open"
    case "connector.cycle_caps": return "arrow.left.and.right"
    case "connector.edit_label": return "tag"
    case "arrange.bring_forward", "edit.bring_forward": return "square.2.layers.3d.top.filled"
    case "arrange.send_backward", "edit.send_backward": return "square.2.layers.3d.bottom.filled"
    case "edit.edit_selected_card": return "pencil"
    case "tool.card": return "note.text"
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
    if window == nil {
      if let obs = brightnessObserver {
        NotificationCenter.default.removeObserver(obs)
        brightnessObserver = nil
      }
      if let obs = activeObserver {
        NotificationCenter.default.removeObserver(obs)
        activeObserver = nil
      }
      cancelPendingLongPress()
      dismissTouchEditMenu()
      lastHoverPoint = nil
      trackedTouches.removeAll()
      panActive = false
      trackpadScrollActive = false
      pinchActive = false
      pinchStartedWithTrackpad = false
      lastTrackpadScrollTranslation = .zero
      cancelActivePointer()
    } else {
      if let metalLayer = layer as? CAMetalLayer {
        metalLayer.colorspace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB)
        metalLayer.wantsExtendedDynamicRangeContent = true
      }
      if brightnessObserver == nil {
        brightnessObserver = NotificationCenter.default.addObserver(
          forName: UIScreen.brightnessDidChangeNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.renderer?.markActive()
          }
        }
      }
      if activeObserver == nil {
        activeObserver = NotificationCenter.default.addObserver(
          forName: UIApplication.didBecomeActiveNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          MainActor.assumeIsolated {
            self?.renderer?.markActive()
          }
        }
      }
      renderer?.markActive()
      DispatchQueue.main.async { [weak self] in
        guard let self, let window = self.window else { return }
        let hasModal = window.rootViewController?.presentedViewController != nil
        if !hasModal
          && !self.bridge.isPaletteOpen
          && self.bridge.editSession == nil
          && self.bridge.editingSectionId == nil
          && self.bridge.editingConnectorId == nil
          && self.bridge.activeWidget == nil
          && !self.isFirstResponder
        {
          self.becomeFirstResponder()
        }
      }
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
    bridge.runAction(
      id: actionId,
      viewportW: bounds.width,
      viewportH: bounds.height,
      source: .shortcut
    )
  }

  private static func pointerMods(from flags: UIKeyModifierFlags?) -> UInt8 {
    guard let flags else { return 0 }
    var mods: UInt8 = 0
    if flags.contains(.command) { mods |= 1 }
    if flags.contains(.shift) { mods |= 2 }
    if flags.contains(.alternate) { mods |= 4 }
    return mods
  }

  private func refreshHoverIfCommandKey(_ uiKey: UIKey, pressed: Bool) {
    guard activePointerTouch == nil, let pt = lastHoverPoint else { return }
    guard uiKey.keyCode == .keyboardLeftGUI || uiKey.keyCode == .keyboardRightGUI else { return }
    let flags =
      pressed
      ? uiKey.modifierFlags.union(.command)
      : uiKey.modifierFlags.subtracting(.command)
    bridge.pointerHoverUnified(x: pt.x, y: pt.y, mods: Self.pointerMods(from: flags))
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var handledAny = false
    for press in presses {
      guard let uiKey = press.key else { continue }
      refreshHoverIfCommandKey(uiKey, pressed: true)
      var mods: UInt8 = 0
      if uiKey.modifierFlags.contains(.command) || uiKey.modifierFlags.contains(.control) {
        mods |= 1
      }
      if uiKey.modifierFlags.contains(.shift) { mods |= 2 }
      if uiKey.modifierFlags.contains(.alternate) { mods |= 4 }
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
      refreshHoverIfCommandKey(uiKey, pressed: false)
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
    dismissTouchEditMenu()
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
      lastHoverPoint = pt
      let mods = Self.pointerMods(from: recognizer.modifierFlags)
      bridge.pointerHoverUnified(x: pt.x, y: pt.y, mods: mods, force: recognizer.state == .began)
      if bridge.toolMode == .ink || bridge.toolMode == .eraser {
        if activePointerTouch == nil || bridge.toolMode == .eraser {
          renderer?.hoverPoint = pt
        }
      } else {
        renderer?.hoverPoint = nil
      }
      renderer?.markActive()
    case .ended, .cancelled:
      lastHoverPoint = nil
      if activePointerTouch == nil {
        bridge.pointerHoverEnded()
        renderer?.hoverPoint = nil
        renderer?.markActive()
      }
    default:
      break
    }
  }

  // MARK: - Unified Pointer Fast Path (Select, Text, Hand, Ink, Eraser -> Rust)

  private func beginActivePointer(touch: UITouch, at pt: CGPoint, allowTouchLongPress: Bool) {
    cancelPendingLongPress()
    pointerGeneration &+= 1
    activePointerTouch = touch
    pointerDownLocation = pt
    pointerMovedBeyondSlop = false
    syncInteractionState()
    if allowTouchLongPress {
      scheduleTouchLongPress(generation: pointerGeneration, origin: pt)
    }
  }

  private func cancelActivePointer() {
    cancelPendingLongPress()
    pointerGeneration &+= 1
    guard activePointerTouch != nil else {
      syncInteractionState()
      return
    }
    activePointerTouch = nil
    pointerMovedBeyondSlop = false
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
    let g = (bridge.toolMode == .ink || bridge.toolMode == .eraser) ? "ink" : "drag"
    renderer?.noteInput(timestamp: event?.timestamp ?? CACurrentMediaTime(), gesture: g)
    renderer?.markActive()
    pruneEndedTrackedTouches(event: event)

    // Let Control+click on a trackpad/mouse pass straight through to UIContextMenuInteraction.
    let isControlSecondaryClick =
      touches.count == 1
      && touches.first?.type == .indirectPointer
      && (event?.modifierFlags.contains(.control) ?? false)
    if isControlSecondaryClick {
      cancelPendingLongPress()
      dismissTouchEditMenu()
      super.touchesBegan(touches, with: event)
      return
    }

    trackedTouches.formUnion(touches)
    dismissTouchEditMenu()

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
      cancelPendingLongPress()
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
      let hadSection = bridge.editingSectionId != nil
      let hadConnector = bridge.editingConnectorId != nil
      window?.endEditing(true)
      if bridge.editSession != nil {
        bridge.endEditing()
      }
      if hadSection || hadConnector {
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          if hadSection && self.bridge.editingSectionId != nil {
            self.bridge.setEditingSection(nil)
          }
          if hadConnector && self.bridge.editingConnectorId != nil {
            self.bridge.setEditingConnector(nil)
          }
        }
      }
      if bridge.toolMode == .text || bridge.toolMode == .card {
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

    let mods = Self.pointerMods(from: event?.modifierFlags)

    if touch.type == .pencil {
      seenApplePencil = true
      if bridge.toolMode == .hand {
        bridge.setToolMode(.ink)
      }
    } else if seenApplePencil && (bridge.toolMode == .ink || bridge.toolMode == .eraser) {
      // Palm/finger rejection while Apple Pencil is active in drawing modes: route finger as hand pan!
      let pt = touch.location(in: self)
      beginActivePointer(touch: touch, at: pt, allowTouchLongPress: false)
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

    let hitTransformHandle =
      bridge.toolMode == .select && (mods & 1) == 0 && isNearSelectionTransformHandle(pt)
    let allowTouchLongPress =
      touch.type == .direct
      && bridge.toolMode == .select
      && bridge.editSession == nil
      && !panActive
      && !trackpadScrollActive
      && !pinchActive
      && !hitTransformHandle

    beginActivePointer(touch: touch, at: pt, allowTouchLongPress: allowTouchLongPress)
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
    let g = (bridge.toolMode == .ink || bridge.toolMode == .eraser) ? "ink" : "drag"
    renderer?.noteInput(timestamp: event?.timestamp ?? active.timestamp, gesture: g)
    let currentPt = active.location(in: self)
    if !pointerMovedBeyondSlop,
      hypot(
        Double(currentPt.x - pointerDownLocation.x),
        Double(currentPt.y - pointerDownLocation.y)
      ) >= Self.touchLongPressMoveSlopPt
    {
      pointerMovedBeyondSlop = true
      cancelPendingLongPress()
      if touchEditMenuPresented {
        dismissTouchEditMenu()
      }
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
      renderer?.hoverPoint = currentPt
    }
    let mods = Self.pointerMods(from: event?.modifierFlags)
    bridge.pointerMoveUnifiedBatch(sampleScratch, mods: mods)
    updatePredictedTip(from: active, event: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    trackedTouches.subtract(touches)
    guard let active = activePointerTouch, touches.contains(active) else {
      super.touchesEnded(touches, with: event)
      return
    }
    let shouldCancelSubSlopDragForMenu = touchEditMenuPresented && !pointerMovedBeyondSlop
    cancelPendingLongPress()
    pointerGeneration &+= 1
    activePointerTouch = nil
    pointerMovedBeyondSlop = false
    renderer?.predictedInkFloats.removeAll(keepingCapacity: true)
    if bridge.toolMode == .eraser {
      renderer?.hoverPoint = nil
    }
    if shouldCancelSubSlopDragForMenu && bridge.selectionOverlay.marquee == nil {
      // Stationary long-press on an object opened the edit menu: restore any sub-slop fingertip
      // jitter while keeping the selection and edit menu intact.
      bridge.pointerCancel()
    } else {
      let pt = active.location(in: self)
      bridge.pointerUpUnified(
        x: pt.x,
        y: pt.y,
        tsMs: active.timestamp * 1000.0,
        pressure: pressure(of: active)
      )
    }
    syncInteractionState()
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    trackedTouches.subtract(touches)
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
    let isDark = traitCollection.userInterfaceStyle == .dark
    let frame = bridge.prepareFrame(viewportW: bounds.width, viewportH: bounds.height, isDark: isDark)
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

  // MARK: - Simultaneous 2-Finger Touch Pan, Trackpad Scroll & Pinch Gestures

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
      cancelPendingLongPress()
      dismissTouchEditMenu()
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
      renderer?.noteInput(timestamp: CACurrentMediaTime(), gesture: "pan_zoom")
      renderer?.markActive()
    default:
      panActive = false
      lastPanTouchCount = 0
      syncInteractionState()
    }
  }

  @objc private func handleTrackpadScroll(_ recognizer: UIPanGestureRecognizer) {
    guard bridge.activeWidget == nil && !bridge.isCapturingWidgetSnapshot else {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      trackpadScrollActive = false
      lastTrackpadScrollTranslation = .zero
      syncInteractionState()
      return
    }
    switch recognizer.state {
    case .began:
      trackpadScrollActive = true
      cancelPendingLongPress()
      dismissTouchEditMenu()
      syncInteractionState()
      if activePointerTouch?.type != .pencil { cancelActivePointer() }
      lastTrackpadScrollTranslation = .zero
      applyTrackpadScrollDelta(from: recognizer)
      renderer?.markActive()
    case .changed:
      renderer?.noteInput(timestamp: CACurrentMediaTime(), gesture: "pan_zoom")
      applyTrackpadScrollDelta(from: recognizer)
      renderer?.markActive()
    case .ended:
      applyTrackpadScrollDelta(from: recognizer)
      trackpadScrollActive = false
      lastTrackpadScrollTranslation = .zero
      syncInteractionState()
      renderer?.markActive()
    default:
      trackpadScrollActive = false
      lastTrackpadScrollTranslation = .zero
      syncInteractionState()
    }
  }

  private func applyTrackpadScrollDelta(from recognizer: UIPanGestureRecognizer) {
    let translation = recognizer.translation(in: self)
    let dx = Double(translation.x - lastTrackpadScrollTranslation.x)
    let dy = Double(translation.y - lastTrackpadScrollTranslation.y)
    lastTrackpadScrollTranslation = translation
    guard dx != 0 || dy != 0 else { return }

    let mods = recognizer.modifierFlags
    if mods.contains(.command) || mods.contains(.control) || mods.contains(.alternate) {
      let primaryDelta = abs(dy) >= abs(dx) ? dy : dx
      let clamped = max(-Self.maxScrollZoomStepPt, min(Self.maxScrollZoomStepPt, primaryDelta))
      let factor = exp(clamped * Self.scrollWheelZoomGain)
      let rawAnchor = recognizer.location(in: self)
      let anchor =
        rawAnchor.x.isFinite && rawAnchor.y.isFinite
        ? rawAnchor
        : CGPoint(x: bounds.midX, y: bounds.midY)
      bridge.zoom(anchorX: Double(anchor.x), anchorY: Double(anchor.y), factor: factor)
      return
    }

    if mods.contains(.shift) && abs(dx) < 0.001 {
      bridge.pan(dx: dy, dy: 0)
    } else {
      bridge.pan(dx: dx, dy: dy)
    }
  }

  @objc private func handlePinch(_ recognizer: UIPinchGestureRecognizer) {
    guard bridge.activeWidget == nil && !bridge.isCapturingWidgetSnapshot else {
      if bridge.activeWidget != nil {
        bridge.requestWidgetDeactivateWithSnapshot()
      }
      pinchActive = false
      pinchStartedWithTrackpad = false
      lastPinchScale = recognizer.scale
      syncInteractionState()
      return
    }
    let touches = recognizer.numberOfTouches
    switch recognizer.state {
    case .began:
      // Direct touchscreen pinch reports >= 2 touches; physical trackpad 2-finger pinch reports 0.
      guard touches == 0 || touches >= 2 else {
        lastPinchScale = recognizer.scale
        return
      }
      pinchStartedWithTrackpad = (touches == 0)
      pinchActive = true
      cancelPendingLongPress()
      dismissTouchEditMenu()
      syncInteractionState()
      if activePointerTouch?.type != .pencil { cancelActivePointer() }
      lastPinchScale = recognizer.scale
      renderer?.noteInput(timestamp: CACurrentMediaTime(), gesture: "pan_zoom")
      renderer?.markActive()
    case .changed:
      renderer?.noteInput(timestamp: CACurrentMediaTime(), gesture: "pan_zoom")
      guard pinchStartedWithTrackpad || touches >= 2 else {
        lastPinchScale = recognizer.scale
        return
      }
      let rawAnchor = recognizer.location(in: self)
      let mid =
        rawAnchor.x.isFinite && rawAnchor.y.isFinite
        ? rawAnchor
        : CGPoint(x: bounds.midX, y: bounds.midY)
      let factor = Double(recognizer.scale / max(lastPinchScale, 0.001))
      lastPinchScale = recognizer.scale
      bridge.zoom(anchorX: Double(mid.x), anchorY: Double(mid.y), factor: factor)
      renderer?.markActive()
    default:
      pinchActive = false
      pinchStartedWithTrackpad = false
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
    if tree.reading_order.isEmpty {
      guard !cachedA11yElements.isEmpty || !lastA11yStructureKey.isEmpty else { return }
      lastA11yStructureKey = ""
      lastA11yGeometryKey = ""
      cachedA11yElements = []
      UIAccessibility.post(notification: .layoutChanged, argument: nil)
      return
    }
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
      element.accessibilityIdentifier = "semantic-\(node.role)-\(node.id)"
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
  var onDropProviders: (([NSItemProvider], CGPoint) -> Void)? = nil

  func makeUIView(context: Context) -> CanvasMTKView {
    let view = CanvasMTKView(bridge: bridge)
    let renderer = MetalCanvasRenderer(mtkView: view, bridge: bridge)
    view.renderer = renderer
    view.delegate = renderer
    view.onDropProviders = onDropProviders
    bridge.onNeedsRedraw = { [weak renderer] in
      renderer?.markActive()
    }
    return view
  }

  func updateUIView(_ uiView: CanvasMTKView, context: Context) {
    uiView.onDropProviders = onDropProviders
    uiView.updateSemanticAccessibility(tree: semanticTree)
    DispatchQueue.main.async { [weak uiView, weak bridge] in
      guard let uiView, let bridge else { return }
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
  }

  static func dismantleUIView(_ uiView: CanvasMTKView, coordinator: ()) {
    uiView.isPaused = true
    uiView.delegate = nil
    uiView.renderer = nil
    uiView.resignFirstResponder()
  }
}
