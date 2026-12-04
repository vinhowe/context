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
    guard let h = handle else { return [] }
    let rawPtr = query.withCString { canvas_search_actions_json(h, $0, true) }
    guard let ptr = rawPtr else { return [] }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    let decoded = (try? JSONDecoder().decode([CanvasActionDescriptor].self, from: data)) ?? []
    return decoded.filter { !Self.unsupportedIPadActions.contains($0.id) }
  }

  func runAction(
    id: String,
    viewportW: Double,
    viewportH: Double,
    source: CanvasInvocationSource = .toolbar
  ) {
    guard let h = handle, !Self.unsupportedIPadActions.contains(id) else { return }
    let rawPtr = id.withCString {
      canvas_run_action_with_source_json(h, $0, source.rawValue, viewportW, viewportH)
    }
    guard let ptr = rawPtr else { return }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let outcome = try? JSONDecoder().decode(CanvasActionOutcome.self, from: data)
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
    guard let h = handle else { return false }
    let rawPtr: UnsafeMutablePointer<CChar>? = key.withCString { keyPtr in
      code.withCString { codePtr in
        canvas_handle_key_down_json(h, keyPtr, codePtr, mods, nowMs, viewportW, viewportH)
      }
    }
    guard let ptr = rawPtr else { return false }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let outcome = try? JSONDecoder().decode(CanvasKeyOutcome.self, from: data)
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
    guard let h = handle else { return false }
    let result = code.withCString { canvas_handle_key_up(h, $0, nowMs) }
    if result == 5 {
      isSpacePanning = false
      onNeedsRedraw?()
      return true
    }
    if result == 1 {
      onNeedsRedraw?()
      return true
    }
    return false
  }

  func setReadOnly(_ readOnly: Bool) {
    guard !isDisposed, let h = handle else { return }
    if isReadOnly != readOnly {
      isReadOnly = readOnly
    }
    canvas_set_read_only(h, readOnly)
    if readOnly, activeWidget != nil {
      endWidgetInteraction()
    }
  }

  func hitTestSelectionHandle(atX x: Double, y: Double) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    return canvas_hit_test_selection_handle(h, x, y) != 0
  }

  // MARK: - Tool & Preference Controls

  func setPrimaryInputCoarse(_ coarse: Bool) {
    guard let h = handle else { return }
    canvas_set_primary_input_coarse(h, coarse)
    refreshSelectionOverlay()
  }

  func setToolMode(_ mode: CanvasToolMode) {
    if editSession != nil {
      endEditing()
    }
    toolMode = mode
    if let h = handle {
      canvas_set_tool_mode(h, mode.rawValue)
    }
    reemitPresenceForToolChange()
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let h = handle {
      let raw = canvas_toggle_eraser(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
        reemitPresenceForToolChange()
      }
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let h = handle {
      let raw = canvas_toggle_previous_tool(h)
      if let next = CanvasToolMode(rawValue: raw) {
        toolMode = next
        reemitPresenceForToolChange()
      }
    }
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    if let h = handle {
      canvas_select_pen_preset(h, UInt8(max(0, min(2, index))))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    if let h = handle {
      canvas_set_pen_preset_width(h, UInt8(max(0, min(2, index))), max(1.0, min(24.0, width)))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectEraserPreset(_ index: Int) {
    if let h = handle {
      canvas_select_eraser_preset(h, UInt8(max(0, min(2, index))))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    if let h = handle {
      canvas_set_eraser_preset_radius(h, UInt8(max(0, min(2, index))), max(4.0, min(64.0, radius)))
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    if let h = handle {
      canvas_set_eraser_mode(h, mode.rawValue)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    if let h = handle {
      canvas_select_color(h, index)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    if let h = handle {
      _ = canvas_add_color_oklch(h, oklch.l, oklch.c, oklch.h)
    }
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func pan(dx: Double, dy: Double) {
    if let h = handle {
      canvas_pan(h, dx, dy)
    }
    onNeedsRedraw?()
  }

  func zoom(anchorX: Double, anchorY: Double, factor: Double) {
    if let h = handle {
      canvas_zoom(h, anchorX, anchorY, factor)
    }
    onNeedsRedraw?()
  }

  func resetCamera() {
    if let h = handle {
      canvas_reset_camera(h)
    }
    zoomPercent = 100
    onNeedsRedraw?()
  }

  func pointerDown(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let h = handle else { return }
    canvas_pointer_down(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    onNeedsRedraw?()
  }

  func pointerMoveBatch(_ packed: [Double]) {
    guard let h = handle, packed.count >= 4 else { return }
    packed.withUnsafeBufferPointer { buf in
      if let base = buf.baseAddress {
        canvas_pointer_move_batch(h, base, buf.count)
      }
    }
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    onNeedsRedraw?()
  }

  func pointerUp(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let h = handle else { return }
    canvas_pointer_up(h, x, y, tsMs, pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func pointerCancel() {
    if let h = handle {
      canvas_pointer_cancel(h)
    }
    clearPresence(force: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    if let h = handle {
      _ = canvas_create_card_centered(h, viewportW, viewportH)
    }
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func undo() {
    if let h = handle {
      _ = canvas_undo(h)
    }
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setHtmlInCanvasEnabled(_ enabled: Bool) {
    if let h = handle {
      canvas_set_html_in_canvas_enabled(h, enabled)
    }
    onNeedsRedraw?()
  }

  func redo() {
    if let h = handle {
      _ = canvas_redo(h)
    }
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

}
