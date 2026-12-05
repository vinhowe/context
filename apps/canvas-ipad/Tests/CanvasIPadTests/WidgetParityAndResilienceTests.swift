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

  func testSyncProtocolClassifiesAuthCloseCodesAndBoardMeta() {
    XCTAssertTrue(CanvasSyncProtocol.isTerminalAuthCloseCode(4001))
    XCTAssertTrue(CanvasSyncProtocol.isTerminalAuthCloseCode(4003))
    XCTAssertFalse(CanvasSyncProtocol.isTerminalAuthCloseCode(1006))
    XCTAssertFalse(CanvasSyncProtocol.isTerminalAuthCloseCode(4004))

    XCTAssertTrue(CanvasSyncProtocol.isTerminalAuthHTTPStatus(401))
    XCTAssertTrue(CanvasSyncProtocol.isTerminalAuthHTTPStatus(403))
    XCTAssertFalse(CanvasSyncProtocol.isTerminalAuthHTTPStatus(404))

    XCTAssertEqual(
      CanvasSyncProtocol.extractBoardMetaTitle(#"{"type":"board_meta","title":"  Physics Notes  "}"#),
      "Physics Notes"
    )
    XCTAssertNil(CanvasSyncProtocol.extractBoardMetaTitle(#"{"type":"board_meta","title":"   "}"#))
    XCTAssertNil(CanvasSyncProtocol.extractBoardMetaTitle(#"{"type":"committed","seq":1}"#))
  }

  @MainActor
  func testWidgetStatePayloadEnforces256KiBCap() {
    let ok = PooledWidgetWebView.Coordinator.extractStateJson(from: ["state": ["count": 3]])
    XCTAssertNotNil(ok)

    let bigStr = String(repeating: "a", count: PooledWidgetWebView.Coordinator.maxWidgetStateBytes + 64)
    let oversizedJson = "{\"payload\":\"\(bigStr)\"}"
    XCTAssertNil(PooledWidgetWebView.Coordinator.extractStateJson(from: ["stateJson": oversizedJson]))
    XCTAssertNil(PooledWidgetWebView.Coordinator.extractStateJson(from: ["state": ["payload": bigStr]]))
  }

  func testKeyboardMapCoversFullKeymapPhysicalCodes() {
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardZ), "KeyZ")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardY), "KeyY")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardK), "KeyK")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardM), "KeyM")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboard0), "Digit0")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardHyphen), "Minus")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardEqualSign), "Equal")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardBackslash), "Backslash")
    XCTAssertEqual(CanvasKeyboardMap.physicalCode(forUsage: .keyboardSlash), "Slash")
  }

  func testLiveWidgetSliceMatchesWebSubPixelUvFormula() {
    // Odd crop width at 1.5x scale exercises rounding between cropW and hostPointW / rasterScale.
    let pose = LiveWidgetPose(
      screenX: -450,
      screenY: -300,
      screenWidth: 1600 * 1.5,
      screenHeight: 1200 * 1.5,
      zoom: 1.5,
      rotationRad: 0
    )
    let slice = LiveWidgetSlicePlanner.compute(
      pose: pose,
      viewportSize: CGSize(width: 900, height: 700),
      dpr: 2.0,
      cameraMoving: false
    )
    XCTAssertFalse(slice.isFull)
    let expectedU1 = min(1.0, (Double(slice.cropX) + Double(slice.hostPointW) / slice.rasterScale) / Double(slice.worldW))
    let expectedV1 = min(1.0, (Double(slice.cropY) + Double(slice.hostPointH) / slice.rasterScale) / Double(slice.worldH))
    XCTAssertEqual(slice.uvRect.u1, expectedU1, accuracy: 1e-9)
    XCTAssertEqual(slice.uvRect.v1, expectedV1, accuracy: 1e-9)
  }

  @MainActor
  func testWidgetTitleRenameAndUndoRefreshesEditSession() {
    let bridge = CanvasEngineBridge(boardId: "test-widget-title-undo", autoStartSync: false)
    defer { bridge.dispose() }
    _ = bridge.runAction(id: "insert.widget", viewportW: 1024, viewportH: 768)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    let wid = bridge.renderedWidgets.first?.node_id ?? ""
    XCTAssertFalse(wid.isEmpty)

    bridge.setEditingWidgetTitle(wid)
    XCTAssertEqual(bridge.editingWidgetTitleId, wid)
    XCTAssertTrue(bridge.isInlineTextEditing)

    bridge.setWidgetTitle(nodeId: wid, title: "Graph Explorer")
    XCTAssertNil(bridge.editingWidgetTitleId)
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.renderedWidgets.first?.title, "Graph Explorer")

    // Undo restores prior title and keeps editSession synced cleanly when editing a card.
    bridge.undo()
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertNotEqual(bridge.renderedWidgets.first?.title, "Graph Explorer")

    bridge.createCardCentered(viewportW: 1024, viewportH: 768)
    XCTAssertNotNil(bridge.editSession)
    if let sid = bridge.editSession?.node_id {
      bridge.applyTextSplice(nodeId: sid, start: 0, delLen: 0, insert: "Hello", nextCaret: 5)
      XCTAssertEqual(bridge.editSession?.text, "Hello")
      bridge.undo()
      XCTAssertNotEqual(bridge.editSession?.text, "Hello")
    }
  }

  func testSnapshotUrlSafetyRejectsEmbeddedNulTruncationBypass() {
    let cleanSvg = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>"
    XCTAssertTrue(WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(cleanSvg))
    let nulBypass = "\(cleanSvg)\0<script>alert(1)</script>"
    XCTAssertFalse(WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(nulBypass))
  }

  @MainActor
  func testWidgetScriptMessageHandlesScalarsNullsNaNUnicodeAndNul() {
    typealias Coord = PooledWidgetWebView.Coordinator

    // Ready succeeds even when an irrelevant debug field contains Double.nan.
    XCTAssertEqual(Coord.parseScriptMessage(["type": "ready", "debug": Double.nan]), .ready)

    // Scalar JSON states and NSNull work identically across parseScriptMessage and extractStateJson.
    XCTAssertEqual(Coord.extractStateJson(from: ["state": 42]), "42")
    XCTAssertEqual(Coord.extractStateJson(from: ["state": "ok"]), "\"ok\"")
    XCTAssertEqual(Coord.extractStateJson(from: ["state": true]), "true")
    XCTAssertEqual(Coord.extractStateJson(from: ["state": NSNull()]), "null")
    XCTAssertEqual(
      Coord.parseScriptMessage(["type": "state", "state": 42, "summary": "  done  "]),
      .widgetState(stateJson: "42", summary: "done")
    )

    // Nested NaN in state is rejected with the specific state failure reason.
    XCTAssertEqual(
      Coord.parseScriptMessage(["type": "widgetState", "state": ["x": Double.nan]]),
      .rejected(reason: "Invalid widget state payload")
    )

    // Multibyte UTF-8 exceeding 256 KiB bytes (even when scalar count < 256 KiB) is rejected.
    let multibyteOver = String(repeating: "é", count: 150_000)
    XCTAssertNil(Coord.extractStateJson(from: ["state": multibyteOver]))

    // Unsafe snapshot and embedded-NUL snapshot return the specific snapshot error.
    XCTAssertEqual(
      Coord.parseScriptMessage(["type": "snapshot", "dataUrl": "data:text/html,<script>"]),
      .rejected(reason: "Unsafe widget snapshot payload")
    )
    XCTAssertEqual(
      Coord.parseScriptMessage(["type": "snapshot", "dataUrl": "data:image/svg+xml,<svg></svg>\0<script>"]),
      .rejected(reason: "Unsafe widget snapshot payload")
    )

    // Emoji error strings truncate on Unicode scalar boundaries (240 scalars), never splitting surrogates.
    let emojiErr = "a" + String(repeating: "🔥", count: 250)
    if case .error(let truncated) = Coord.parseScriptMessage(["type": "error", "message": emojiErr]) {
      XCTAssertEqual(truncated.unicodeScalars.count, 240)
      XCTAssertTrue(truncated.hasPrefix("a🔥"))
    } else {
      XCTFail("Expected truncated error message")
    }
  }

  @MainActor
  func testHandleFfiRejectsEmbeddedNulAcrossInstanceMethods() throws {
    let bridge = CanvasEngineBridge(boardId: "test-handle-nul", autoStartSync: false)
    defer { bridge.dispose() }
    let ffi = try XCTUnwrap(bridge.ffi)

    let spec = """
    {"bundle_id":"demo.nul","title":"Original","html":"<p>ok</p>","state_json":"{}","x":10,"y":10,"width":320,"height":240}
    """
    XCTAssertNil(ffi.call("create_widget", ["spec_json": "\(spec)\0extra"], as: String.self))
    let wid = try XCTUnwrap(ffi.call("create_widget", ["spec_json": spec], as: String.self))

    XCTAssertFalse(ffi.call("set_widget_title", ["node_id": wid, "title": "Safe\0Injected"], as: Bool.self) ?? false)
    XCTAssertFalse(
      ffi.call("update_widget_state", ["node_id": wid, "state_json": "{\"n\":1}\0", "summary": nil], as: Bool.self)
        ?? false
    )
    XCTAssertFalse(
      ffi.call("update_widget_state", ["node_id": wid, "state_json": "{\"n\":1}", "summary": "ok\0tail"], as: Bool.self)
        ?? false
    )
    XCTAssertFalse(
      ffi.call(
        "update_widget_runtime",
        ["node_id": wid, "snapshot_data_url": "data:image/svg+xml,<svg></svg>\0<script>", "error_message": nil],
        as: Bool.self
      ) ?? false
    )

    bridge.createCardCentered(viewportW: 1024, viewportH: 768)
    let cardId = try XCTUnwrap(bridge.editSession?.node_id)
    XCTAssertFalse(
      ffi.call(
        "apply_text_splice",
        ["node_id": cardId, "utf16_start": 0, "utf16_delete_len": 0, "insert_text": "Hi\0Hidden", "next_caret": 2],
        as: Bool.self
      ) ?? false
    )
    bridge.refreshEditSession()
    XCTAssertEqual(bridge.editSession?.text ?? "", "")
  }
}
