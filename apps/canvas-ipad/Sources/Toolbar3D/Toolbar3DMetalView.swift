import MetalKit
import SwiftUI
import UIKit

/// Non-interactive `MTKView` host that pauses cleanly on window detachment and disables
/// implicit Core Animation bounds/contents interpolation so Metal drawables never stretch during dock morphs.
final class Toolbar3DMTKView: MTKView {
  var onWindowChange: (@MainActor (Bool) -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    onWindowChange?(window != nil)
  }

  override func layoutSubviews() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    super.layoutSubviews()
    CATransaction.commit()
  }
}

/// Transparent, non-hit-testing Metal overlay rendering all 9 sculptural 3D toolbar icons over
/// real native SwiftUI `Button`s (preserving 100% VoiceOver, Switch Control, keyboard, and touch).
struct Toolbar3DMetalView: UIViewRepresentable {
  let activeIdx: Int
  let hoverIdx: Int
  let pressedIdx: Int?
  let pointerPos: CGPoint?
  let metrics: [ToolbarButtonMetric]
  let canvasPtSize: CGSize
  let isLightTheme: Bool
  let reduceMotion: Bool
  let isSceneActive: Bool
  let renderEpoch: Int
  let onReadyChanged: @MainActor (Bool) -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator()
  }

  func makeUIView(context: Context) -> Toolbar3DMTKView {
    let view = Toolbar3DMTKView(frame: .zero, device: MTLCreateSystemDefaultDevice())
    view.isUserInteractionEnabled = false
    view.isAccessibilityElement = false
    view.accessibilityElementsHidden = true
    view.isOpaque = false
    view.backgroundColor = .clear
    view.layer.isOpaque = false
    view.layer.actions = [
      "bounds": NSNull(),
      "position": NSNull(),
      "frame": NSNull(),
      "contents": NSNull(),
      "transform": NSNull(),
    ]

    let renderer = Toolbar3DMetalRenderer(
      mtkView: view,
      initialActiveIdx: activeIdx,
      isLightTheme: isLightTheme,
      reduceMotion: reduceMotion
    )
    context.coordinator.renderer = renderer
    context.coordinator.lastRenderEpoch = renderEpoch

    let ready = renderer != nil
    if context.coordinator.reportedReady != ready {
      context.coordinator.reportedReady = ready
      DispatchQueue.main.async {
        onReadyChanged(ready)
      }
    }

    view.onWindowChange = { [weak renderer] attached in
      if attached {
        renderer?.wake()
      } else {
        renderer?.pauseAndReleaseTransientTargets()
      }
    }

    renderer?.updateLayout(metrics: metrics, canvasPtSize: canvasPtSize)
    renderer?.updateState(
      activeIdx: activeIdx,
      hoverIdx: hoverIdx,
      pressedIdx: pressedIdx,
      pointerPos: pointerPos,
      isLightTheme: isLightTheme,
      reduceMotion: reduceMotion,
      isSceneActive: isSceneActive
    )
    return view
  }

  func updateUIView(_ uiView: Toolbar3DMTKView, context: Context) {
    guard let renderer = context.coordinator.renderer else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    renderer.updateLayout(metrics: metrics, canvasPtSize: canvasPtSize)
    renderer.updateState(
      activeIdx: activeIdx,
      hoverIdx: hoverIdx,
      pressedIdx: pressedIdx,
      pointerPos: pointerPos,
      isLightTheme: isLightTheme,
      reduceMotion: reduceMotion,
      isSceneActive: isSceneActive
    )
    if context.coordinator.lastRenderEpoch != renderEpoch {
      context.coordinator.lastRenderEpoch = renderEpoch
      renderer.wake()
    }
    CATransaction.commit()
  }

  static func dismantleUIView(_ uiView: Toolbar3DMTKView, coordinator: Coordinator) {
    uiView.onWindowChange = nil
    coordinator.renderer?.pauseAndReleaseTransientTargets()
    coordinator.renderer = nil
    uiView.delegate = nil
  }

  @MainActor
  final class Coordinator {
    var renderer: Toolbar3DMetalRenderer?
    var reportedReady: Bool?
    var lastRenderEpoch: Int = 0
  }
}
