import CoreGraphics
import Foundation

/// Media asset residency, viewport inspection, raw JSON dispatch, and coordinate conversion on `CanvasEngineBridge`.
@MainActor
extension CanvasEngineBridge {
  func setDpr(_ dpr: Double) {
    guard let ffi, dpr.isFinite, dpr > 0, dpr != lastDpr else { return }
    lastDpr = dpr
    ffi.setDpr(dpr)
  }

  func setMediaAssetStatus(sha256: String, pageIndex: UInt32?, status: String) {
    guard let ffi, !sha256.isEmpty else { return }
    ffi.setMediaAssetStatus(sha256: sha256, hasPageIndex: pageIndex != nil, pageIndex: pageIndex ?? 0, status: status)
  }

  func imageAssets(forEpoch epoch: UInt64) -> [CanvasImageAssetDescriptor] {
    guard let ffi else { return [] }
    if cachedImageAssetsEpoch == epoch {
      return cachedImageAssets
    }
    let decoded = CanvasClientFFI.decodeJSON([CanvasImageAssetDescriptor].self, from: ffi.imageAssetsJson()) ?? []
    cachedImageAssetsEpoch = epoch
    cachedImageAssets = decoded
    return decoded
  }

  func inspectViewportJson() -> String? {
    ffi?.inspectViewportJson()
  }

  func inspectViewport() -> CanvasViewportInspection? {
    CanvasClientFFI.decodeJSON(CanvasViewportInspection.self, from: inspectViewportJson())
  }

  @discardableResult
  func dispatchJson(_ commandJson: String) -> Bool {
    guard let ffi else { return false }
    let ok = ffi.dispatchJson(commandJson: commandJson)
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
    guard !items.isEmpty, let ffi else { return [] }
    let req = CanvasMediaCreateRequest(
      items: items,
      screen_x: screenPoint.map { Double($0.x) },
      screen_y: screenPoint.map { Double($0.y) },
      gap: gap,
      select_created: selectCreated
    )
    guard let payloadData = try? JSONEncoder().encode(req),
      let payloadJson = String(data: payloadData, encoding: .utf8),
      let createdIds = CanvasClientFFI.decodeJSON([String].self, from: ffi.createMediaJson(specJson: payloadJson)),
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
