import Foundation
import SwiftUI

extension CanvasEngineBridge {
  // MARK: - Focus-Swap Native Editing & Portable Card Layout

  func setEditingSection(_ id: String?) {
    editingSectionId = id
    ffi?.setEditingSection(id)
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedSections(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedSections.isEmpty {
      renderedSections = []
    }
    onNeedsRedraw?()
  }

  func setEditingConnector(_ id: String?) {
    editingConnectorId = id
    ffi?.setEditingConnector(id)
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedConnectors(viewportW: lastViewportW, viewportH: lastViewportH)
    } else if id == nil, !renderedConnectors.isEmpty {
      renderedConnectors = []
    }
    onNeedsRedraw?()
  }

  func setEditingWidgetTitle(_ id: String?) {
    editingWidgetTitleId = id
    ffi?.setEditingWidget(id)
    if id != nil, lastViewportW > 0, lastViewportH > 0 {
      refreshRenderedWidgets(viewportW: lastViewportW, viewportH: lastViewportH)
    }
    onNeedsRedraw?()
  }

  func setWidgetTitle(nodeId: String, title: String) {
    setEditingWidgetTitle(nil)
    guard let ffi else { return }
    _ = ffi.setWidgetTitle(nodeId: nodeId, title: title)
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
      let outcome = CanvasClientFFI.decodeJSON(CanvasDoubleClickOutcome.self, from: ffi.resolveDoubleClickAtJson(screenX: x, screenY: y))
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
    ffi?.endEditing()
    if editSession != nil { editSession = nil }
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func applyTextSplice(nodeId: String, start: Int, delLen: Int, insert: String, nextCaret: Int) {
    guard let ffi else { return }
    _ = ffi.applyTextSplice(nodeId: nodeId, utf16Start: start, utf16DeleteLen: delLen, insertText: insert, nextCaret: nextCaret)
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func refreshEditSession() {
    guard let ffi, let json = ffi.activeEditSessionJson(), let data = json.data(using: .utf8) else {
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
    let decoded = CanvasClientFFI.decodeJSON([CanvasVisibleSection].self, from: ffi.visibleSectionsJson(viewportW: viewportW, viewportH: viewportH)) ?? []
    if decoded != renderedSections { renderedSections = decoded }
  }

  func refreshRenderedConnectors(viewportW: Double, viewportH: Double) {
    guard let ffi else {
      renderedConnectors = []
      return
    }
    let decoded = CanvasClientFFI.decodeJSON([CanvasVisibleConnector].self, from: ffi.visibleConnectorsJson(viewportW: viewportW, viewportH: viewportH)) ?? []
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
    if let decoded = CanvasClientFFI.decodeJSON(CanvasSelectionOverlay.self, from: ffi.selectionOverlayJson()) {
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

  func setSelectionFont(_ font: String) {
    guard let ffi else { return }
    ffi.setSelectionFont(font)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionAlign(_ align: String) {
    guard let ffi else { return }
    ffi.setSelectionAlign(align)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSizing(_ sizing: String) {
    guard let ffi else { return }
    ffi.setSelectedTextSizing(sizing)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectedTextSize(_ sizePx: Double) {
    guard let ffi else { return }
    ffi.setSelectedTextSize(sizePx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionFontSize(_ deltaPx: Double) {
    guard let ffi else { return }
    ffi.adjustSelectionFontSize(deltaPx)
    refreshSelectionOverlay()
    refreshEditSession()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionInkColor(_ color: OklchColor) {
    guard let ffi else { return }
    ffi.setSelectionInkColor(l: color.l, c: color.c, h: color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionInkWidth(_ delta: Float) {
    guard let ffi else { return }
    ffi.adjustSelectionInkWidth(delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSectionTitle(nodeId: String, title: String) {
    setEditingSection(nil)
    guard let ffi else { return }
    _ = ffi.setSectionTitle(nodeId: nodeId, title: title)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionSectionFill(_ color: OklchColor) {
    guard let ffi else { return }
    ffi.setSelectionSectionFill(l: color.l, c: color.c, h: color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorColor(_ color: OklchColor) {
    guard let ffi else { return }
    ffi.setSelectionConnectorColor(l: color.l, c: color.c, h: color.h)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func adjustSelectionConnectorWidth(_ delta: Float) {
    guard let ffi else { return }
    ffi.adjustSelectionConnectorWidth(delta)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setSelectionConnectorCaps(startCap: String, endCap: String) {
    guard let ffi else { return }
    ffi.setSelectionConnectorCaps(startCap: startCap, endCap: endCap)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func cycleSelectionConnectorCaps() {
    guard let ffi else { return }
    ffi.cycleSelectionConnectorCaps()
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func setConnectorLabel(nodeId: String, label: String) {
    setEditingConnector(nil)
    guard let ffi else { return }
    _ = ffi.setConnectorLabel(nodeId: nodeId, label: label)
    refreshSelectionOverlay()
    flushSyncOutbox()
    onNeedsRedraw?()
  }

  func prepareContextMenu(atX x: Double, y: Double) -> [CanvasContextAction] {
    guard let ffi else { return [] }
    let json = ffi.prepareContextMenuAtJson(screenX: x, screenY: y, isApple: true)
    refreshSelectionOverlay()
    refreshEditSession()
    onNeedsRedraw?()
    return CanvasClientFFI.decodeJSON([CanvasContextAction].self, from: json) ?? []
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
    guard let decoded = CanvasClientFFI.decodeJSON(CanvasSemanticTree.self, from: ffi.semanticTreeJson()) else {
      return
    }
    if decoded != semanticTree {
      semanticTree = decoded
    }
  }
}
