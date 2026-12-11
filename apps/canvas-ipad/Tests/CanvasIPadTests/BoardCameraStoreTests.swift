import Foundation
import XCTest
@testable import CanvasIPad

final class BoardCameraStoreTests: XCTestCase {
  private var suiteName: String!
  private var defaults: UserDefaults!

  override func setUp() {
    super.setUp()
    suiteName = "BoardCameraStoreTests.\(UUID().uuidString)"
    defaults = UserDefaults(suiteName: suiteName)!
    defaults.removePersistentDomain(forName: suiteName)
  }

  override func tearDown() {
    defaults.removePersistentDomain(forName: suiteName)
    defaults = nil
    suiteName = nil
    super.tearDown()
  }

  func testFirstOpenRequestsAutoFitOnceWhenNodesArrive() {
    var nav = BoardCameraNavigationState()
    let saved = nav.configureForBoard(boardId: "brd_research", allowAutoFit: true, defaults: defaults)
    XCTAssertNil(saved)
    XCTAssertTrue(nav.needsInitialAutoFit)
    XCTAssertFalse(nav.consumeAutoFitIfReady(nodeCount: 0))
    XCTAssertTrue(nav.consumeAutoFitIfReady(nodeCount: 26_767))
    XCTAssertFalse(nav.consumeAutoFitIfReady(nodeCount: 26_767))
  }

  func testReopenRestoresSavedCameraWithoutAutoFit() {
    BoardCameraStore.save(
      boardId: "brd_research",
      originX: 12_000,
      originY: 8_500,
      zoom: 0.35,
      nowMs: 1000,
      defaults: defaults
    )
    var nav = BoardCameraNavigationState()
    let saved = nav.configureForBoard(boardId: "brd_research", allowAutoFit: true, defaults: defaults)
    XCTAssertEqual(saved?.originX, 12_000)
    XCTAssertEqual(saved?.originY, 8_500)
    XCTAssertEqual(saved?.zoom, 0.35)
    XCTAssertFalse(nav.needsInitialAutoFit)
    XCTAssertFalse(nav.consumeAutoFitIfReady(nodeCount: 500))
  }

  func testUserGestureCancelsPendingAutoFit() {
    var nav = BoardCameraNavigationState()
    _ = nav.configureForBoard(boardId: "brd_slow", allowAutoFit: true, defaults: defaults)
    nav.markUserMoved()
    XCTAssertFalse(nav.consumeAutoFitIfReady(nodeCount: 100))
  }

  func testLruEvictionCapsStoredBoardsAtSixtyFour() {
    for idx in 0..<70 {
      BoardCameraStore.save(
        boardId: "brd_\(idx)",
        originX: Double(idx * 10),
        originY: Double(idx * 20),
        zoom: 1.0,
        nowMs: Double(idx + 1),
        defaults: defaults
      )
    }
    XCTAssertNil(BoardCameraStore.load(boardId: "brd_0", defaults: defaults))
    XCTAssertEqual(BoardCameraStore.load(boardId: "brd_69", defaults: defaults)?.originX, 690)
  }
}
