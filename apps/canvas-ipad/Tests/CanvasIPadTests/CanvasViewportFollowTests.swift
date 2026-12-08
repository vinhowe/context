import CoreGraphics
import Testing
@testable import CanvasIPad

@Suite("CanvasViewportFollow")
struct CanvasViewportFollowTests {
  @Test("Shifts canvas left when typing caret overflows right margin")
  func rightOverflowPansLeft() {
    let vp = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let caret = CGRect(x: 980, y: 300, width: 2, height: 20)
    let delta = CanvasViewportFollow.panDelta(target: caret, viewport: vp)
    // Safe right = 1000 - 48 = 952 -> 952 - 982 = -30
    #expect(delta.dx == -30)
    #expect(delta.dy == 0)
  }

  @Test("Shifts canvas right and up/down when caret crosses left, top, or bottom margins")
  func otherEdgesPanIntoSafeZone() {
    let vp = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let leftBottom = CanvasViewportFollow.panDelta(
      target: CGRect(x: 20, y: 720, width: 2, height: 20),
      viewport: vp
    )
    // Safe left = 48 -> 48 - 20 = 28; safe bottom = 800 - 96 = 704 -> 704 - 740 = -36
    #expect(leftBottom.dx == 28)
    #expect(leftBottom.dy == -36)

    let inside = CanvasViewportFollow.panDelta(
      target: CGRect(x: 400, y: 300, width: 2, height: 20),
      viewport: vp
    )
    #expect(inside == .zero)
  }

  @Test("Clamps margins on tiny viewports and ignores invalid rects")
  func clampsSmallViewportAndGuardsInvalid() {
    let tiny = CGRect(x: 0, y: 0, width: 100, height: 100)
    let delta = CanvasViewportFollow.panDelta(
      target: CGRect(x: 85, y: 40, width: 2, height: 15),
      viewport: tiny
    )
    // 25% margin clamp -> safeRight = 75 -> 75 - 87 = -12
    #expect(delta.dx == -12)
    #expect(delta.dy == 0)

    let invalid = CanvasViewportFollow.panDelta(
      target: CGRect(x: CGFloat.nan, y: 10, width: 2, height: 20),
      viewport: tiny
    )
    #expect(invalid == .zero)
  }
}
