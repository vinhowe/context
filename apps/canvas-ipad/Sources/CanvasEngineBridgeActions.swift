import Foundation
import SwiftUI

extension CanvasEngineBridge {
  // MARK: - Unified Action Registry & Hardware Keymap

  /// Desktop/Web-only actions with no native iPad counterpart (no CodeMirror Vim mode or Web file download).
  private static let unsupportedIPadActions: Set<String> = [
    "dev.export_trace",
    "editor.toggle_vim_mode",
  ]

  func searchActions(query: String) -> [CanvasActionDescriptor] {
    guard let ffi else { return [] }
    let decoded = ffi.call("search_actions", ["query": query, "is_apple": true], as: [CanvasActionDescriptor].self) ?? []
    return decoded.filter { !Self.unsupportedIPadActions.contains($0.id) }
  }

  func runAction(
    id: String,
    viewportW: Double,
    viewportH: Double,
    source: CanvasInvocationSource = .toolbar
  ) {
    guard let ffi, !Self.unsupportedIPadActions.contains(id) else { return }
    guard
      let outcome = ffi.call(
        "run_action_with_source",
        ["action_id": id, "source": source.rawValue, "viewport_w": viewportW, "viewport_h": viewportH],
        as: CanvasActionOutcome.self
      )
    else { return }
    if let toast = outcome.toast {
      toastController.show(toast)
    }
    if outcome.effect == "open_palette" {
      isPaletteOpen.toggle()
      return
    }
    if outcome.effect == "toggle_ui" {
      isUiHidden.toggle()
      return
    }
    if outcome.effect == "edit_connector_label" {
      refreshSelectionOverlay()
      setEditingConnector(selectionOverlay.selected_ids.first)
      return
    }
    if outcome.handled {
      if outcome.prefs_changed {
        hydratePrefsFromRust()
        scheduleSavePrefs()
      }
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      scheduleOcrIfNeeded()
      flushSyncOutbox()
      onNeedsRedraw?()
    }
  }

  func handleKeyDown(
    key: String,
    code: String,
    mods: UInt8,
    nowMs: Double,
    viewportW: Double,
    viewportH: Double
  ) -> Bool {
    guard let ffi else { return false }
    guard
      let outcome = ffi.call(
        "handle_key_down",
        ["key": key, "code": code, "mods": mods, "now_ms": nowMs, "viewport_w": viewportW, "viewport_h": viewportH],
        as: CanvasKeyOutcome.self
      )
    else { return false }
    if let toast = outcome.toast {
      toastController.show(toast)
    }
    if outcome.space_pan == true {
      isSpacePanning = true
      onNeedsRedraw?()
      return true
    }
    switch outcome.effect {
    case "open_palette":
      isPaletteOpen.toggle()
      return true
    case "toggle_ui":
      isUiHidden.toggle()
      return true
    case "edit_connector_label":
      refreshSelectionOverlay()
      setEditingConnector(selectionOverlay.selected_ids.first)
      return true
    case "handled", "export_trace":
      if outcome.prefs_changed {
        hydratePrefsFromRust()
        scheduleSavePrefs()
      }
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      scheduleOcrIfNeeded()
      flushSyncOutbox()
      onNeedsRedraw?()
      return true
    default:
      return outcome.toast != nil
    }
  }

  func handleKeyUp(code: String, nowMs: Double) -> Bool {
    guard let outcome = ffi?.call("handle_key_up", ["code": code, "now_ms": nowMs], as: CanvasKeyOutcome.self) else {
      return false
    }
    if outcome.space_pan == false {
      isSpacePanning = false
      onNeedsRedraw?()
      return true
    }
    if outcome.handled {
      onNeedsRedraw?()
      return true
    }
    return false
  }

  func setReadOnly(_ readOnly: Bool) {
    guard let ffi else { return }
    if isReadOnly != readOnly {
      isReadOnly = readOnly
    }
    ffi.callVoid("set_read_only", ["read_only": readOnly])
    if readOnly, activeWidget != nil {
      endWidgetInteraction()
    }
  }

  func hitTestSelectionHandle(atX x: Double, y: Double) -> Bool {
    ffi?.call("hit_test_selection_handle", ["screen_x": x, "screen_y": y], as: String.self) != nil
  }

  // MARK: - Tool & Preference Controls

  func setPrimaryInputCoarse(_ coarse: Bool) {
    guard let ffi else { return }
    ffi.callVoid("set_primary_input_coarse", ["coarse": coarse])
    refreshSelectionOverlay()
  }

