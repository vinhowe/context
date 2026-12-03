import CoreGraphics
import Foundation
import Metal
import UIKit
import XCTest
@testable import CanvasIPad

final class DeepZoomAndStressTests: XCTestCase {
  private func makeWidget(
    id: String = "w-test",
    screenX: Double,
    screenY: Double,
    screenW: Double,
    screenH: Double,
    zoom: Double,
    rotationRad: Double = 0
  ) -> CanvasRenderedWidget {
    CanvasRenderedWidget(
      node_id: id,
      bundle_id: "test/widget",
      title: "Test Widget",
      html: "<div>Hello</div>",
      state_json: "{}",
      snapshot_data_url: nil,
      summary: nil,
      error_message: nil,
      screen_x: screenX,
      screen_y: screenY,
      screen_width: screenW,
      screen_height: screenH,
      rotation_rad: rotationRad,
      zoom: zoom,
      is_selected: false,
      is_interacting: false
    )
  }

  // MARK: - LiveWidgetSlicePlanner & UV Remap

  func testSlicePlannerReturnsFullSliceAt1x() throws {
    let pose = LiveWidgetPose(
      screenX: 120,
      screenY: 140,
      screenWidth: 640,
      screenHeight: 420,
      zoom: 1.0,
      rotationRad: 0
    )
    let slice = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(
        pose: pose,
        viewportSize: CGSize(width: 1194, height: 834),
        dpr: 2.0,
        cameraMoving: false
      )
    )
    XCTAssertTrue(slice.isFull)
    XCTAssertEqual(slice.uvRect, LiveWidgetUvRect.full)
    XCTAssertEqual(slice.worldW, 640)
    XCTAssertEqual(slice.worldH, 420)
    XCTAssertEqual(slice.cropX, 0)
    XCTAssertEqual(slice.cropY, 0)
    XCTAssertEqual(slice.cropW, 640)
    XCTAssertEqual(slice.cropH, 420)
    XCTAssertEqual(slice.rasterScale, 1.0, accuracy: 1e-6)
  }

  func testSlicePlannerClipsDeepZoomWithinMaxBackingEdge() throws {
    // 1280x920 widget at 8x zoom -> 10240x7360 pt on screen; centered on 1366x1024 iPad Pro Retina (dpr=2).
    let zoom = 8.0
    let screenW = 1280.0 * zoom
    let screenH = 920.0 * zoom
    let vp = CGSize(width: 1366, height: 1024)
    let pose = LiveWidgetPose(
      screenX: (Double(vp.width) - screenW) * 0.5,
      screenY: (Double(vp.height) - screenH) * 0.5,
      screenWidth: screenW,
      screenHeight: screenH,
      zoom: zoom,
      rotationRad: 0
    )
    let slice = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(pose: pose, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    )
    XCTAssertFalse(slice.isFull)
    XCTAssertGreaterThan(slice.rasterScale, 1.0)
    XCTAssertLessThanOrEqual(Double(slice.hostPointW) * 2.0, LiveWidgetSlicePlanner.defaultMaxBackingEdgePx + 2.0)
    XCTAssertLessThanOrEqual(Double(slice.hostPointH) * 2.0, LiveWidgetSlicePlanner.defaultMaxBackingEdgePx + 2.0)
    XCTAssertGreaterThan(slice.uvRect.u0, 0.0)
    XCTAssertLessThan(slice.uvRect.u1, 1.0)
    XCTAssertGreaterThan(slice.uvRect.v0, 0.0)
    XCTAssertLessThan(slice.uvRect.v1, 1.0)
  }

  func testSlicePlannerHysteresisReusesOverscanAndRecentersPastOverscan() throws {
    let zoom = 6.0
    let vp = CGSize(width: 1024, height: 768)
    let basePose = LiveWidgetPose(
      screenX: -2000,
      screenY: -1500,
      screenWidth: 1200 * zoom,
      screenHeight: 900 * zoom,
      zoom: zoom,
      rotationRad: 0
    )
    let first = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(pose: basePose, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    )
    XCTAssertFalse(first.isFull)

    // Small pan (20pt = ~3.3 world units) stays inside overscan -> identical slice reused.
    let smallPanPose = LiveWidgetPose(
      screenX: basePose.screenX - 20,
      screenY: basePose.screenY - 15,
      screenWidth: basePose.screenWidth,
      screenHeight: basePose.screenHeight,
      zoom: zoom,
      rotationRad: 0
    )
    let second = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(pose: smallPanPose, viewportSize: vp, dpr: 2.0, cameraMoving: false, previous: first)
    )
    XCTAssertEqual(second, first)

    // Large pan (600pt = 100 world units) leaves overscan -> slice re-centers.
    let largePanPose = LiveWidgetPose(
      screenX: basePose.screenX - 600,
      screenY: basePose.screenY - 450,
      screenWidth: basePose.screenWidth,
      screenHeight: basePose.screenHeight,
      zoom: zoom,
      rotationRad: 0
    )
    let third = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(pose: largePanPose, viewportSize: vp, dpr: 2.0, cameraMoving: false, previous: first)
    )
    XCTAssertGreaterThan(third.cropX, first.cropX)
    XCTAssertGreaterThan(third.cropY, first.cropY)
  }

  func testSlicePlannerHandlesRotatedAndOffscreenWidgets() throws {
    let vp = CGSize(width: 1024, height: 768)
    let offscreen = LiveWidgetPose(
      screenX: 1500,
      screenY: 100,
      screenWidth: 400,
      screenHeight: 300,
      zoom: 1.0,
      rotationRad: 0
    )
    let offscreenSlice = LiveWidgetSlicePlanner.compute(pose: offscreen, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    XCTAssertTrue(offscreenSlice.isFull)
    XCTAssertEqual(offscreenSlice.rasterScale, 1.0, accuracy: 1e-6)

    let rotated = LiveWidgetPose(
      screenX: -1200,
      screenY: -900,
      screenWidth: 4000,
      screenHeight: 3000,
      zoom: 4.0,
      rotationRad: .pi / 4.0
    )
    let slice = try XCTUnwrap(
      LiveWidgetSlicePlanner.compute(pose: rotated, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    )
    XCTAssertGreaterThan(slice.cropW, 0)
    XCTAssertGreaterThan(slice.cropH, 0)
    XCTAssertLessThanOrEqual(Double(slice.hostPointW) * 2.0, LiveWidgetSlicePlanner.defaultMaxBackingEdgePx + 2.0)
  }

  func testUvRectRemapQuadUvsMatchesSubRectEndpoints() {
    let full = LiveWidgetUvRect.full.remapQuadUvs()
    XCTAssertEqual(full.uMin, 0, accuracy: 1e-5)
    XCTAssertEqual(full.vMin, 0, accuracy: 1e-5)
    XCTAssertEqual(full.uMax, 1, accuracy: 1e-5)
    XCTAssertEqual(full.vMax, 1, accuracy: 1e-5)

    let sub = LiveWidgetUvRect(u0: 0.25, v0: 0.2, u1: 0.75, v1: 0.6)
    let remapped = sub.remapQuadUvs()
    let mixU0 = remapped.uMin + (remapped.uMax - remapped.uMin) * Float(sub.u0)
    let mixU1 = remapped.uMin + (remapped.uMax - remapped.uMin) * Float(sub.u1)
    let mixV0 = remapped.vMin + (remapped.vMax - remapped.vMin) * Float(sub.v0)
    let mixV1 = remapped.vMin + (remapped.vMax - remapped.vMin) * Float(sub.v1)
    XCTAssertEqual(mixU0, 0.0, accuracy: 1e-4)
    XCTAssertEqual(mixU1, 1.0, accuracy: 1e-4)
    XCTAssertEqual(mixV0, 0.0, accuracy: 1e-4)
    XCTAssertEqual(mixV1, 1.0, accuracy: 1e-4)
  }

  // MARK: - ActiveWidgetViewportRect

  func testActiveWidgetViewportRectClipsDeepZoomWithoutReflow() {
    let vp = CGSize(width: 1194, height: 834)
    let widget = makeWidget(
      screenX: -2400,
      screenY: -1800,
      screenW: 1280 * 8.0,
      screenH: 920 * 8.0,
      zoom: 8.0
    )
    let layout = ActiveWidgetViewportRect.compute(widget: widget, viewportSize: vp)
    XCTAssertEqual(layout.frame, CGRect(x: 0, y: 0, width: 1194, height: 834))
    XCTAssertEqual(layout.worldW, 1280, accuracy: 1e-6)
    XCTAssertEqual(layout.worldH, 920, accuracy: 1e-6)
    XCTAssertEqual(layout.zoom, 8.0, accuracy: 1e-6)
    XCTAssertEqual(layout.localOffsetX, -2400, accuracy: 1e-6)
    XCTAssertEqual(layout.localOffsetY, -1800, accuracy: 1e-6)

    let partial = makeWidget(
      screenX: 900,
      screenY: 200,
      screenW: 600,
      screenH: 400,
      zoom: 2.0
    )
    let partialLayout = ActiveWidgetViewportRect.compute(widget: partial, viewportSize: vp)
    XCTAssertEqual(partialLayout.frame, CGRect(x: 900, y: 200, width: 294, height: 400))
    XCTAssertEqual(partialLayout.localOffsetX, 0, accuracy: 1e-6)
    XCTAssertEqual(partialLayout.localOffsetY, 0, accuracy: 1e-6)
  }

  // MARK: - MetalImagePass Live Widget Tile Resolution & UV Remapping

  @MainActor
  func testMetalImagePassResolvesLiveWidgetTileAndRemapsUvs() throws {
    guard let device = MTLCreateSystemDefaultDevice(),
      let library = device.makeDefaultLibrary()
    else {
      throw XCTSkip("Metal device or default library unavailable")
    }
    let pass = try XCTUnwrap(
      MetalImagePass(
        device: device,
        library: library,
        pixelFormat: .rgba16Float,
        onNeedsRedraw: {}
      )
    )
    defer { pass.dispose() }

    let td = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm,
      width: 64,
      height: 64,
      mipmapped: false
    )
    td.usage = .shaderRead
    let tileTex = try XCTUnwrap(device.makeTexture(descriptor: td))
    let uvRect = LiveWidgetUvRect(u0: 0.25, v0: 0.2, u1: 0.75, v1: 0.6)
    pass.debugStoreLiveWidgetTile(nodeId: "widget-deep", texture: tileTex, uvRect: uvRect)

    let asset = CanvasImageAssetDescriptor(
      texture_id: 7,
      kind: .widget_html,
      node_id: "widget-deep",
      sha256: nil,
      mime: nil,
      page_index: nil,
      data_url: nil,
      world_width: 640,
      world_height: 420,
      target_px_w: 1280,
      target_px_h: 840
    )
    var quad = [Float](repeating: 0, count: MetalImagePass.floatsPerQuad)
    quad[4] = 0
    quad[5] = 0
    quad[6] = 1
    quad[7] = 1
    quad[10] = Float(bitPattern: 0)
    quad[11] = Float(bitPattern: 7)

    pass.prepareRawQuadsForTesting(quads: quad, assets: [asset])

    let flags = pass.debugPreparedQuadFlags()
    XCTAssertEqual(flags.count, 1)
    XCTAssertEqual(flags[0] & MetalImagePass.stateMask, MetalImagePass.stateTexture)

    let uvs = try XCTUnwrap(pass.debugPreparedQuadUvs(at: 0))
    let expected = uvRect.remapQuadUvs()
    XCTAssertEqual(uvs.0, expected.uMin, accuracy: 1e-4)
    XCTAssertEqual(uvs.1, expected.vMin, accuracy: 1e-4)
    XCTAssertEqual(uvs.2, expected.uMax, accuracy: 1e-4)
    XCTAssertEqual(uvs.3, expected.vMax, accuracy: 1e-4)

    // Evicting the live tile drops the fallback-less widget back to missing state.
    pass.retainLiveWidgetTiles([])
    pass.prepareRawQuadsForTesting(quads: quad, assets: [asset])
    let afterEvictFlags = pass.debugPreparedQuadFlags()
    XCTAssertEqual(afterEvictFlags.first.map { $0 & MetalImagePass.stateMask }, MetalImagePass.stateMissing)
  }

  // MARK: - Dev Stress Scene & Procedural HDR PQ PNG

  func testDevStressSceneBuilderStandardAndMegaCounts() throws {
    let blobs = [
      String(repeating: "a", count: 64),
      String(repeating: "b", count: 64),
      String(repeating: "c", count: 64),
    ]
    let standard = DevStressSceneBuilder.build(preset: .standard, blobHashes: blobs)
    let mega = DevStressSceneBuilder.build(preset: .mega, blobHashes: blobs)

    XCTAssertEqual(standard.nodeCount, 172)
    XCTAssertGreaterThan(mega.nodeCount, standard.nodeCount * 5)
    XCTAssertEqual(standard.texts.count, 72)
    XCTAssertEqual(mega.texts.count, 576)

    let stdObj = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(standard.snapshotJson.utf8)) as? [String: Any]
    )
    XCTAssertEqual(stdObj["type"] as? String, "snapshot")
    let nodes = try XCTUnwrap(stdObj["nodes"] as? [[String: Any]])
    XCTAssertEqual(nodes.count, standard.nodeCount)
    let ids = Set(nodes.compactMap { $0["id"] as? String })
    XCTAssertTrue(ids.contains("vstress-widget-0"))
    XCTAssertTrue(ids.contains("vstress-media-0"))
  }

  func testDevStressPqCurveAndCicpChunkInjection() throws {
    XCTAssertEqual(DevStressBoard.pqByteFromSdrMult(0.0), 0)
    let sdrWhite = DevStressBoard.pqByteFromSdrMult(1.0)
    let edr4x = DevStressBoard.pqByteFromSdrMult(4.0)
    XCTAssertGreaterThan(sdrWhite, 130)
    XCTAssertLessThan(sdrWhite, 165)
    XCTAssertGreaterThan(edr4x, sdrWhite)

    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    let img = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8), format: format).image { ctx in
      UIColor.white.setFill()
      ctx.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
    }
    let rawPng = try XCTUnwrap(img.pngData())
    let patched = DevStressBoard.injectPngCicpChunk(rawPng, primaries: 12, transfer: 16)
    XCTAssertEqual(patched.count, rawPng.count + 16)

    // Verify cICP chunk sits immediately after 8-byte signature + 25-byte IHDR chunk (= offset 33).
    let bytes = [UInt8](patched)
    XCTAssertEqual(bytes[33..<(33 + 12)], [0, 0, 0, 4, 0x63, 0x49, 0x43, 0x50, 12, 16, 0, 1])
  }

  @MainActor
  func testBoardSessionOpensVirtualStressPresetWithoutPersistingBoardId() async throws {
    let key = "canvas_active_board_id"
    let previousSaved = UserDefaults.standard.string(forKey: key)
    UserDefaults.standard.set("home", forKey: key)
    defer {
      if let previousSaved {
        UserDefaults.standard.set(previousSaved, forKey: key)
      } else {
        UserDefaults.standard.removeObject(forKey: key)
      }
    }

    let session = BoardSessionController(autoStartSync: false)
    defer { session.teardownCurrentBoard(commitActiveEdit: false) }

    session.openStressPreset(.standard)
    XCTAssertEqual(session.activeBoardId, DevStressPreset.standard.boardId)
    XCTAssertEqual(session.activeStressPreset, .standard)
    XCTAssertEqual(UserDefaults.standard.string(forKey: key), "home")

    let deadline = Date().addingTimeInterval(10.0)
    while Date() < deadline {
      if let b = session.bridge {
        _ = b.prepareFrame(viewportW: 1194, viewportH: 834)
        if b.nodeCount >= 172 { break }
      }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    XCTAssertEqual(session.bridge?.nodeCount, 172)
  }

  func testWidgetSnapshotUrlSafetyRejectsDangerousPayloads() {
    XCTAssertTrue(WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl("data:image/png;base64,iVBORw0KGgo="))
    XCTAssertTrue(
      WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(
        "data:image/svg+xml;charset=utf-8,<svg xmlns='http://www.w3.org/2000/svg'></svg>"
      )
    )
    XCTAssertFalse(
      WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(
        "data:image/svg+xml;charset=utf-8,<svg><script>alert(1)</script></svg>"
      )
    )
    XCTAssertFalse(
      WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(
        "data:image/svg+xml;charset=utf-8,%3Csvg%20onload%3Dalert(1)%3E"
      )
    )
    XCTAssertFalse(WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl("data:image/svg+xml;base64,PHN2Zz4="))
  }

  @MainActor
  func testPrepareFrameSkipsWidgetJsonDecodeDuringPanAndSteadyFrames() {
    let bridge = CanvasEngineBridge(boardId: "test-widget-120hz-gate", autoStartSync: false)
    defer { bridge.dispose() }
    _ = bridge.runAction(id: "insert.widget", viewportW: 1024, viewportH: 768)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.renderedWidgets.count, 1)
    let wid = bridge.renderedWidgets[0].node_id
    bridge.updateWidgetRuntime(
      nodeId: wid,
      snapshotDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      errorMessage: nil
    )

    bridge.liveWidgetTileBridge.debugWidgetRefreshCount = 0
    bridge.liveWidgetTileBridge.debugSelectionRefreshCount = 0
    let baselineFrame = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugWidgetRefreshCount, 1)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugSelectionRefreshCount, 1)
    XCTAssertNil(
      bridge.renderedWidgets.first?.snapshot_data_url,
      "Overlay widget JSON must omit snapshot_data_url (MetalImagePass reads it via epoch-cached image_assets)"
    )

    // Identical settled frames must not re-decode widget or selection JSON.
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugWidgetRefreshCount, 1)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugSelectionRefreshCount, 1)

    // Active pan/zoom frames must skip widget/selection JSON decode and keep widget image_assets_epoch stable.
    bridge.isInteractingForFrameBudget = true
    for step in 0..<10 {
      bridge.pan(dx: 12, dy: 8)
      bridge.zoom(anchorX: 512, anchorY: 384, factor: step.isMultiple(of: 2) ? 1.08 : 0.96)
      let f = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
      XCTAssertEqual(f.image_assets_epoch, baselineFrame.image_assets_epoch)
    }
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugWidgetRefreshCount, 1)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugSelectionRefreshCount, 1)

    // Settling after gesture refreshes once, then stays cached.
    bridge.isInteractingForFrameBudget = false
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugWidgetRefreshCount, 2)
    XCTAssertEqual(bridge.liveWidgetTileBridge.debugSelectionRefreshCount, 2)
  }

  @MainActor
  func testLiveWidgetTilePoolGatesOnCameraMotionAndCancelsOnPan() {
    let bridge = CanvasEngineBridge(boardId: "test-tile-pool-gate", autoStartSync: false)
    defer { bridge.dispose() }
    let pool = LiveWidgetTilePool(bridge: bridge)
    defer { pool.dispose() }
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    pool.attachHostView(host)

    let widget = makeWidget(id: "w-3d", screenX: 100, screenY: 100, screenW: 640, screenH: 420, zoom: 1.5)
    let vp = CGSize(width: 1194, height: 834)

    // During active pan/zoom, zero offscreen WKWebViews may be spawned.
    pool.sync(widgets: [widget], activeWidgetId: nil, viewportSize: vp, dpr: 2.0, cameraMoving: true)
    XCTAssertEqual(pool.debugActiveWebViewCount, 0)

    // Settled sync begins at most 1 ephemeral capture WKWebView.
    pool.setCameraMoving(false)
    pool.sync(widgets: [widget], activeWidgetId: nil, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    // Still inside 160ms post-gesture settle window -> 0 active WKWebViews.
    XCTAssertEqual(pool.debugActiveWebViewCount, 0)

    // Fresh pool without an attached UIWindow defers capture until window attaches.
    let freshPool = LiveWidgetTilePool(bridge: bridge)
    defer { freshPool.dispose() }
    freshPool.attachHostView(host)
    freshPool.sync(widgets: [widget], activeWidgetId: nil, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    XCTAssertEqual(freshPool.debugActiveWebViewCount, 0)

    // With window requirement satisfied, starts 1 ephemeral capture and tears it down immediately on pan.
    freshPool.requireAttachedWindowForCapture = false
    freshPool.sync(widgets: [widget], activeWidgetId: nil, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    XCTAssertEqual(freshPool.debugActiveWebViewCount, 1)
    freshPool.setCameraMoving(true)
    XCTAssertEqual(freshPool.debugActiveWebViewCount, 0)
  }
}
