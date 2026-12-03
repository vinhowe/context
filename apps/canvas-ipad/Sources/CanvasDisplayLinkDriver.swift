import Metal
import QuartzCore
import UIKit

/// Weak proxy target so `CAMetalDisplayLink` never retains `CanvasDisplayLinkDriver`.
@MainActor
private final class CanvasMetalDisplayLinkProxy: NSObject, CAMetalDisplayLinkDelegate {
  weak var owner: CanvasDisplayLinkDriver?

  init(owner: CanvasDisplayLinkDriver) {
    self.owner = owner
  }

  nonisolated func metalDisplayLink(
    _ link: CAMetalDisplayLink,
    needsUpdate update: CAMetalDisplayLink.Update
  ) {
    nonisolated(unsafe) let metalUpdate = update
    MainActor.assumeIsolated {
      self.owner?.handleMetalUpdate(metalUpdate)
    }
  }
}

/// Explicit 120Hz ProMotion display driver backed by `CAMetalDisplayLink` so drawable acquisition
/// is paced directly by Metal/CoreAnimation instead of blocking the main thread in `nextDrawable()`.
/// Pauses automatically when the app resigns active or enters background.
@MainActor
final class CanvasDisplayLinkDriver {
  private var metalLink: CAMetalDisplayLink?
  private var metalProxy: CanvasMetalDisplayLinkProxy?
  private let onDrawable: @MainActor (any CAMetalDrawable) -> Void
  private var isAppActive = true
  private var wantsActive = true
  private var lifecycleObservers: [NSObjectProtocol] = []
  private var lastTargetTimestamp: CFTimeInterval = 0
  private(set) var lastTargetDeltaMs: Double = 8.33

  var isPaused: Bool {
    metalLink?.isPaused ?? true
  }

  init?(
    metalLayer: CAMetalLayer?,
    onDrawable: @escaping @MainActor (any CAMetalDrawable) -> Void
  ) {
    guard let metalLayer else { return nil }
    self.onDrawable = onDrawable
    isAppActive = UIApplication.shared.applicationState != .background

    let proxy = CanvasMetalDisplayLinkProxy(owner: self)
    let link = CAMetalDisplayLink(metalLayer: metalLayer)
    link.delegate = proxy
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.preferredFrameLatency = 2.0
    link.isPaused = !isAppActive
    link.add(to: .main, forMode: .common)
    metalProxy = proxy
    metalLink = link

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
    guard let metalLink else { return }
    let desiredMin: Float = interacting ? 120 : 80
    if metalLink.preferredFrameRateRange.minimum != desiredMin {
      metalLink.preferredFrameRateRange = CAFrameRateRange(minimum: desiredMin, maximum: 120, preferred: 120)
    }
  }

  func wake() {
    wantsActive = true
    guard isAppActive else { return }
    if metalLink?.isPaused == true {
      lastTargetTimestamp = 0
      metalLink?.isPaused = false
    }
  }

  func pause() {
    wantsActive = false
    if metalLink?.isPaused == false {
      metalLink?.isPaused = true
    }
  }

  func invalidate() {
    let nc = NotificationCenter.default
    for obs in lifecycleObservers { nc.removeObserver(obs) }
    lifecycleObservers.removeAll()
    metalLink?.invalidate()
    metalLink = nil
    metalProxy = nil
  }

  private func handleBackgrounded() {
    isAppActive = false
    metalLink?.isPaused = true
  }

  private func handleForegrounded() {
    isAppActive = true
    if wantsActive {
      lastTargetTimestamp = 0
      metalLink?.isPaused = false
    }
  }

  fileprivate func handleMetalUpdate(_ update: CAMetalDisplayLink.Update) {
    guard isAppActive else {
      metalLink?.isPaused = true
      return
    }
    let ts = update.targetTimestamp
    if lastTargetTimestamp > 0 {
      let dtMs = (ts - lastTargetTimestamp) * 1000.0
      if dtMs.isFinite && dtMs > 1.0 && dtMs < 250.0 {
        lastTargetDeltaMs = dtMs
      }
    }
    lastTargetTimestamp = ts
    onDrawable(update.drawable)
  }
}
