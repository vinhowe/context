import SwiftUI
import UIKit
import WebKit

/// Window-level simultaneous hover observer that keeps cursor presence live across the Metal
/// canvas, active `WKWebView` widgets, and card text editors while hiding over floating chrome.
struct WindowHoverPresenceView: UIViewRepresentable {
  let bridge: CanvasEngineBridge

  func makeUIView(context: Context) -> WindowHoverPresenceAnchorView {
    WindowHoverPresenceAnchorView(bridge: bridge)
  }

  func updateUIView(_ uiView: WindowHoverPresenceAnchorView, context: Context) {
    uiView.bridge = bridge
  }
}

@MainActor
final class WindowHoverPresenceAnchorView: UIView, UIGestureRecognizerDelegate {
  var bridge: CanvasEngineBridge
  private weak var installedWindow: UIWindow?
  private var hoverRecognizer: UIHoverGestureRecognizer?

  init(bridge: CanvasEngineBridge) {
    self.bridge = bridge
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    backgroundColor = .clear
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow !== installedWindow {
      uninstall()
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard let window else {
      uninstall()
      return
    }
    guard installedWindow !== window else { return }
    let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleWindowHover(_:)))
    hover.delegate = self
    window.addGestureRecognizer(hover)
    installedWindow = window
    hoverRecognizer = hover
  }

  private func uninstall() {
    if let hover = hoverRecognizer, let window = installedWindow {
      window.removeGestureRecognizer(hover)
    }
    hoverRecognizer = nil
    installedWindow = nil
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }

  static func isCanvasContentView(_ hitView: UIView?) -> Bool {
    var cursor = hitView
    while let view = cursor {
      if view is CanvasMTKView || view is ActiveWidgetZoomContainerView || view is WKWebView
        || view is UITextView
      {
        return true
      }
      cursor = view.superview
    }
    return false
  }

  @objc private func handleWindowHover(_ recognizer: UIHoverGestureRecognizer) {
    guard let window = installedWindow else { return }
    switch recognizer.state {
    case .began, .changed:
      let pt = recognizer.location(in: window)
      let hit = window.hitTest(pt, with: nil)
      if Self.isCanvasContentView(hit) {
        bridge.emitPresence(x: pt.x, y: pt.y, visible: true, force: recognizer.state == .began)
      } else {
        bridge.clearPresence()
      }
    case .ended, .cancelled:
      bridge.clearPresence()
    default:
      break
    }
  }
}
