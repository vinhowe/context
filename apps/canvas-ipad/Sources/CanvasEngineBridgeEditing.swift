import Foundation
import SwiftUI

extension CanvasEngineBridge {
  // MARK: - Focus-Swap Native Editing & Portable Card Layout

  func setEditingSection(_ id: String?) {
    editingSectionId = id
    if !isDisposed, let h = handle {
      withOptionalCString(id) { canvas_set_editing_section(h, $0) }
    }
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedSections.isEmpty {
      renderedSections = []
    }
    onNeedsRedraw?()
  }

  func setEditingConnector(_ id: String?) {
    editingConnectorId = id
    if !isDisposed, let h = handle {
      withOptionalCString(id) { canvas_set_editing_connector(h, $0) }
    }
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedConnectors(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedConnectors.isEmpty {
      renderedConnectors = []
    }
    onNeedsRedraw?()
  }

  @discardableResult
  func beginEditing(atX x: Double, y: Double) -> Bool {
    if activeWidget != nil || isCapturingWidgetSnapshot {
      widgetSandboxResetToken &+= 1
      isCapturingWidgetSnapshot = false
      endWidgetInteraction()
    }
    if lastViewportW > 0 && lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    }
    if let hitSection = renderedSections.first(where: { s in
      x >= s.header_x && x <= s.header_x + s.header_width
        && y >= s.header_y && y <= s.header_y + s.header_height
    }) {
      setEditingSection(hitSection.node_id)
      return true
    }
    if editingSectionId == nil && !renderedSections.isEmpty {
      renderedSections = []
    }
    if let h = handle, let connPtr = canvas_hit_test_connector_at(h, x, y) {
      let cid = String(cString: connPtr)
      canvas_free_string(connPtr)
      setEditingConnector(cid)
      return true
    }
    guard let h = handle, let ptr = canvas_begin_editing_at(h, x, y) else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
      if decoded != editSession { editSession = decoded }
    }
    refreshSelectionOverlay()
    onNeedsRedraw?()
    return editSession != nil
  }

  func endEditing() {
    if let h = handle { canvas_end_editing(h) }
    if editSession != nil { editSession = nil }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func applyTextSplice(nodeId: String, start: Int, delLen: Int, insert: String, nextCaret: Int) {
    guard let h = handle else { return }
    _ = nodeId.withCString { nid in
      insert.withCString { ins in
        canvas_apply_text_splice(h, nid, start, delLen, ins, nextCaret)
      }
    }
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func refreshEditSession() {
    guard let h = handle, let ptr = canvas_active_edit_session_json(h) else {
      if editSession != nil { editSession = nil }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
      if decoded != editSession { editSession = decoded }
    }
  }

  func refreshRenderedCards(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_cards_json(h, viewportW, viewportH) else {
      if !renderedCards.isEmpty { renderedCards = [] }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasRenderedCard].self, from: data)) ?? []
      if decoded != renderedCards { renderedCards = decoded }
    }
  }

  func refreshRenderedSections(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_sections_json(h, viewportW, viewportH) else {
      renderedSections = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasVisibleSection].self, from: data)) ?? []
      if decoded != renderedSections { renderedSections = decoded }
    }
  }

  func refreshRenderedConnectors(viewportW: Double, viewportH: Double) {
    guard let h = handle, let ptr = canvas_visible_connectors_json(h, viewportW, viewportH) else {
      renderedConnectors = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8) {
      let decoded = (try? JSONDecoder().decode([CanvasVisibleConnector].self, from: data)) ?? []
      if decoded != renderedConnectors { renderedConnectors = decoded }
    }
  }

  // MARK: - Slice 3A Selection, Transforms & Loose Text Style Controls

  func refreshSelectionOverlay() {
    guard let h = handle, let ptr = canvas_selection_overlay_json(h) else {
      selectionOverlay = .empty
      if mediaLockState != .none { mediaLockState = .none }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    if let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(CanvasSelectionOverlay.self, from: data)
    {
      if decoded != selectionOverlay { selectionOverlay = decoded }
      let hasMediaToggle = decoded.context_actions.contains { $0.id == "arrange.toggle_lock" }
      let nextLockState: CanvasMediaLockState
      if !hasMediaToggle {
        nextLockState = .none
      } else if let locked = decoded.active_media_lock {
        nextLockState = locked ? .locked : .unlocked
      } else {
        nextLockState = .mixed
      }
      if nextLockState != mediaLockState { mediaLockState = nextLockState }
      let hasAspectToggle = decoded.context_actions.contains { $0.id == "arrange.toggle_aspect_lock" }
      let nextAspectState: CanvasMediaLockState
      if !hasAspectToggle {
        nextAspectState = .none
      } else if let locked = decoded.active_aspect_lock {
        nextAspectState = locked ? .locked : .unlocked
      } else {
        nextAspectState = .mixed
      }
      if nextAspectState != aspectLockState { aspectLockState = nextAspectState }
    }
  }

  func updateHoverScreen(x: Double, y: Double) {
    guard let h = handle else { return }
    canvas_update_hover_screen(h, x, y)
    refreshSelectionOverlay()
  }

  func selectPointerDown(x: Double, y: Double, shift: Bool = false) {
    guard let h = handle else { return }
    canvas_select_pointer_down(h, x, y, shift)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
  }

  func selectPointerMove(x: Double, y: Double, shift: Bool = false) {
    guard let h = handle else { return }
    canvas_select_pointer_move(h, x, y, shift)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func selectPointerUp(x: Double, y: Double) {
    guard let h = handle else { return }
    canvas_select_pointer_up(h, x, y)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionFont(_ font: String) {
    guard let h = handle else { return }
    font.withCString { canvas_set_selection_font(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionAlign(_ align: String) {
    guard let h = handle else { return }
    align.withCString { canvas_set_selection_align(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSizing(_ sizing: String) {
    guard let h = handle else { return }
    sizing.withCString { canvas_set_selected_text_sizing(h, $0) }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSize(_ sizePx: Double) {
    guard let h = handle else { return }
    canvas_set_selected_text_size(h, sizePx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionFontSize(_ deltaPx: Double) {
    guard let h = handle else { return }
    canvas_adjust_selection_font_size(h, deltaPx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionInkColor(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_ink_color(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionInkWidth(_ delta: Float) {
    guard let h = handle else { return }
    canvas_adjust_selection_ink_width(h, delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSectionTitle(nodeId: String, title: String) {
    setEditingSection(nil)
    guard let h = handle else { return }
    nodeId.withCString { nid in
      title.withCString { t in
        _ = canvas_set_section_title(h, nid, t)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionSectionFill(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_section_fill(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorColor(_ color: OklchColor) {
    guard let h = handle else { return }
    canvas_set_selection_connector_color(h, color.l, color.c, color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionConnectorWidth(_ delta: Float) {
    guard let h = handle else { return }
    canvas_adjust_selection_connector_width(h, delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorCaps(startCap: String, endCap: String) {
    guard let h = handle else { return }
    startCap.withCString { sPtr in
      endCap.withCString { ePtr in
        canvas_set_selection_connector_caps(h, sPtr, ePtr)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func cycleSelectionConnectorCaps() {
    guard let h = handle else { return }
    canvas_cycle_selection_connector_caps(h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setConnectorLabel(nodeId: String, label: String) {
    setEditingConnector(nil)
    guard let h = handle else { return }
    nodeId.withCString { nid in
      label.withCString { lbl in
        _ = canvas_set_connector_label(h, nid, lbl)
      }
    }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func prepareContextMenu(atX x: Double, y: Double) -> [CanvasContextAction] {
    guard let h = handle, let ptr = canvas_prepare_context_menu_at_json(h, x, y, true) else {
      return []
    }
    defer { canvas_free_string(ptr) }
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([CanvasContextAction].self, from: data)) ?? []
  }

  func pointerHoverUnified(x: Double, y: Double, mods: UInt8 = 0, force: Bool = false) {
    guard let h = handle else { return }
    canvas_pointer_hover_unified(h, x, y, mods)
    emitPresence(x: x, y: y, visible: true, force: force)
    refreshSelectionOverlay()
  }

  func pointerHoverEnded() {
    clearPresence()
  }

  func pointerDownUnified(
    x: Double,
    y: Double,
    tsMs: Double,
    pressure: Float,
    mods: UInt8 = 0,
    forcePan: Bool = false
  ) {
    guard let h = handle else { return }
    canvas_pointer_down_unified(h, x, y, tsMs, pressure, mods, forcePan)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
  }

  func pointerMoveUnifiedBatch(_ packed: [Double], mods: UInt8 = 0) {
    guard let h = handle, packed.count >= 4 else { return }
    packed.withUnsafeBufferPointer { buf in
      if let base = buf.baseAddress {
        canvas_pointer_move_unified_batch(h, base, buf.count, mods)
      }
    }
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func pointerUpUnified(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let h = handle else { return }
    canvas_pointer_up_unified(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  // MARK: - Slice 4 Semantic Tree, Sandboxed Widgets & Background Vision OCR

  func refreshSemanticTree() {
    guard !isDisposed, let h = handle else {
      lastSemanticHash = nil
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    let hash = canvas_semantic_hash(h)
    if hash == lastSemanticHash {
      return
    }
    lastSemanticHash = hash
    if hash == 0 {
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    guard let ptr = canvas_semantic_tree_json(h) else {
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let decoded = try? JSONDecoder().decode(CanvasSemanticTree.self, from: data)
    else { return }
    if decoded != semanticTree {
      semanticTree = decoded
    }
  }

  func refreshRenderedWidgets(viewportW: Double, viewportH: Double) {
    guard !isDisposed, let h = handle else {
      if !renderedWidgets.isEmpty { renderedWidgets = [] }
      if activeWidget != nil { activeWidget = nil }
      return
    }
    if let ptr = canvas_visible_widgets_json(h, viewportW, viewportH) {
      defer { canvas_free_string(ptr) }
      let json = String(cString: ptr)
      if let data = json.data(using: .utf8) {
        let decoded = (try? JSONDecoder().decode([CanvasRenderedWidget].self, from: data)) ?? []
        if decoded != renderedWidgets { renderedWidgets = decoded }
      }
    }
    if let sPtr = canvas_active_widget_session_json(h) {
      defer { canvas_free_string(sPtr) }
      let json = String(cString: sPtr)
      if let data = json.data(using: .utf8) {
        let decoded = try? JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
        if decoded != activeWidget { activeWidget = decoded }
      }
    }
  }

  @discardableResult
  func beginWidgetInteraction(atX x: Double, y: Double) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    let z = max(0.02, min(32.0, lastCameraZoom))
    let worldX = lastCameraOriginX + x / z
    let worldY = lastCameraOriginY + y / z
    guard let ptr = canvas_begin_widget_interaction_at(h, worldX, worldY) else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let session = try? JSONDecoder().decode(CanvasRenderedWidget.self, from: data)
    else { return false }
    activeWidget = session
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    onNeedsRedraw?()
    return true
  }

  @discardableResult
  func beginWidgetInteraction(nodeId: String) -> Bool {
    guard !isDisposed, let h = handle, let ptr = nodeId.withCString({ canvas_begin_widget_interaction(h, $0) }) else {
      return false
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
          let session = try? JSONDecoder().decode(CanvasRenderedWidget.self, from: data)
    else { return false }
    activeWidget = session
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    onNeedsRedraw?()
    return true
  }

  func endWidgetInteraction() {
    guard !isDisposed else { return }
    if let h = handle {
      canvas_end_widget_interaction(h)
    }
    if activeWidget != nil { activeWidget = nil }
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    refreshSelectionOverlay()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func requestWidgetDeactivateWithSnapshot() {
    guard !isDisposed, !isCapturingWidgetSnapshot else { return }
    guard let active = activeWidget else {
      endWidgetInteraction()
      return
    }
    guard let capture = captureActiveWidgetSnapshot else {
      endWidgetInteraction()
      return
    }
    let capturedToken = widgetSandboxResetToken
    isCapturingWidgetSnapshot = true
    capture { [weak self] dataUrl in
      guard let self, !self.isDisposed, self.widgetSandboxResetToken == capturedToken else { return }
      self.isCapturingWidgetSnapshot = false
      guard self.activeWidget == nil || self.activeWidget?.node_id == active.node_id else { return }
      let stillActive = self.activeWidget?.node_id == active.node_id
      if stillActive, let dataUrl, !dataUrl.isEmpty {
        self.updateWidgetRuntime(nodeId: active.node_id, snapshotDataUrl: dataUrl, errorMessage: nil)
      }
      if self.activeWidget == nil || stillActive {
        self.endWidgetInteraction()
      }
    }
  }

  func updateWidgetState(nodeId: String, stateJson: String, summary: String?) {
    guard !isDisposed, let h = handle else { return }
    let updated = nodeId.withCString { nid in
      stateJson.withCString { sJson in
        withOptionalCString(summary) { sumPtr in
          canvas_update_widget_state(h, nid, sJson, sumPtr)
        }
      }
    }
    if updated {
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func updateWidgetRuntime(nodeId: String, snapshotDataUrl: String?, errorMessage: String?) {
    guard !isDisposed, let h = handle else { return }
    let updated = nodeId.withCString { nid in
      withOptionalCString(snapshotDataUrl) { snapPtr in
        withOptionalCString(errorMessage) { errPtr in
          canvas_update_widget_runtime(h, nid, snapPtr, errPtr)
        }
      }
    }
    if updated {
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func failWidget(nodeId: String, message: String) {
    guard !isDisposed else { return }
    updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: nil, errorMessage: message)
    endWidgetInteraction()
  }

}
