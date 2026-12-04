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
    let decoded = CanvasClientFFI.decodeJSON([CanvasActionDescriptor].self, from: ffi.searchActionsJson(query: query, isApple: true)) ?? []
    return decoded.filter { !Self.unsupportedIPadActions.contains($0.id) }
  }

  func runAction(
    id: String,
    viewportW: Double,
    viewportH: Double,
    source: CanvasInvocationSource = .toolbar
  ) {
    guard let ffi, !Self.unsupportedIPadActions.contains(id) else { return }
    let json = ffi.runActionWithSourceJson(actionId: id, source: source.rawValue, viewportW: viewportW, viewportH: viewportH)
    guard let outcome = CanvasClientFFI.decodeJSON(CanvasActionOutcome.self, from: json) else { return }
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
    let json = ffi.handleKeyDownJson(key: key, code: code, mods: mods, nowMs: nowMs, viewportW: viewportW, viewportH: viewportH)
    guard let outcome = CanvasClientFFI.decodeJSON(CanvasKeyOutcome.self, from: json) else { return false }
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
    guard let ffi else { return false }
    let result = ffi.handleKeyUp(code: code, nowMs: nowMs)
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
    guard let ffi else { return }
    if isReadOnly != readOnly {
      isReadOnly = readOnly
    }
    ffi.setReadOnly(readOnly)
    if readOnly, activeWidget != nil {
      endWidgetInteraction()
    }
  }

  func hitTestSelectionHandle(atX x: Double, y: Double) -> Bool {
    guard let ffi else { return false }
    return ffi.hitTestSelectionHandle(screenX: x, screenY: y) != 0
  }

  // MARK: - Tool & Preference Controls

  func setPrimaryInputCoarse(_ coarse: Bool) {
    guard let ffi else { return }
    ffi.setPrimaryInputCoarse(coarse)
    refreshSelectionOverlay()
  }

  func setToolMode(_ mode: CanvasToolMode) {
    if editSession != nil {
      endEditing()
    }
    toolMode = mode
    ffi?.setToolMode(mode.rawValue)
    reemitPresenceForToolChange()
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func toggleEraser() {
    if let raw = ffi?.toggleEraser(), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  func togglePreviousTool() {
    if let raw = ffi?.togglePreviousTool(), let next = CanvasToolMode(rawValue: raw) {
      toolMode = next
      reemitPresenceForToolChange()
    }
    onNeedsRedraw?()
  }

  func selectPenPreset(_ index: Int) {
    ffi?.selectPenPreset(UInt8(max(0, min(2, index))))
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setPenPresetWidth(_ index: Int, width: Float) {
    ffi?.setPenPresetWidth(index: UInt8(max(0, min(2, index))), width: max(1.0, min(24.0, width)))
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectEraserPreset(_ index: Int) {
    ffi?.selectEraserPreset(UInt8(max(0, min(2, index))))
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserPresetRadius(_ index: Int, radius: Float) {
    ffi?.setEraserPresetRadius(index: UInt8(max(0, min(2, index))), radius: max(4.0, min(64.0, radius)))
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func setEraserMode(_ mode: CanvasEraserMode) {
    ffi?.setEraserMode(mode.rawValue)
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func selectColor(_ index: Int) {
    guard index >= 0, index < colors.count else { return }
    ffi?.selectColor(index)
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func addColor(_ color: Color) {
    let oklch = OklchColor.fromUIColor(UIColor(color))
    _ = ffi?.addColorOklch(l: oklch.l, c: oklch.c, h: oklch.h)
    hydratePrefsFromRust()
    scheduleSavePrefs()
    onNeedsRedraw?()
  }

  func pan(dx: Double, dy: Double) {
    ffi?.pan(dx: dx, dy: dy)
    onNeedsRedraw?()
  }

  func zoom(anchorX: Double, anchorY: Double, factor: Double) {
    ffi?.zoom(anchorX: anchorX, anchorY: anchorY, factor: factor)
    onNeedsRedraw?()
  }

  func resetCamera() {
    ffi?.resetCamera()
    zoomPercent = 100
    onNeedsRedraw?()
  }

  func pointerDown(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let ffi else { return }
    ffi.pointerDown(x: x, y: y, tsMs: tsMs, pressure: pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    onNeedsRedraw?()
  }

  func pointerMoveBatch(_ packed: [Double]) {
    guard let ffi, packed.count >= 4 else { return }
    ffi.pointerMoveBatch(packed)
    let lastX = packed[packed.count - 4]
    let lastY = packed[packed.count - 3]
    emitPresence(x: lastX, y: lastY, visible: true)
    onNeedsRedraw?()
  }

  func pointerUp(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let ffi else { return }
    ffi.pointerUp(x: x, y: y, tsMs: tsMs, pressure: pressure)
    emitPresence(x: x, y: y, visible: true, force: true)
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func pointerCancel() {
    ffi?.pointerCancel()
    clearPresence(force: true)
    refreshSelectionOverlay()
    onNeedsRedraw?()
  }

  func createCardCentered(viewportW: Double, viewportH: Double) {
    _ = ffi?.createCardCentered(viewportW: viewportW, viewportH: viewportH)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func undo() {
    _ = ffi?.undo()
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setHtmlInCanvasEnabled(_ enabled: Bool) {
    ffi?.setHtmlInCanvasEnabled(enabled)
    onNeedsRedraw?()
  }

  func redo() {
    _ = ffi?.redo()
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    scheduleOcrIfNeeded()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

}
