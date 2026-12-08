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
      XCTAssertEqual(metalLayer.colorspace?.name, CGColorSpace.displayP3)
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
    let nodeId: String = try XCTUnwrap(bridge.ffi?.call("create_widget", ["spec_json": spec]))
    bridge.refreshRenderedWidgets(viewportW: 1024, viewportH: 768)
    let w = try XCTUnwrap(bridge.renderedWidgets.first { $0.node_id == nodeId })
    XCTAssertNil(w.html, "visible widgets meta FFI should omit bulky html strings")
    XCTAssertNotNil(w.html_hash)
    XCTAssertTrue(w.hasHtmlContent)
    XCTAssertEqual(bridge.widgetHtml(forNodeId: nodeId), "<canvas id=bh></canvas>")
  }

  func testOklchThemeAdaptationInvolutionAndP3Extraction() {
    let black = OklchColor(l: 0.0, c: 0.0, h: 0.0)
    let white = OklchColor(l: 1.0, c: 0.0, h: 0.0)
    XCTAssertEqual(black.adapted(isDark: false).l, 0.0, accuracy: 1e-5)
    XCTAssertEqual(black.adapted(isDark: true).l, 1.0, accuracy: 1e-4)
    XCTAssertEqual(white.adapted(isDark: true).l, 0.0, accuracy: 1e-4)

    let cobalt = OklchColor(l: 0.62, c: 0.19, h: 255.0)
    XCTAssertEqual(cobalt.adapted(isDark: true).l, 0.62, accuracy: 1e-4)

    for i in 0...10 {
      let orig = OklchColor(l: Float(i) / 10.0, c: 0.14, h: 210.0, a: 0.8)
      let roundtrip = orig.adapted(isDark: true).adapted(isDark: true)
      XCTAssertEqual(roundtrip.l, orig.l, accuracy: 1e-4)
      XCTAssertEqual(roundtrip.c, orig.c, accuracy: 1e-5)
      XCTAssertEqual(roundtrip.h, orig.h, accuracy: 1e-4)
      XCTAssertEqual(roundtrip.a, orig.a, accuracy: 1e-5)
    }

    // Pure Display P3 red retains wide-gamut chroma beyond sRGB red (~0.258) without HDR overshoot.
    let p3Red = UIColor(displayP3Red: 1.0, green: 0.0, blue: 0.0, alpha: 1.0)
    let p3RedOklch = OklchColor.fromUIColor(p3Red)
    let srgbRed = UIColor(red: 1.0, green: 0.0, blue: 0.0, alpha: 1.0)
    let srgbRedOklch = OklchColor.fromUIColor(srgbRed)
    XCTAssertGreaterThan(p3RedOklch.c, srgbRedOklch.c + 0.02)
  }
}
