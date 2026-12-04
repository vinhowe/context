import CoreGraphics
import Foundation

/// Media asset residency, viewport inspection, raw JSON dispatch, and coordinate conversion on `CanvasEngineBridge`.
@MainActor
extension CanvasEngineBridge {
  func setDpr(_ dpr: Double) {
    guard !isDisposed, let h = handle, dpr.isFinite, dpr > 0, dpr != lastDpr else { return }
    lastDpr = dpr
    canvas_set_dpr(h, dpr)
  }

  func setMediaAssetStatus(sha256: String, pageIndex: UInt32?, status: String) {
    guard !isDisposed, let h = handle, !sha256.isEmpty else { return }
    sha256.withCString { shaPtr in
      status.withCString { statusPtr in
        canvas_set_media_asset_status(
          h,
          shaPtr,
          pageIndex != nil,
          pageIndex ?? 0,
          statusPtr
        )
      }
    }
  }

  func imageAssets(forEpoch epoch: UInt64) -> [CanvasImageAssetDescriptor] {
    guard !isDisposed, let h = handle else { return [] }
    if cachedImageAssetsEpoch == epoch {
      return cachedImageAssets
    }
    guard let ptr = canvas_image_assets_json(h) else {
      cachedImageAssetsEpoch = epoch
      cachedImageAssets = []
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    let decoded: [CanvasImageAssetDescriptor]
    if let data = json.data(using: .utf8),
      let items = try? JSONDecoder().decode([CanvasImageAssetDescriptor].self, from: data)
    {
      decoded = items
    } else {
      decoded = []
    }
    cachedImageAssetsEpoch = epoch
    cachedImageAssets = decoded
    return decoded
  }

  func inspectViewportJson() -> String? {
    guard !isDisposed, let h = handle, let ptr = canvas_inspect_viewport_json(h) else {
      return nil
    }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  func inspectViewport() -> CanvasViewportInspection? {
    guard let json = inspectViewportJson(),
      let data = json.data(using: .utf8)
    else {
      return nil
    }
    return try? JSONDecoder().decode(CanvasViewportInspection.self, from: data)
  }

  @discardableResult
  func dispatchJson(_ commandJson: String) -> Bool {
    guard !isDisposed, let h = handle else { return false }
    let ok = commandJson.withCString { canvas_dispatch_json(h, $0) }
    if ok {
      refreshSelectionOverlay()
      refreshEditSession()
      refreshSemanticTree()
      flushSyncOutbox()
      onNeedsRedraw?()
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
    guard !isDisposed, !items.isEmpty, let h = handle else { return [] }
    let req = CanvasMediaCreateRequest(
      items: items,
      screen_x: screenPoint.map { Double($0.x) },
      screen_y: screenPoint.map { Double($0.y) },
      gap: gap,
      select_created: selectCreated
    )
    guard let payloadData = try? JSONEncoder().encode(req),
      let payloadJson = String(data: payloadData, encoding: .utf8)
    else {
      return []
    }
    guard let ptr = payloadJson.withCString({ canvas_create_media_json(h, $0) }) else {
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
      let createdIds = try? JSONDecoder().decode([String].self, from: data),
      !createdIds.isEmpty
    else {
      return []
    }
    refreshSelectionOverlay()
    refreshEditSession()
    refreshSemanticTree()
    flushSyncOutbox()
    onNeedsRedraw?()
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
}
