import QuartzCore
import SwiftUI
import UIKit

/// Direct `CAMetalLayer`-backed UIView for a single fixed-square 3D toolbar icon.
/// Because its aspect ratio never changes across horizontal<->vertical dock morphs, Core Animation
/// translates the pre-rendered 3D tile natively along SwiftUI's `AnyLayout` spring at 120Hz (0 Metal passes).
final class Toolbar3DIconHostView: UIView {
  override class var layerClass: AnyClass { CAMetalLayer.self }

  var metalLayer: CAMetalLayer? { layer as? CAMetalLayer }
  var iconIndex: Int = 0
  weak var engine: Toolbar3DMetalEngine?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    isOpaque = false
    backgroundColor = .clear
    layer.isOpaque = false
    layer.actions = [
      "bounds": NSNull(),
      "position": NSNull(),
      "frame": NSNull(),
      "contents": NSNull(),
    ]
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard let engine else { return }
    if let window {
      engine.registerLayer(metalLayer, for: iconIndex, scale: window.screen.scale)
    } else {
      engine.registerLayer(nil, for: iconIndex, scale: traitCollection.displayScale)
    }
  }

  override func layoutSubviews() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    super.layoutSubviews()
    if let window, let metalLayer {
      let scale = window.screen.scale
      if abs(metalLayer.contentsScale - scale) > 0.01 {
        engine?.registerLayer(metalLayer, for: iconIndex, scale: scale)
      }
    }
    CATransaction.commit()
  }
}

/// Non-hit-testing per-button Metal layer view hosted directly inside each `DockToolButton`.
struct Toolbar3DIconLayerView: UIViewRepresentable {
  let engine: Toolbar3DMetalEngine
  let iconIndex: Int

  func makeUIView(context: Context) -> Toolbar3DIconHostView {
    let view = Toolbar3DIconHostView(frame: .zero)
    view.iconIndex = iconIndex
    view.engine = engine
    return view
  }

  func updateUIView(_ uiView: Toolbar3DIconHostView, context: Context) {
    let rebind = (uiView.engine !== engine) || (uiView.iconIndex != iconIndex)
    uiView.iconIndex = iconIndex
    uiView.engine = engine
    if rebind, let window = uiView.window {
      engine.registerLayer(uiView.metalLayer, for: iconIndex, scale: window.screen.scale)
    }
  }

  static func dismantleUIView(_ uiView: Toolbar3DIconHostView, coordinator: ()) {
    uiView.engine?.registerLayer(nil, for: uiView.iconIndex, scale: uiView.traitCollection.displayScale)
    uiView.engine = nil
  }
}
