import XCTest
@testable import CanvasIPad

final class CanvasTouchArbiterTests: XCTestCase {
  private func snap(_ id: Int, _ kind: CanvasTouchKind, _ phase: CanvasTouchPhase = .active) -> CanvasTouchSnapshot<Int> {
    CanvasTouchSnapshot(id: id, kind: kind, phase: phase)
  }

  func testPencilStartsEvenWhenPalmIsAlreadyRestingOnGlass() {
    var arbiter = CanvasTouchArbiter<Int>()
    // First stroke teaches the arbiter an Apple Pencil is paired.
    let s1 = arbiter.onTouchesBegan(began: [snap(1, .pencil)], allTouches: [snap(1, .pencil)], activePhase: nil, toolMode: .ink)
    XCTAssertEqual(s1, .begin(id: 1, kind: .pencil, forcePan: false, cancelExisting: false))
    XCTAssertEqual(arbiter.onTouchesEnded(endedIds: [1], cancelSubSlopMenuDrag: false), .commit)

    // Palm rests on glass before next stroke (routed as forcePan).
    let palm = arbiter.onTouchesBegan(began: [snap(2, .direct)], allTouches: [snap(2, .direct)], activePhase: nil, toolMode: .ink)
    XCTAssertEqual(palm, .begin(id: 2, kind: .direct, forcePan: true, cancelExisting: false))

    // Pencil lands while palm is still resting (allTouches.count == 2): Pencil preempts palm instead of being dropped.
    let s2 = arbiter.onTouchesBegan(
      began: [snap(3, .pencil)],
      allTouches: [snap(2, .direct), snap(3, .pencil)],
      activePhase: .active,
      toolMode: .ink
    )
    XCTAssertEqual(s2, .begin(id: 3, kind: .pencil, forcePan: false, cancelExisting: true))
    XCTAssertTrue(arbiter.isActivePencil)
  }

  func testRapidConsecutivePencilStrokesSucceedWithRestingPalm() {
    var arbiter = CanvasTouchArbiter<Int>()
    // Palm resting passively (no active pointer because a 2-finger gesture ended or palm stayed down).
    _ = arbiter.onTouchesBegan(began: [snap(1, .pencil)], allTouches: [snap(1, .pencil), snap(10, .direct)], activePhase: nil, toolMode: .ink)
    XCTAssertEqual(arbiter.onTouchesEnded(endedIds: [1], cancelSubSlopMenuDrag: false), .commit)

    // Next Pencil stroke lands while palm (id=10) is still on the glass.
    let s2 = arbiter.onTouchesBegan(
      began: [snap(2, .pencil)],
      allTouches: [snap(10, .direct), snap(2, .pencil)],
      activePhase: nil,
      toolMode: .ink
    )
    XCTAssertEqual(s2, .begin(id: 2, kind: .pencil, forcePan: false, cancelExisting: false))
  }

  func testPalmLandingMidPencilStrokeNeverCancelsPencilEvenIfEventOmitsPencil() {
    var arbiter = CanvasTouchArbiter<Int>()
    _ = arbiter.onTouchesBegan(began: [snap(1, .pencil)], allTouches: [snap(1, .pencil)], activePhase: nil, toolMode: .ink)

    // Palm touches down and UIEvent.allTouches happens to omit the Pencil touch.
    let palmMid = arbiter.onTouchesBegan(
      began: [snap(2, .direct)],
      allTouches: [snap(2, .direct)],
      activePhase: .active,
      toolMode: .ink
    )
    XCTAssertEqual(palmMid, .ignore)
    XCTAssertEqual(arbiter.activeId, 1)
    XCTAssertTrue(arbiter.isActivePencil)
  }

  func testTouchesCancelledCommitsActivePencilInkStrokeButCancelsFingerDrag() {
    var arbiter = CanvasTouchArbiter<Int>()
    _ = arbiter.onTouchesBegan(began: [snap(1, .pencil)], allTouches: [snap(1, .pencil)], activePhase: nil, toolMode: .ink)
    XCTAssertEqual(arbiter.onTouchesCancelled(cancelledIds: [1]), .commit)
    XCTAssertNil(arbiter.activeId)

    // Highlighter mode also commits Pencil on touchesCancelled.
    _ = arbiter.onTouchesBegan(began: [snap(2, .pencil)], allTouches: [snap(2, .pencil)], activePhase: nil, toolMode: .highlighter)
    XCTAssertEqual(arbiter.onTouchesCancelled(cancelledIds: [2]), .commit)

    // Hand tool auto-switches to ink on Pencil and also commits on touchesCancelled.
    _ = arbiter.onTouchesBegan(began: [snap(3, .pencil)], allTouches: [snap(3, .pencil)], activePhase: nil, toolMode: .hand)
    XCTAssertEqual(arbiter.onTouchesCancelled(cancelledIds: [3]), .commit)

    // Pencil in select mode still cancels on touchesCancelled.
    _ = arbiter.onTouchesBegan(began: [snap(4, .pencil)], allTouches: [snap(4, .pencil)], activePhase: nil, toolMode: .select)
    XCTAssertEqual(arbiter.onTouchesCancelled(cancelledIds: [4]), .cancel)

    // Finger touch in ink mode cancels on touchesCancelled.
    var fingerArbiter = CanvasTouchArbiter<Int>()
    _ = fingerArbiter.onTouchesBegan(began: [snap(5, .direct)], allTouches: [snap(5, .direct)], activePhase: nil, toolMode: .ink)
    XCTAssertEqual(fingerArbiter.onTouchesCancelled(cancelledIds: [5]), .cancel)
  }

  func testTwoFingerDirectTouchStillDefersToPanPinchWhenNoPencilActive() {
    var arbiter = CanvasTouchArbiter<Int>()
    let f1 = arbiter.onTouchesBegan(began: [snap(1, .direct)], allTouches: [snap(1, .direct)], activePhase: nil, toolMode: .select)
    XCTAssertEqual(f1, .begin(id: 1, kind: .direct, forcePan: false, cancelExisting: false))

    let f2 = arbiter.onTouchesBegan(
      began: [snap(2, .direct)],
      allTouches: [snap(1, .direct), snap(2, .direct)],
      activePhase: .active,
      toolMode: .select
    )
    XCTAssertEqual(f2, .deferToMultiTouch(cancelExisting: true))
    XCTAssertNil(arbiter.activeId)
  }

  func testNavigationAndDoubleTapRecognizerGatingExcludesPencilAndDrawingModes() {
    var arbiter = CanvasTouchArbiter<Int>()
    XCTAssertTrue(arbiter.shouldNavigationRecognizerReceive(touchKind: .direct))
    XCTAssertFalse(arbiter.shouldNavigationRecognizerReceive(touchKind: .pencil))
    XCTAssertTrue(arbiter.shouldDoubleTapReceive(toolMode: .select))
    XCTAssertFalse(arbiter.shouldDoubleTapReceive(toolMode: .ink))
    XCTAssertFalse(arbiter.shouldDoubleTapReceive(toolMode: .highlighter))
    XCTAssertFalse(arbiter.shouldDoubleTapReceive(toolMode: .eraser))

    // While Pencil is actively drawing, even direct palm touches are blocked from pan/pinch recognizers.
    _ = arbiter.onTouchesBegan(began: [snap(1, .pencil)], allTouches: [snap(1, .pencil)], activePhase: nil, toolMode: .ink)
    XCTAssertFalse(arbiter.shouldNavigationRecognizerReceive(touchKind: .direct))
  }
}
