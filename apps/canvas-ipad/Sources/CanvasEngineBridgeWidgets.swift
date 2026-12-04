import Foundation

/// Widget overlay projection, epoch-cached refresh gating, and interaction lifecycle on `CanvasEngineBridge`.
@MainActor
extension CanvasEngineBridge {
  private static let interactingZoomThrottleSec: CFTimeInterval = 0.066

  func applyPerfHudSnapshot(_ snap: PerfHudSnapshot) {
    frameGapsMs = snap.samples
    refreshHz = snap.refreshHz
    budgetMs = snap.budgetMs
    hitchMsPerSec = snap.hitchMsPerSec
    worst1sHitchMsPerSec = snap.worst1sHitchMsPerSec
    p95InputMs = snap.p95InputMs
    lastGpuMs = snap.lastGpuMs
    peakFrameMs = snap.peakFrameMs
    stutterCount = snap.stutterCount
    recentHitches = snap.recentHitches
  }

  func hasCachedWidgetSnapshot(nodeId: String) -> Bool {
    cachedImageAssets.contains { $0.node_id == nodeId && (($0.data_url_hash ?? 0) != 0 || $0.data_url != nil) }
  }

  func imageAssetDataUrl(forTextureId textureId: UInt32) -> String? {
    guard !isDisposed, let h = handle, let ptr = canvas_image_asset_data_url(h, textureId) else {
      return nil
    }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  func widgetHtml(forNodeId nodeId: String) -> String? {
    guard !isDisposed, let h = handle,
      let ptr = nodeId.withCString({ canvas_widget_html(h, $0) })
    else {
      return nil
    }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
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
    let key = WidgetRefreshKey(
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
    let key = WidgetRefreshKey(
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
    if key == liveWidgetTileBridge.lastWidgetRefreshKey { return }
    liveWidgetTileBridge.lastWidgetRefreshKey = key
    refreshRenderedWidgets(viewportW: viewportW, viewportH: viewportH)
  }

  func refreshActiveWidgetSessionOnly() {
    guard !isDisposed, let h = handle else {
      if activeWidget != nil { activeWidget = nil }
      return
    }
    guard let sPtr = canvas_active_widget_session_json(h) else { return }
    defer { canvas_free_string(sPtr) }
    let json = String(cString: sPtr)
    guard let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
    else { return }
    if decoded != activeWidget { activeWidget = decoded }
  }

  func refreshRenderedWidgets(viewportW: Double, viewportH: Double) {
    guard !isDisposed, let h = handle else {
      if !renderedWidgets.isEmpty { renderedWidgets = [] }
      if activeWidget != nil { activeWidget = nil }
      return
    }
    liveWidgetTileBridge.debugWidgetRefreshCount &+= 1
    var visibleHasInteracting = false
    if let ptr = canvas_visible_widgets_json(h, viewportW, viewportH) {
      defer { canvas_free_string(ptr) }
      let json = String(cString: ptr)
      if let data = json.data(using: .utf8) {
        let decoded = (try? JSONDecoder().decode([CanvasRenderedWidget].self, from: data)) ?? []
        visibleHasInteracting = decoded.contains(where: \.is_interacting)
        if decoded != renderedWidgets { renderedWidgets = decoded }
      }
    }
    if activeWidget != nil || visibleHasInteracting {
      refreshActiveWidgetSessionOnly()
    }
  }

  @discardableResult
  func beginWidgetInteraction(atX x: Double, y: Double) -> Bool {
    guard !isDisposed, !isReadOnly, let h = handle else { return false }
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
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    refreshSelectionOverlay()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
    return true
  }

  @discardableResult
  func beginWidgetInteraction(nodeId: String) -> Bool {
    guard !isDisposed, !isReadOnly, let h = handle, let ptr = nodeId.withCString({ canvas_begin_widget_interaction(h, $0) }) else {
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
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    refreshSelectionOverlay()
    refreshSemanticTree()
    flushSyncOutbox()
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
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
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
      liveWidgetTileBridge.invalidateWidgetRefreshCache()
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
      liveWidgetTileBridge.invalidateWidgetRefreshCache()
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
