import CoreGraphics
import Foundation
import SwiftUI
import UIKit

private struct UnfurlApiResponse: Decodable {
  let url: String
  let host: String
  let title: String?
  let description: String?
  let provider: String?
  let favicon_blob: String?
  let favicon_mime: String?
  let thumbnail_blob: String?
  let thumbnail_mime: String?
}

extension CanvasEngineBridge {
  private static let interactingZoomThrottleSec: CFTimeInterval = 0.066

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
    commitMutation(.widgetLifecycle)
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
      commitMutation([.selection, .redraw])
      return editSession != nil
    case "entered_group":
      commitMutation([.selection, .redraw])
      return true
    default: return false
    }
  }

  func endEditing() {
    ffi?.callVoid("end_editing")
    if editSession != nil { editSession = nil }
    commitMutation([.selection, .sync, .redraw])
  }

  func applyTextSplice(nodeId: String, start: Int, delLen: Int, insert: String, nextCaret: Int) {
    guard let ffi else { return }
    ffi.callVoid(
      "apply_text_splice",
      ["node_id": nodeId, "utf16_start": start, "utf16_delete_len": delLen, "insert_text": insert, "next_caret": nextCaret]
    )
    commitMutation([.editSession, .sync, .redraw])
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

  // MARK: - Selection, Transforms & Style Controls

  func refreshSelectionOverlay() {
    liveWidgetTileBridge.debugSelectionRefreshCount &+= 1
    guard let ffi else {
      selectionOverlay = .empty
      if mediaLockState != .none { mediaLockState = .none }
      return
    }
    if let decoded = ffi.call("selection_overlay", as: CanvasSelectionOverlay.self) {
      if decoded != selectionOverlay { selectionOverlay = decoded }
      let nextLockState = CanvasMediaLockState.resolve(
        available: decoded.context_actions.contains { $0.id == "arrange.toggle_lock" },
        locked: decoded.active_media_lock
      )
      if nextLockState != mediaLockState { mediaLockState = nextLockState }
      let nextAspectState = CanvasMediaLockState.resolve(
        available: decoded.context_actions.contains { $0.id == "arrange.toggle_aspect_lock" },
        locked: decoded.active_aspect_lock
      )
      if nextAspectState != aspectLockState { aspectLockState = nextAspectState }
    }
  }

  private func mutateSelection(refreshEdit: Bool = false, _ apply: (CanvasHandleFFI) -> Void) {
    guard let ffi else { return }
    apply(ffi)
    commitMutation(refreshEdit ? [.selection, .editSession, .sync, .redraw] : [.selection, .sync, .redraw])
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
    commitMutation([.selection, .editSession, .redraw])
    return actions
  }

  // MARK: - Unified Pointer Input & Links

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
    let idlePointer = !forcePan && !isSpacePanning
    if toolMode == .comment && idlePointer && !isReadOnly {
      openDraftComment(atX: x, y: y)
      return
    }
    if idlePointer && hasOpenCommentPopover {
      closeCommentPopover()
    }
    recordPointerDownForLinkTap(x: x, y: y, mods: mods, forcePan: forcePan)
    ffi.pointerDownUnified(x: x, y: y, tsMs: tsMs, pressure: pressure, mods: mods, forcePan: forcePan)
    emitPresence(x: x, y: y, visible: true, force: true)
    commitMutation([.selection, .editSession, .redraw])
  }

  func pointerMoveUnifiedBatch(_ packed: [Double], mods: UInt8 = 0) {
    guard let ffi, packed.count >= 4 else { return }
    ffi.pointerMoveUnifiedBatch(packedXyTsP: packed, mods: mods)
    emitPresence(x: packed[packed.count - 4], y: packed[packed.count - 3], visible: true)
    onNeedsRedraw?()
  }

  func pointerUpUnified(x: Double, y: Double, tsMs: Double, pressure: Float) {
    guard let ffi else { return }
    ffi.pointerUpUnified(x: x, y: y, tsMs: tsMs, pressure: pressure)
    openExternalLinkIfCleanTap(x: x, y: y)
    emitPresence(x: x, y: y, visible: true, force: true)
    commitMutation([.full, .favicons])
  }

  func recordPointerDownForLinkTap(x: Double, y: Double, mods: UInt8, forcePan: Bool) {
    pendingLinkTapDown = (toolMode == .select && mods == 0 && !forcePan) ? CGPoint(x: x, y: y) : nil
  }

  func clearPendingLinkTap() {
    pendingLinkTapDown = nil
  }

  func openExternalLinkIfCleanTap(x: Double, y: Double) {
    guard let start = pendingLinkTapDown else { return }
    pendingLinkTapDown = nil
    guard hypot(x - start.x, y - start.y) <= 6.0 else { return }
    _ = openExternalLinkIfHit(x: x, y: y)
  }

  func hitTestLinkAt(x: Double, y: Double) -> String? {
    ffi?.call("hit_test_link_at", ["screen_x": x, "screen_y": y], as: String.self)
  }

  func openExternalLinkIfHit(x: Double, y: Double) -> Bool {
    guard let raw = hitTestLinkAt(x: x, y: y),
      raw.hasPrefix("https://") || raw.hasPrefix("http://"),
      let url = URL(string: raw)
    else {
      return false
    }
    UIApplication.shared.open(url)
    return true
  }

  func hydrateVisibleLinkFavicons() {
    guard let ffi, lastViewportW > 0, lastViewportH > 0 else { return }
    let hosts =
      ffi.call(
        "visible_link_hosts",
        ["viewport_w": lastViewportW, "viewport_h": lastViewportH],
        as: [String].self
      ) ?? []
    guard !hosts.isEmpty else { return }
    Task { [weak self] in
      for host in hosts {
        let entry = await CanvasFaviconLoader.shared.fetchIfNeeded(host: host)
        guard let self, let entry, let ffi = self.ffi else { continue }
        let changed =
          ffi.call(
            "register_favicon",
            ["host": host, "sha256": entry.sha256, "mime": entry.mime],
            as: Bool.self
          ) ?? false
        if changed {
          self.onNeedsRedraw?()
        }
      }
    }
  }

  func createLinkUnfurlAndHydrate(url rawUrl: String, screenPoint: CGPoint? = nil) {
    let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parsed = URL(string: trimmed),
      let scheme = parsed.scheme?.lowercased(),
      scheme == "https" || scheme == "http",
      let host = parsed.host,
      host.contains("."),
      let ffi
    else {
      return
    }
    var args: [String: Any] = ["url": trimmed, "title": host, "provider": host]
    if let pt = screenPoint {
      args["screen_x"] = Double(pt.x)
      args["screen_y"] = Double(pt.y)
    }
    guard let nodeId = ffi.call("create_link_unfurl", args, as: String.self), !nodeId.isEmpty else {
      return
    }
    commitMutation([.selection, .semantic, .sync, .redraw])

    Task { [weak self] in
      let base = CanvasSyncClient.httpBaseString().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      guard let endpoint = URL(string: "\(base)/api/unfurl"),
        let body = try? JSONSerialization.data(withJSONObject: ["url": trimmed])
      else { return }
      var req = URLRequest(url: endpoint)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = body
      guard let (data, resp) = try? await URLSession.shared.data(for: req),
        let http = resp as? HTTPURLResponse,
        (200..<300).contains(http.statusCode),
        let meta = try? JSONDecoder().decode(UnfurlApiResponse.self, from: data),
        let self,
        let ffi = self.ffi
      else { return }
      var patch: [String: Any] = ["node_id": nodeId]
      if let title = meta.title { patch["title"] = title }
      if let desc = meta.description { patch["description"] = desc }
      patch["provider"] = meta.provider ?? meta.host
      if let fb = meta.favicon_blob, let fm = meta.favicon_mime {
        patch["favicon_blob"] = fb
        patch["favicon_mime"] = fm
      }
      if let tb = meta.thumbnail_blob, let tm = meta.thumbnail_mime {
        patch["thumbnail_blob"] = tb
        patch["thumbnail_mime"] = tm
      }
      if ffi.call("update_link_unfurl", patch, as: Bool.self) == true {
        self.commitMutation([.selection, .semantic, .sync, .redraw])
      }
    }
  }

  // MARK: - Media Residency, Inspection & Coordinates

  func setDpr(_ dpr: Double) {
    guard let ffi, dpr.isFinite, dpr > 0, dpr != lastDpr else { return }
    lastDpr = dpr
    ffi.setDpr(dpr)
  }

  func setMediaAssetStatus(sha256: String, pageIndex: UInt32?, status: String) {
    guard let ffi, !sha256.isEmpty else { return }
    ffi.callVoid("set_media_asset_status", ["sha256": sha256, "page_index": pageIndex, "status": status])
  }

  func imageAssets(forEpoch epoch: UInt64) -> [CanvasImageAssetDescriptor] {
    guard let ffi else { return [] }
    if cachedImageAssetsEpoch == epoch {
      return cachedImageAssets
    }
    let decoded = ffi.call("image_assets", as: [CanvasImageAssetDescriptor].self) ?? []
    cachedImageAssetsEpoch = epoch
    cachedImageAssets = decoded
    return decoded
  }

  func inspectViewportJson() -> String? {
    ffi?.callRaw("inspect_viewport")
  }

  func inspectViewport() -> CanvasViewportInspection? {
    CanvasClientFFI.decodeJSON(CanvasViewportInspection.self, from: inspectViewportJson())
  }

  @discardableResult
  func dispatchJson(_ commandJson: String) -> Bool {
    guard let ffi else { return false }
    let ok = ffi.call("dispatch", ["command_json": commandJson], as: Bool.self) ?? false
    if ok {
      commitMutation(.document)
    }
    return ok
  }

  @discardableResult
  func createMedia(
    items: [CanvasMediaCreateItem],
    screenPoint: CGPoint? = nil,
    gap: Double = 24.0,
    selectCreated: Bool = true
  ) -> [String] {
    guard !items.isEmpty, let ffi else { return [] }
    let req = CanvasMediaCreateRequest(
      items: items,
      screen_x: screenPoint.map { Double($0.x) },
      screen_y: screenPoint.map { Double($0.y) },
      gap: gap,
      select_created: selectCreated
    )
    guard let createdIds = ffi.callEncodable("create_media", argKey: "spec_json", req, as: [String].self),
      !createdIds.isEmpty
    else {
      return []
    }
    commitMutation(.document)
    return createdIds
  }

  func screenToWorld(_ point: CGPoint) -> CGPoint {
    let z = max(0.02, min(32.0, lastCameraZoom))
    return CGPoint(
      x: lastCameraOriginX + Double(point.x) / z,
      y: lastCameraOriginY + Double(point.y) / z
    )
  }

  func viewportCenterWorld(viewportW: Double, viewportH: Double) -> CGPoint {
    screenToWorld(CGPoint(x: viewportW * 0.5, y: viewportH * 0.5))
  }

  // MARK: - Semantic Tree & Sandboxed Widgets

  func refreshSemanticTree() {
    guard let ffi else {
      lastSemanticHash = nil
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    let hash = ffi.semanticHash()
    if hash == lastSemanticHash { return }
    lastSemanticHash = hash
    if hash == 0 {
      if !semanticTree.reading_order.isEmpty {
        semanticTree = CanvasSemanticTree(reading_order: [])
      }
      return
    }
    guard let decoded = ffi.call("semantic_tree", as: CanvasSemanticTree.self) else { return }
    if decoded != semanticTree {
      semanticTree = decoded
    }
  }

  func hasCachedWidgetSnapshot(nodeId: String) -> Bool {
    cachedImageAssets.contains { $0.node_id == nodeId && (($0.data_url_hash ?? 0) != 0 || $0.data_url != nil) }
  }

  func imageAssetDataUrl(forTextureId textureId: UInt32) -> String? {
    ffi?.call("image_asset_data_url", ["texture_id": textureId])
  }

  func widgetHtml(forNodeId nodeId: String) -> String? {
    ffi?.call("widget_html", ["node_id": nodeId])
  }

  func updateZoomPercentThrottled(_ zoom: Double, now: CFTimeInterval) {
    let nextZoom = Int((zoom * 100.0).rounded())
    guard nextZoom != zoomPercent else { return }
    if isInteractingForFrameBudget,
      now - liveWidgetTileBridge.lastZoomPublishTime < Self.interactingZoomThrottleSec
    {
      return
    }
    liveWidgetTileBridge.lastZoomPublishTime = now
    zoomPercent = nextZoom
  }

  private func widgetRefreshKey(
    frame: CanvasFrameView,
    overlayFlags: UInt32,
    viewportW: Double,
    viewportH: Double
  ) -> WidgetRefreshKey {
    WidgetRefreshKey(
      originX: frame.origin_x,
      originY: frame.origin_y,
      zoom: frame.zoom,
      viewportW: viewportW,
      viewportH: viewportH,
      imageAssetsEpoch: frame.image_assets_epoch,
      semanticHash: lastSemanticHash ?? 0,
      overlayFlags: overlayFlags,
      nodeCount: Int(frame.node_count),
      hasActiveWidget: activeWidget != nil
    )
  }

  func refreshSelectionOverlayIfNeeded(
    frame: CanvasFrameView,
    overlayFlags: UInt32,
    viewportW: Double,
    viewportH: Double
  ) {
    // Never serialize/decode selection JSON or invalidate SwiftUI chrome during 120Hz gestures;
    // Metal draws selection outlines and handles directly from Rust GPU buffers.
    if isInteractingForFrameBudget { return }
    let hasCachedSelectionChrome = selectionOverlay != .empty || mediaLockState != .none
    guard (overlayFlags & 2) != 0 || hasCachedSelectionChrome else { return }
    let key = widgetRefreshKey(frame: frame, overlayFlags: overlayFlags, viewportW: viewportW, viewportH: viewportH)
    if key == liveWidgetTileBridge.lastSelectionRefreshKey { return }
    liveWidgetTileBridge.lastSelectionRefreshKey = key
    refreshSelectionOverlay()
  }

  func refreshRenderedWidgetsIfNeeded(
    frame: CanvasFrameView,
    overlayFlags: UInt32,
    viewportW: Double,
    viewportH: Double
  ) {
    let hasWidgetOverlay = (overlayFlags & 1) != 0
    if isInteractingForFrameBudget {
      // Never serialize/decode all visible widgets during 120Hz pan/zoom gestures; resting widgets
      // are already drawn on Metal. Only keep an active interactive WKWebView's screen pose synced.
      if activeWidget != nil {
        refreshActiveWidgetSessionOnly()
      }
      return
    }
    guard hasWidgetOverlay || !renderedWidgets.isEmpty || activeWidget != nil else { return }
    let key = widgetRefreshKey(frame: frame, overlayFlags: overlayFlags, viewportW: viewportW, viewportH: viewportH)
    if key == liveWidgetTileBridge.lastWidgetRefreshKey { return }
    liveWidgetTileBridge.lastWidgetRefreshKey = key
    refreshRenderedWidgets(viewportW: viewportW, viewportH: viewportH)
  }

  func refreshActiveWidgetSessionOnly() {
    guard let ffi else {
      if activeWidget != nil { activeWidget = nil }
      return
    }
    guard let json = ffi.callRaw("active_widget_session"), let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
    else { return }
    if decoded != activeWidget { activeWidget = decoded }
  }

  func refreshRenderedWidgets(viewportW: Double, viewportH: Double) {
    guard let ffi else {
      if !renderedWidgets.isEmpty { renderedWidgets = [] }
      if activeWidget != nil { activeWidget = nil }
      return
    }
    liveWidgetTileBridge.debugWidgetRefreshCount &+= 1
    let decoded =
      ffi.call("visible_widgets", ["viewport_w": viewportW, "viewport_h": viewportH], as: [CanvasRenderedWidget].self)
      ?? []
    let visibleHasInteracting = decoded.contains(where: \.is_interacting)
    if decoded != renderedWidgets { renderedWidgets = decoded }
    if activeWidget != nil || visibleHasInteracting {
      refreshActiveWidgetSessionOnly()
    }
  }

  private func activateWidgetSession(_ session: CanvasRenderedWidget) {
    activeWidget = session
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    commitMutation(.widgetLifecycle)
  }

  @discardableResult
  func beginWidgetInteraction(atX x: Double, y: Double) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let world = screenToWorld(CGPoint(x: x, y: y))
    guard
      let session = ffi.call(
        "begin_widget_interaction_at",
        ["world_x": Double(world.x), "world_y": Double(world.y)],
        as: CanvasRenderedWidget.self
      )
    else {
      return false
    }
    activateWidgetSession(session)
    return true
  }

  @discardableResult
  func beginWidgetInteraction(nodeId: String) -> Bool {
    guard !isReadOnly, let ffi,
      let session = ffi.call("begin_widget_interaction", ["node_id": nodeId], as: CanvasRenderedWidget.self)
    else { return false }
    activateWidgetSession(session)
    return true
  }

  func endWidgetInteraction() {
    guard !isDisposed else { return }
    ffi?.callVoid("end_widget_interaction")
    if activeWidget != nil { activeWidget = nil }
    widgetSandboxResetToken &+= 1
    isCapturingWidgetSnapshot = false
    commitMutation(.widgetLifecycle)
  }

  func requestWidgetDeactivateWithSnapshot() {
    guard !isDisposed, !isCapturingWidgetSnapshot else { return }
    guard let active = activeWidget, let capture = captureActiveWidgetSnapshot else {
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
    guard let ffi else { return }
    if ffi.call("update_widget_state", ["node_id": nodeId, "state_json": stateJson, "summary": summary], as: Bool.self)
      == true
    {
      commitMutation(.widgetData)
    }
  }

  func updateWidgetRuntime(nodeId: String, snapshotDataUrl: String?, errorMessage: String?) {
    guard let ffi else { return }
    if ffi.call(
      "update_widget_runtime",
      ["node_id": nodeId, "snapshot_data_url": snapshotDataUrl, "error_message": errorMessage],
      as: Bool.self
    ) == true {
      commitMutation(.widgetData)
    }
  }

  func failWidget(nodeId: String, message: String) {
    guard !isDisposed else { return }
    updateWidgetRuntime(nodeId: nodeId, snapshotDataUrl: nil, errorMessage: message)
    endWidgetInteraction()
  }
}
