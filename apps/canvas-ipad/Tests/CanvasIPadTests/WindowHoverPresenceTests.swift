import UIKit
import WebKit
import XCTest
@testable import CanvasIPad

@MainActor
final class WindowHoverPresenceTests: XCTestCase {
  func testIsCanvasContentViewAcceptsCanvasEmbedsAndRejectsChrome() {
    let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 200, height: 150))
    let widgetContainer = ActiveWidgetZoomContainerView(webView: webView)
    let nestedInWebView = UIView(frame: .zero)
    webView.addSubview(nestedInWebView)

    let textView = UITextView(frame: CGRect(x: 0, y: 0, width: 120, height: 40))
    let chromePod = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 36))
    let chromeButton = UIButton(type: .system)
    chromePod.addSubview(chromeButton)

    XCTAssertTrue(WindowHoverPresenceAnchorView.isCanvasContentView(widgetContainer))
    XCTAssertTrue(WindowHoverPresenceAnchorView.isCanvasContentView(webView))
    XCTAssertTrue(WindowHoverPresenceAnchorView.isCanvasContentView(nestedInWebView))
    XCTAssertTrue(WindowHoverPresenceAnchorView.isCanvasContentView(textView))
    XCTAssertFalse(WindowHoverPresenceAnchorView.isCanvasContentView(chromePod))
    XCTAssertFalse(WindowHoverPresenceAnchorView.isCanvasContentView(chromeButton))
    XCTAssertFalse(WindowHoverPresenceAnchorView.isCanvasContentView(nil))
  }
}
