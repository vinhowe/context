import CoreGraphics
import XCTest
@testable import CanvasIPad

@MainActor
final class CanvasHoverTooltipTests: XCTestCase {
  func testLeaveGraceKeepsTooltipAliveAcrossSiblingGapThenGlidesSmoothly() async throws {
    let coordinator = CanvasTooltipCoordinator(hoverDelayMs: 20, leaveGraceMs: 60)
    let selectItem = CanvasTooltipItem(id: "toolbar.tool_select", label: "Select", shortcut: "V", placement: .top)
    let lassoItem = CanvasTooltipItem(id: "toolbar.tool_lasso", label: "Lasso", shortcut: "L", placement: .top)
    let selectRect = CGRect(x: 300, y: 920, width: 48, height: 48)
    let lassoRect = CGRect(x: 351, y: 920, width: 48, height: 48)

    coordinator.updateAnchor(id: selectItem.id, rect: selectRect)
    coordinator.updateAnchor(id: lassoItem.id, rect: lassoRect)

    // Cold hover shows Select after hoverDelayMs.
    coordinator.hoverChanged(item: selectItem, hovering: true)
    XCTAssertNil(coordinator.activeItem)
    try await Task.sleep(for: .milliseconds(40))
    XCTAssertEqual(coordinator.activeItem, selectItem)
    XCTAssertEqual(coordinator.activeAnchorRect, selectRect)

    // Pointer leaves Select into the 3pt gap toward Lasso: pill stays alive during leaveGraceMs.
    coordinator.hoverChanged(item: selectItem, hovering: false)
    try await Task.sleep(for: .milliseconds(25))
    XCTAssertEqual(coordinator.activeItem, selectItem, "Tooltip must survive brief gap leave grace")

    // Pointer enters Lasso before grace expires: cancels teardown and glides immediately to Lasso.
    coordinator.hoverChanged(item: lassoItem, hovering: true)
    XCTAssertEqual(coordinator.activeItem, lassoItem)
    XCTAssertEqual(coordinator.activeAnchorRect, lassoRect)

    // Confirm original leave task was cancelled and doesn't clear Lasso later.
    try await Task.sleep(for: .milliseconds(80))
    XCTAssertEqual(coordinator.activeItem, lassoItem)

    // Leaving into empty canvas clears after leaveGraceMs expires.
    coordinator.hoverChanged(item: lassoItem, hovering: false)
    try await Task.sleep(for: .milliseconds(90))
    XCTAssertNil(coordinator.activeItem)
    XCTAssertNil(coordinator.activeAnchorRect)
  }

  func testDismissCancelsPendingLeaveAndClearsImmediately() async throws {
    let coordinator = CanvasTooltipCoordinator(hoverDelayMs: 15, leaveGraceMs: 80)
    let item = CanvasTooltipItem(id: "toolbar.tool_hand", label: "Hand", shortcut: "H", placement: .top)
    coordinator.updateAnchor(id: item.id, rect: CGRect(x: 400, y: 920, width: 48, height: 48))

    coordinator.hoverChanged(item: item, hovering: true)
    try await Task.sleep(for: .milliseconds(35))
    XCTAssertEqual(coordinator.activeItem, item)

    coordinator.hoverChanged(item: item, hovering: false)
    coordinator.dismiss()
    XCTAssertNil(coordinator.activeItem)
    XCTAssertNil(coordinator.activeAnchorRect)
  }

  func testBottomDockTooltipCenterStaysDirectlyAboveAnchor() {
    let viewport = CGSize(width: 1032, height: 1376)
    let anchor = CGRect(x: 480, y: 1306, width: 48, height: 48)
    let pill = CGSize(width: 72, height: 28)
    let center = CanvasTooltipGeometry.center(for: .top, anchorRect: anchor, pillSize: pill, in: viewport)
    XCTAssertEqual(center.x, 504, accuracy: 0.01)
    XCTAssertEqual(center.y, 1306 - CanvasTooltipGeometry.anchorGap - 14, accuracy: 0.01)
  }
}
