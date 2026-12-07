import Foundation
import SwiftUI

extension CanvasEngineBridge {
  // MARK: - Focus-Swap Native Editing & Portable Card Layout

  func setEditingSection(_ id: String?) {
    editingSectionId = id
    ffi?.callVoid("set_editing_section", ["node_id": id])
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedSections.isEmpty {
      renderedSections = []
    }
    onNeedsRedraw?()
  }

  func setEditingConnector(_ id: String?) {
    editingConnectorId = id
    ffi?.callVoid("set_editing_connector", ["node_id": id])
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedConnectors(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedConnectors.isEmpty {
      renderedConnectors = []
    }
    onNeedsRedraw?()
  }

  func setEditingWidgetTitle(_ id: String?) {
    editingWidgetTitleId = id
    ffi?.callVoid("set_editing_widget", ["node_id": id])
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedWidgets(viewportW: lastViewportW, viewportH: lastViewportH)
    }
    onNeedsRedraw?()
  }

  func setWidgetTitle(nodeId: String, title: String) {
    setEditingWidgetTitle(nil)
    guard let ffi else { return }
    ffi.callVoid("set_widget_title", ["node_id": nodeId, "title": title])
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    refreshSelectionOverlay()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  @discardableResult
  func beginEditing(atX x: Double, y: Double) -> Bool {
    if activeWidget != nil || isCapturingWidgetSnapshot {
      widgetSandboxResetToken &+= 1
      isCapturingWidgetSnapshot = false
      endWidgetInteraction()
    }
    guard let ffi,
      let outcome = ffi.call(
        "resolve_double_click_at",
        ["screen_x": x, "screen_y": y],
        as: CanvasDoubleClickOutcome.self
      )
    else { return false }
    switch outcome.kind {
    case "edit_section":
      guard let id = outcome.node_id else { return false }
      setEditingSection(id); return true
    case "edit_connector":
      guard let id = outcome.node_id else { return false }
      setEditingConnector(id); return true
    case "edit_widget_title":
      guard let id = outcome.node_id else { return false }
      setEditingWidgetTitle(id); return true
    case "activate_widget":
      return outcome.node_id.map { beginWidgetInteraction(nodeId: $0) } ?? false
    case "edit_card":
      if outcome.session != editSession { editSession = outcome.session }
      refreshSelectionOverlay(); onNeedsRedraw?()
      return editSession != nil
    case "entered_group":
      refreshSelectionOverlay(); onNeedsRedraw?()
      return true
    default: return false
    }
  }

  func endEditing() {
    ffi?.callVoid("end_editing")
    if editSession != nil { editSession = nil }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func applyTextSplice(nodeId: String, start: Int, delLen: Int, insert: String, nextCaret: Int) {
    guard let ffi else { return }
    ffi.callVoid(
      "apply_text_splice",
      ["node_id": nodeId, "utf16_start": start, "utf16_delete_len": delLen, "insert_text": insert, "next_caret": nextCaret]
    )
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func refreshEditSession() {
    guard let ffi, let json = ffi.callRaw("active_edit_session"), let data = json.data(using: .utf8) else {
      if editSession != nil { editSession = nil }
      return
    }
    let decoded = try? JSONDecoder().decode(CanvasEditSession?.self, from: data)
    if decoded != editSession { editSession = decoded }
  }

  func refreshRenderedSections(viewportW: Double, viewportH: Double) {
    guard let ffi else {
      renderedSections = []
      return
    }
    let decoded =
      ffi.call("visible_sections", ["viewport_w": viewportW, "viewport_h": viewportH], as: [CanvasVisibleSection].self)
      ?? []
    if decoded != renderedSections { renderedSections = decoded }
  }

  func refreshRenderedConnectors(viewportW: Double, viewportH: Double) {
    guard let ffi else {
      renderedConnectors = []
      return
    }
    let decoded =
      ffi.call("visible_connectors", ["viewport_w": viewportW, "viewport_h": viewportH], as: [CanvasVisibleConnector].self)
      ?? []
    if decoded != renderedConnectors { renderedConnectors = decoded }
  }

  // MARK: - Slice 3A Selection, Transforms & Loose Text Style Controls

  func refreshSelectionOverlay() {
    liveWidgetTileBridge.debugSelectionRefreshCount &+= 1
    guard let ffi else {
      selectionOverlay = .empty
      if mediaLockState != .none { mediaLockState = .none }
      return
    }
    if let decoded = ffi.call("selection_overlay", as: CanvasSelectionOverlay.self) {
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

  private func mutateSelection(refreshEdit: Bool = false, _ apply: (CanvasHandleFFI) -> Void) {
    guard let ffi else { return }
    apply(ffi)
    refreshSelectionOverlay()
    if refreshEdit { refreshEditSession() }
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionFont(_ font: String) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selection_font", ["font": font]) }
  }

  func setSelectionAlign(_ align: String) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selection_align", ["align": align]) }
  }

  func setSelectionVerticalAlign(_ align: String) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selection_vertical_align", ["vertical_align": align]) }
  }

  func setSelectedTextSizing(_ sizing: String) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selected_text_sizing", ["sizing": sizing]) }
  }

  func setSelectedTextSize(_ sizePx: Double) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selected_text_size", ["size_px": sizePx]) }
  }

  func adjustSelectionFontSize(_ deltaPx: Double) {
    mutateSelection(refreshEdit: true) { $0.callVoid("adjust_selection_font_size", ["delta_px": deltaPx]) }
  }

  func setSelectionInkColor(_ color: OklchColor) {
    mutateSelection { $0.callVoid("set_selection_ink_color", ["l": color.l, "c": color.c, "h": color.h]) }
  }

  func adjustSelectionInkWidth(_ delta: Float) {
    mutateSelection { $0.callVoid("adjust_selection_ink_width", ["delta": delta]) }
  }

  func setSectionTitle(nodeId: String, title: String) {
    setEditingSection(nil)
    mutateSelection { $0.callVoid("set_section_title", ["node_id": nodeId, "title": title]) }
  }

  func setSelectionSectionFill(_ color: OklchColor) {
    mutateSelection { $0.callVoid("set_selection_section_fill", ["l": color.l, "c": color.c, "h": color.h]) }
  }

  func setSelectionSectionHidden(_ isHidden: Bool) {
    mutateSelection { $0.callVoid("set_selection_section_hidden", ["is_hidden": isHidden]) }
  }

  func setSelectionCardFill(_ color: OklchColor) {
    mutateSelection(refreshEdit: true) {
      $0.callVoid("set_selection_card_fill", ["l": color.l, "c": color.c, "h": color.h, "a": color.a])
    }
  }

  func setSelectionCardShape(_ shape: String) {
    mutateSelection(refreshEdit: true) { $0.callVoid("set_selection_card_shape", ["shape": shape]) }
  }

  func setSelectionCardStroke(_ color: OklchColor?, width: Float) {
    mutateSelection(refreshEdit: true) {
      if let color, width > 0 {
        $0.callVoid(
          "set_selection_card_stroke",
          ["l": color.l, "c": color.c, "h": color.h, "a": color.a, "width": width]
        )
      } else {
        $0.callVoid("set_selection_card_stroke", ["l": 0, "c": 0, "h": 0, "a": 0, "width": 0])
      }
    }
  }

  func setSelectionConnectorColor(_ color: OklchColor) {
    mutateSelection { $0.callVoid("set_selection_connector_color", ["l": color.l, "c": color.c, "h": color.h]) }
  }

  func adjustSelectionConnectorWidth(_ delta: Float) {
    mutateSelection { $0.callVoid("adjust_selection_connector_width", ["delta": delta]) }
  }

  func setSelectionConnectorCaps(startCap: String, endCap: String) {
    mutateSelection { $0.callVoid("set_selection_connector_caps", ["start_cap": startCap, "end_cap": endCap]) }
  }

  func setSelectionConnectorRouting(_ routing: String) {
    mutateSelection { $0.callVoid("set_selection_connector_routing", ["routing": routing]) }
  }

  func setSelectionMediaFrame(_ frame: String) {
    mutateSelection { $0.callVoid("set_selection_media_frame", ["frame": frame]) }
  }

  func setMediaCropping(_ active: Bool) {
    mutateSelection { $0.callVoid("set_media_cropping", ["active": active]) }
  }

  func resetSelectionMediaCrop() {
    mutateSelection { $0.callVoid("reset_selection_media_crop", [:]) }
  }

  func setSelectionLinkUnfurlSize(_ size: String) {
    mutateSelection { $0.callVoid("set_selection_link_unfurl_size", ["size": size]) }
  }

  func setConnectorLabel(nodeId: String, label: String) {
    setEditingConnector(nil)
    mutateSelection { $0.callVoid("set_connector_label", ["node_id": nodeId, "label": label]) }
  }

  func prepareContextMenu(atX x: Double, y: Double) -> [CanvasContextAction] {
    guard let ffi else { return [] }
    let actions =
      ffi.call("prepare_context_menu_at", ["screen_x": x, "screen_y": y, "is_apple": true], as: [CanvasContextAction].self)
      ?? []
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
    return actions
  }

  func pointerHoverUnified(x: Double, y: Double, mods: UInt8 = 0, force: Bool = false) {
    ffi?.pointerHoverUnified(screenX: x, screenY: y, mods: mods)
  }

  func pointerHoverEnded() {
    // Cursor presence visibility is owned by `WindowHoverPresenceView` so moving from the
    // Metal canvas onto an active `WKWebView` or card editor keeps peer presence uninterrupted.
  }

  func pointerDownUnified(
    x: Double,
    y: Double,
    tsMs: Double,
    pressure: Float,
    mods: UInt8 = 0,
    forcePan: Bool = false
  ) {
    guard let ffi else { return }
    recordPointerDownForLinkTap(x: x, y: y, mods: mods, forcePan: forcePan)
    ffi.pointerDownUnified(x: x, y: y, tsMs: tsMs, pressure: pressure, mods: mods, forcePan: forcePan)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
  }

  func pointerMoveUnifiedBatch(_ packed: [Double], mods: UInt8 = 0) {
    guard let ffi, packed.count >= 4 else { return }
    ffi.pointerMoveUnifiedBatch(packedXyTsP: packed, mods: mods)
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    onNeedsRedraw?()
  }

  func pointerUpUnified(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let ffi else { return }
    ffi.pointerUpUnified(x: x, y: y, tsMs: tsMs, pressure: pressure)
    openExternalLinkIfCleanTap(x: x, y: y)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    hydrateVisibleLinkFavicons()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  // MARK: - Slice 4 Semantic Tree, Sandboxed Widgets & Background Vision OCR

  func refreshSemanticTree() {
    guard let ffi else {
      lastSemanticHash = nil
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    let hash = ffi.semanticHash()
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
    guard let decoded = ffi.call("semantic_tree", as: CanvasSemanticTree.self) else {
      return
    }
    if decoded != semanticTree {
      semanticTree = decoded
    }
  }
}
