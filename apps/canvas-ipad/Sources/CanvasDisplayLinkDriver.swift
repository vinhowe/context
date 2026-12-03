import QuartzCore
import UIKit

/// Weak proxy target so `CADisplayLink` never retains `CanvasDisplayLinkDriver`.
@MainActor
private final class CanvasDisplayLinkProxy: NSObject {
  weak var owner: CanvasDisplayLinkDriver?
  init(owner: CanvasDisplayLinkDriver) { self.owner = owner }

  @objc func onFrame(_ link: CADisplayLink) {
    owner?.handleTick(link)
  }
}

/// Explicit 120Hz ProMotion `CADisplayLink` driver using `CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)`
/// so iPadOS ProMotion does not step the canvas down during active gestures, pausing automatically in background.
@MainActor
final class CanvasDisplayLinkDriver {
  private var displayLink: CADisplayLink?
  private let onTick: @MainActor () -> Void
  private var isAppActive = true
  private var wantsActive = true
  private var lifecycleObservers: [NSObjectProtocol] = []
  private(set) var lastTargetDeltaMs: Double = 8.33

  var isPaused: Bool {
    displayLink?.isPaused ?? true
  }

  init(onTick: @escaping @MainActor () -> Void) {
    self.onTick = onTick
    isAppActive = UIApplication.shared.applicationState != .background
    let proxy = CanvasDisplayLinkProxy(owner: self)
    let link = CADisplayLink(target: proxy, selector: #selector(CanvasDisplayLinkProxy.onFrame(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.isPaused = !isAppActive
    link.add(to: .main, forMode: .common)
    displayLink = link

    let nc = NotificationCenter.default
    lifecycleObservers.append(
      nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleBackgrounded() }
      }
    )
    lifecycleObservers.append(
      nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleBackgrounded() }
      }
    )
    lifecycleObservers.append(
      nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleForegrounded() }
      }
    )
  }

  func setInteracting(_ interacting: Bool) {
    guard let link = displayLink else { return }
    let desiredMin: Float = interacting ? 120 : 80
    if link.preferredFrameRateRange.minimum != desiredMin {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: desiredMin, maximum: 120, preferred: 120)
    }
  }

  func wake() {
    wantsActive = true
    guard isAppActive else { return }
    if displayLink?.isPaused == true {
      displayLink?.isPaused = false
    }
  }

  func pause() {
    wantsActive = false
    if displayLink?.isPaused == false {
      displayLink?.isPaused = true
    }
  }

  func invalidate() {
    let nc = NotificationCenter.default
    for obs in lifecycleObservers { nc.removeObserver(obs) }
    lifecycleObservers.removeAll()
    displayLink?.invalidate()
    displayLink = nil
  }

  private func handleBackgrounded() {
    isAppActive = false
    displayLink?.isPaused = true
  }

  private func handleForegrounded() {
    isAppActive = true
    if wantsActive {
      displayLink?.isPaused = false
    }
  }

  fileprivate func handleTick(_ link: CADisplayLink) {
    guard isAppActive else {
      displayLink?.isPaused = true
      return
    }
    let dtMs = (link.targetTimestamp - link.timestamp) * 1000.0
    if dtMs.isFinite && dtMs > 1.0 && dtMs < 250.0 {
      lastTargetDeltaMs = dtMs
    }
    onTick()
  }
}
