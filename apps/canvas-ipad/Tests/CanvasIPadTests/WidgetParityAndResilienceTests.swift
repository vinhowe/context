import CoreGraphics
import Foundation
import UIKit
import XCTest
@testable import CanvasIPad

final class WidgetParityAndResilienceTests: XCTestCase {
  private func makeWidget(
    id: String,
    zoom: Double = 1.5,
    hasSnapshot: Bool = false,
    isPaused: Bool = false,
    untrusted: Bool = false
  ) -> CanvasRenderedWidget {
    CanvasRenderedWidget(
      node_id: id,
      bundle_id: "test/widget",
      title: "Widget \(id)",
      html: "<div>Hello</div>",
      state_json: "{}",
      has_snapshot: hasSnapshot,
      snapshot_data_url: nil,
      summary: nil,
      error_message: nil,
      screen_x: 100,
      screen_y: 100,
      screen_width: 480,
      screen_height: 320,
      rotation_rad: 0,
      zoom: zoom,
      is_selected: false,
      is_interacting: false,
      is_paused: isPaused,
      untrusted: untrusted
    )
  }

  func testRenderedWidgetDecodesSecurityAndSnapshotFlags() throws {
    let fullJson = """
    {
      "node_id": "w-1",
      "bundle_id": "ai.demo",
      "title": "Demo",
      "html_hash": 42,
      "state_json": "{}",
      "has_snapshot": true,
      "summary": null,
      "error_message": null,
      "screen_x": 10,
      "screen_y": 20,
      "screen_width": 300,
      "screen_height": 200,
      "rotation_rad": 0,
      "zoom": 1.0,
      "is_selected": false,
      "is_interacting": false,
      "is_paused": true,
      "untrusted": true
    }
    """
    let decoded = try JSONDecoder().decode(CanvasRenderedWidget.self, from: Data(fullJson.utf8))
    XCTAssertTrue(decoded.has_snapshot)
    XCTAssertTrue(decoded.is_paused)
    XCTAssertTrue(decoded.untrusted)

    let resolved = decoded.withHtml("<div>ok</div>")
    XCTAssertTrue(resolved.has_snapshot)
    XCTAssertTrue(resolved.is_paused)
    XCTAssertTrue(resolved.untrusted)

    // Backwards-compatible default when optional flags are absent.
    let legacyJson = """
    {
      "node_id": "w-2",
      "bundle_id": "ai.demo",
      "state_json": "{}",
      "screen_x": 0,
      "screen_y": 0,
      "screen_width": 300,
      "screen_height": 200,
      "rotation_rad": 0,
      "zoom": 1.0,
      "is_selected": false,
      "is_interacting": false
    }
    """
    let legacy = try JSONDecoder().decode(CanvasRenderedWidget.self, from: Data(legacyJson.utf8))
    XCTAssertFalse(legacy.has_snapshot)
    XCTAssertFalse(legacy.is_paused)
    XCTAssertFalse(legacy.untrusted)
  }

