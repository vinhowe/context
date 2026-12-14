import XCTest

@testable import CanvasIPad

@MainActor
final class CommentOverlayTests: XCTestCase {
  func testCreateReplyReactResolveAndAnchorFollowRoundTrip() {
    let bridge = CanvasEngineBridge(boardId: "comment-unit-test", autoStartSync: false)
    defer { bridge.dispose() }

    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.commentOverlay.open_count, 0)
    XCTAssertTrue(bridge.commentOverlay.clusters.isEmpty)

    guard let commentId = bridge.createComment(atX: 320, y: 240, body: "Check spacing here") else {
      XCTFail("Expected comment creation to return node ID")
      return
    }
    _ = bridge.prepareFrame(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.commentOverlay.open_count, 1)
    XCTAssertEqual(bridge.commentOverlay.clusters.count, 1)

    bridge.openCommentThread(nodeId: commentId)
    XCTAssertEqual(bridge.activeCommentThread?.messages.count, 1)
    let rootMsgId = bridge.activeCommentThread?.messages.first?.id ?? ""

    XCTAssertNotNil(bridge.replyComment(nodeId: commentId, body: "Looks good now"))
    XCTAssertTrue(bridge.toggleCommentReaction(nodeId: commentId, messageId: rootMsgId, emoji: "👍"))
    XCTAssertEqual(bridge.activeCommentThread?.messages.count, 2)
    XCTAssertEqual(bridge.activeCommentThread?.messages.first?.reactions.first?.emoji, "👍")
    XCTAssertEqual(bridge.activeCommentThread?.messages.first?.reactions.first?.count, 1)

    XCTAssertTrue(bridge.setCommentResolved(nodeId: commentId, resolved: true))
    XCTAssertEqual(bridge.activeCommentThread?.resolved, true)
    XCTAssertEqual(bridge.commentOverlay.open_count, 0)
    XCTAssertEqual(bridge.commentOverlay.resolved_count, 1)
  }

  func testFormattingAndPopoverViewportClamping() {
    XCTAssertEqual(CanvasCommentFormatting.authorInitials("Alice Lin"), "AL")
    XCTAssertEqual(CanvasCommentFormatting.authorInitials("iPad Pro 13-inch (M5)"), "IM")
    XCTAssertEqual(CanvasCommentFormatting.authorInitials("Vin"), "VI")
    XCTAssertEqual(CanvasCommentFormatting.authorInitials("  "), "?")

    let rightOrigin = CanvasCommentFormatting.popoverOrigin(
      anchor: CGPoint(x: 200, y: 220),
      viewport: CGSize(width: 1180, height: 820),
      size: CGSize(width: 320, height: 260)
    )
    XCTAssertGreaterThan(rightOrigin.x, 200)

    let clampedOrigin = CanvasCommentFormatting.popoverOrigin(
      anchor: CGPoint(x: 1140, y: 790),
      viewport: CGSize(width: 1180, height: 820),
      size: CGSize(width: 320, height: 260)
    )
    XCTAssertLessThanOrEqual(clampedOrigin.x + 320, 1180)
    XCTAssertLessThanOrEqual(clampedOrigin.y + 260, 820)
  }
}
