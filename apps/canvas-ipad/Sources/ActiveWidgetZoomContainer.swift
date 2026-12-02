import CoreGraphics
import UIKit
import WebKit

/// Viewport-clipped container for an active interactive `WKWebView` widget so deep zoom (e.g. 8x on 1280x920)
/// keeps the container strictly within viewport bounds while preserving the widget's exact `worldW x worldH` CSS layout.
struct ActiveWidgetViewportRect: Equatable, Sendable {
  let frame: CGRect
  let worldW: Double
  let worldH: Double
  let zoom: Double
  let localOffsetX: Double
  let localOffsetY: Double
  let rotationRad: Double

  static func compute(widget: CanvasRenderedWidget, viewportSize: CGSize) -> ActiveWidgetViewportRect {
    let z = max(0.01, widget.zoom)
    let worldW = max(1.0, (widget.screen_width / z).rounded())
    let worldH = max(1.0, (widget.screen_height / z).rounded())
    let isUnrotated = abs(widget.rotation_rad) < 1e-6

    if isUnrotated && viewportSize.width > 1 && viewportSize.height > 1 {
      let left = max(0.0, widget.screen_x)
      let top = max(0.0, widget.screen_y)
      let right = min(Double(viewportSize.width), widget.screen_x + widget.screen_width)
      let bottom = min(Double(viewportSize.height), widget.screen_y + widget.screen_height)
      let visW = max(1.0, right - left)
      let visH = max(1.0, bottom - top)
      return ActiveWidgetViewportRect(
        frame: CGRect(x: left, y: top, width: visW, height: visH),
        worldW: worldW,
        worldH: worldH,
        zoom: z,
        localOffsetX: widget.screen_x - left,
        localOffsetY: widget.screen_y - top,
        rotationRad: 0
      )
    }

    return ActiveWidgetViewportRect(
      frame: CGRect(
        x: widget.screen_x,
        y: widget.screen_y,
        width: max(1.0, widget.screen_width),
        height: max(1.0, widget.screen_height)
      ),
      worldW: worldW,
      worldH: worldH,
      zoom: z,
      localOffsetX: 0,
      localOffsetY: 0,
      rotationRad: widget.rotation_rad
    )
  }
}

/// UIKit clipping wrapper keeping `WKWebView.bounds` fixed at `worldW x worldH` while applying visual zoom `scale(z, z)`.
@MainActor
final class ActiveWidgetZoomContainerView: UIView {
  let webView: WKWebView

  init(webView: WKWebView) {
    self.webView = webView
    super.init(frame: .zero)
    clipsToBounds = true
    backgroundColor = .clear
    webView.layer.anchorPoint = CGPoint(x: 0, y: 0)
    addSubview(webView)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func applyLayout(_ layout: ActiveWidgetViewportRect) {
    let targetBounds = CGRect(x: 0, y: 0, width: layout.worldW, height: layout.worldH)
    if webView.bounds != targetBounds {
      webView.bounds = targetBounds
    }
    let scale = CGFloat(layout.zoom)
    let nextTransform = CGAffineTransform(scaleX: scale, y: scale)
    if webView.transform != nextTransform {
      webView.transform = nextTransform
    }
    let nextPos = CGPoint(x: layout.localOffsetX, y: layout.localOffsetY)
    if webView.layer.position != nextPos {
      webView.layer.position = nextPos
    }
  }
}