  func setToolMode(_ mode: CanvasToolMode) {
    if editSession != nil {
      endEditing()
    }
    toolMode = mode
    ffi?.callVoid("set_tool_mode", ["mode": mode.rawValue])
    reemitPresenceForToolChange()
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let raw = ffi?.call("toggle_eraser", as: UInt8.self), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let raw = ffi?.call("toggle_previous_tool", as: UInt8.self), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  private func mutatePrefs(_ apply: (CanvasHandleFFI) -> Void) {
    if let ffi { apply(ffi) }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_pen_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    mutatePrefs {
      $0.callVoid("set_pen_preset_width", ["index": UInt8(max(0, min(2, index))), "width": max(1.0, min(24.0, width))])
    }
  }

  func selectHighlighterPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_highlighter_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setHighlighterPresetWidth(_ index: Int, width: Float) {
    mutatePrefs {
      $0.callVoid("set_highlighter_preset_width", ["index": UInt8(max(0, min(2, index))), "width": max(8.0, min(64.0, width))])
    }
  }

  func loadRemotePrefs() async {
    guard !isDisposed, let client = syncClient, let json = await client.loadToolPrefsJson() else {
      return
    }
    guard !Task.isCancelled, !isDisposed else { return }
    _ = applyToolPrefsJson(json)
  }

  func scheduleSavePrefs() {
    guard let json = readToolPrefsJson() else { return }
    prefsSaveTask?.cancel()
    prefsSaveTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
      await self?.syncClient?.saveToolPrefsJson(json)
    }
  }

  func selectEraserPreset(_ index: Int) {
    mutatePrefs { $0.callVoid("select_eraser_preset", ["index": UInt8(max(0, min(2, index)))]) }
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    mutatePrefs {
      $0.callVoid(
        "set_eraser_preset_radius",
        ["index": UInt8(max(0, min(2, index))), "radius": max(4.0, min(64.0, radius))]
      )
    }
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    mutatePrefs { $0.callVoid("set_eraser_mode", ["mode": mode.rawValue]) }
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    mutatePrefs { $0.callVoid("select_color", ["index": index]) }
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    mutatePrefs { $0.callVoid("add_color_oklch", ["l": oklch.l, "c": oklch.c, "h": oklch.h]) }
  }

  func pan(dx: Double, dy: Double) {
    cameraNav.markUserMoved()
    ffi?.pan(dx: dx, dy: dy)
    onNeedsRedraw?()
  }

  func zoom(anchorX: Double, anchorY: Double, factor: Double) {
    cameraNav.markUserMoved()
    ffi?.zoom(anchorX: anchorX, anchorY: anchorY, factor: factor)
    onNeedsRedraw?()
  }

  func resetCamera() {
    cameraNav.markUserMoved()
    runAction(
      id: "view.zoom_reset",
      viewportW: lastViewportW > 0 ? lastViewportW : 1280,
      viewportH: lastViewportH > 0 ? lastViewportH : 800
    )
    zoomPercent = 100
    persistCurrentCamera()
  }

  func fitToContent() {
    cameraNav.markUserMoved()
    runAction(
      id: "view.zoom_fit",
      viewportW: lastViewportW > 0 ? lastViewportW : 1280,
      viewportH: lastViewportH > 0 ? lastViewportH : 800
    )
    persistCurrentCamera()
  }

  func fitToSelection() {
    cameraNav.markUserMoved()
    runAction(
      id: "view.zoom_selection",
      viewportW: lastViewportW > 0 ? lastViewportW : 1280,
      viewportH: lastViewportH > 0 ? lastViewportH : 800
    )
    persistCurrentCamera()
  }

  func persistCurrentCamera() {
    cameraNav.persistIfChanged(
      boardId: boardId,
      originX: lastCameraOriginX,
      originY: lastCameraOriginY,
      zoom: lastCameraZoom,
      allowPersist: allowCameraPersistence
    )
  }

  func pointerCancel() {
    ffi?.pointerCancel()
    clearPresence(force: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    ffi?.callVoid("create_card_centered", ["viewport_w": viewportW, "viewport_h": viewportH])
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func undo() {
    ffi?.callVoid("undo")
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setHtmlInCanvasEnabled(_ enabled: Bool) {
    ffi?.callVoid("set_html_in_canvas_enabled", ["enabled": enabled])
    onNeedsRedraw?()
  }

  func redo() {
    ffi?.callVoid("redo")
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

}