  @MainActor
  func testTilePoolBlocksUntrustedPausedAndReadOnlyWidgets() {
    let bridge = CanvasEngineBridge(boardId: "test-untrusted-pool", autoStartSync: false)
    defer { bridge.dispose() }
    let pool = LiveWidgetTilePool(bridge: bridge)
    defer { pool.dispose() }
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    pool.attachHostView(host)
    pool.requireAttachedWindowForCapture = false

    let vp = CGSize(width: 1194, height: 834)
    let untrusted = makeWidget(id: "w-untrusted", untrusted: true)
    let paused = makeWidget(id: "w-paused", isPaused: true)
    let trusted = makeWidget(id: "w-trusted")

    // Untrusted and paused widgets must never auto-boot offscreen WKWebViews.
    pool.sync(widgets: [untrusted, paused], activeWidgetId: nil, viewportSize: vp, dpr: 2.0, cameraMoving: false)
    XCTAssertEqual(pool.debugRetainedStateCount, 0)
    XCTAssertEqual(pool.debugActiveWebViewCount, 0)

    // Read-only mode blocks even trusted resting widgets.
    pool.sync(
      widgets: [trusted],
      activeWidgetId: nil,
      viewportSize: vp,
      dpr: 2.0,
      cameraMoving: false,
      readOnly: true
    )
    XCTAssertEqual(pool.debugRetainedStateCount, 0)
    XCTAssertEqual(pool.debugActiveWebViewCount, 0)

    // Trusted widget promotes cleanly when writable.
    pool.sync(
      widgets: [untrusted, paused, trusted],
      activeWidgetId: nil,
      viewportSize: vp,
      dpr: 2.0,
      cameraMoving: false,
      readOnly: false
    )
    XCTAssertEqual(pool.debugRetainedStateCount, 1)
    XCTAssertEqual(pool.debugActiveWebViewCount, 1)

    // Switching to read-only immediately evicts active captures and retained states.
    pool.sync(
      widgets: [trusted],
      activeWidgetId: nil,
      viewportSize: vp,
      dpr: 2.0,
      cameraMoving: false,
      readOnly: true
    )
    XCTAssertEqual(pool.debugRetainedStateCount, 0)
    XCTAssertEqual(pool.debugActiveWebViewCount, 0)
  }

  @MainActor
  func testBridgeReadOnlyBlocksAndEndsWidgetInteraction() {
    let bridge = CanvasEngineBridge(boardId: "test-readonly-widget", autoStartSync: false)
    defer { bridge.dispose() }
    _ = bridge.runAction(id: "insert.widget", viewportW: 1024, viewportH: 768)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    let wid = bridge.renderedWidgets.first?.node_id ?? ""
    XCTAssertFalse(wid.isEmpty)

    XCTAssertTrue(bridge.beginWidgetInteraction(nodeId: wid))
    XCTAssertNotNil(bridge.activeWidget)

    bridge.setReadOnly(true)
    XCTAssertTrue(bridge.isReadOnly)
    XCTAssertNil(bridge.activeWidget)
    XCTAssertFalse(bridge.beginWidgetInteraction(nodeId: wid))
  }

  @MainActor
  func testPredictedInkUsesCachedFrameScalarsWithoutPrepareFrame() {
    let bridge = CanvasEngineBridge(boardId: "test-predicted-ink-cache", autoStartSync: false)
    defer { bridge.dispose() }
    let frame = bridge.prepareFrame(viewportW: 1024, viewportH: 768, isDark: true)
    XCTAssertEqual(bridge.lastActivePenWidth, frame.active_pen_width, accuracy: 1e-5)
    XCTAssertEqual(bridge.lastActiveColorRgba.x, frame.active_color_r, accuracy: 1e-5)
    XCTAssertEqual(bridge.lastActiveColorRgba.y, frame.active_color_g, accuracy: 1e-5)
    XCTAssertEqual(bridge.lastActiveColorRgba.z, frame.active_color_b, accuracy: 1e-5)
    XCTAssertEqual(bridge.lastActiveColorRgba.w, frame.active_color_a, accuracy: 1e-5)

    var floats: [Float] = []
    CanvasMTKView.appendPredictedInkSegment(
      into: &floats,
      from: CGPoint(x: 20, y: 40),
      to: CGPoint(x: 60, y: 80),
      zoom: 2.0,
      penWidth: 6.0,
      colorRgba: SIMD4<Float>(0.2, 0.4, 0.8, 1.0)
    )
    XCTAssertEqual(floats.count, 12)
    XCTAssertEqual(floats[0], 10.0, accuracy: 1e-5)
    XCTAssertEqual(floats[1], 20.0, accuracy: 1e-5)
    XCTAssertEqual(floats[2], 30.0, accuracy: 1e-5)
    XCTAssertEqual(floats[3], 40.0, accuracy: 1e-5)
    XCTAssertEqual(floats[7], 0.85, accuracy: 1e-5)
    XCTAssertEqual(floats[8], 6.0 * 0.42, accuracy: 1e-5)
  }
}
