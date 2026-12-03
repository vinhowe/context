import QuartzCore
import UIKit

/// Weak proxy target so `CADisplayLink` never retains `CanvasDisplayLinkDriver`.
private final class CanvasDisplayLinkProxy: NSObject {
  weak var owner: CanvasDisplayLinkDriver?
  init(owner: CanvasDisplayLinkDriver) { self.owner = owner }

  @objc func onFrame(_ link: CADisplayLink) {
    MainActor.assumeIsolated {
      owner?.handleTick(link)
    }
  }
}

/// Explicit 120Hz ProMotion `CADisplayLink` driver using `CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)`
/// so iPadOS ProMotion does not step the canvas down to 60–80Hz during active gestures.
@MainActor
final class CanvasDisplayLinkDriver {
  private var displayLink: CADisplayLink?
  private let onTick: @MainActor () -> Void
  private(set) var lastTargetDeltaMs: Double = 8.33

  var isPaused: Bool {
    displayLink?.isPaused ?? true
  }

  init(onTick: @escaping @MainActor () -> Void) {
    self.onTick = onTick
    let proxy = CanvasDisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(CanvasDisplayLinkProxy.onFrame(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.isPaused = false
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  func setInteracting(_ interacting: Bool) {
    guard let link = displayLink else { return }
    let desiredMin: Float = interacting ? 120 : 80
    if link.preferredFrameRateRange.minimum != desiredMin {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: desiredMin, maximum: 120, preferred: 120)
    }
  }

  func wake() {
    if displayLink?.isPaused == true {
      displayLink?.isPaused = false
    }
  }

  func pause() {
    if displayLink?.isPaused == false {
      displayLink?.isPaused = true
    }
  }

  func invalidate() {
    displayLink?.invalidate()
    displayLink = nil
  }

  fileprivate func handleTick(_ link: CADisplayLink) {
    let dtMs = (link.targetTimestamp - link.timestamp) * 1000.0
    if dtMs.isFinite && dtMs > 1.0 && dtMs < 250.0 {
      lastTargetDeltaMs = dtMs
    }
    onTick()
  }
}
