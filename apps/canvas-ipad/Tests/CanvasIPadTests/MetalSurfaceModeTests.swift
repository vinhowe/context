import CoreGraphics
import MetalKit
import XCTest

@testable import CanvasIPad

@MainActor
final class MetalSurfaceModeTests: XCTestCase {
  func testDefaultSdrSurfaceAndDynamicHdrHysteresis() {
    let bridge = CanvasEngineBridge(boardId: "test-surface-mode", autoStartSync: false)
    defer { bridge.dispose() }
    let view = CanvasMTKView(bridge: bridge)
    XCTAssertEqual(view.colorPixelFormat, .bgra8Unorm)
    if let metalLayer = view.layer as? CAMetalLayer {
      XCTAssertEqual(metalLayer.colorspace?.name, CGColorSpace.sRGB)
      XCTAssertFalse(metalLayer.wantsExtendedDynamicRangeContent)
      XCTAssertEqual(metalLayer.maximumDrawableCount, 3)
    }

    var tracker = CanvasHdrPromotionTracker()
    XCTAssertEqual(tracker.desiredMode(current: .sdr8, hasVisibleHdr: false, now: 1.0), .sdr8)
    XCTAssertEqual(tracker.desiredMode(current: .sdr8, hasVisibleHdr: true, now: 10.0), .hdr16)
    XCTAssertEqual(tracker.desiredMode(current: .hdr16, hasVisibleHdr: false, now: 10.8), .hdr16)
    XCTAssertEqual(tracker.desiredMode(current: .hdr16, hasVisibleHdr: false, now: 11.6), .sdr8)
  }

  func testVisibleWidgetsMetaOmitsHtmlAndFetchesLazily() throws {
    let bridge = CanvasEngineBridge(boardId: "test-widget-meta", autoStartSync: false)
    defer { bridge.dispose() }
    let spec = """
    {"bundle_id":"demo.three","title":"Black Hole","html":"<canvas id=bh></canvas>","state_json":"{}","x":10,"y":10,"width":320,"height":240}
    """
    let nodeId: String = try XCTUnwrap(
      spec.withCString { ptr in
        guard let h = bridge.handle, let out = canvas_create_widget_json(h, ptr) else { return nil }
        defer { canvas_free_string(out) }
        return String(cString: out)
      }
    )
    bridge.refreshRenderedWidgets(viewportW: 1024, viewportH: 768)
    let w = try XCTUnwrap(bridge.renderedWidgets.first { $0.node_id == nodeId })
    XCTAssertNil(w.html, "visible widgets meta FFI should omit bulky html strings")
    XCTAssertNotNil(w.html_hash)
    XCTAssertTrue(w.hasHtmlContent)
    XCTAssertEqual(bridge.widgetHtml(forNodeId: nodeId), "<canvas id=bh></canvas>")
  }
}
