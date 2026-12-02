import MetalKit
import SwiftUI
import UIKit

/// Non-interactive `MTKView` host that pauses cleanly on window detachment so zero GPU work runs off-screen.
final class Toolbar3DMTKView: MTKView {
  var onWindowChange: (@MainActor (Bool) -> Void)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    onWindowChange?(window != nil)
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

    let renderer = Toolbar3DMetalRenderer(
      mtkView: view,
      initialActiveIdx: activeIdx,
      isLightTheme: isLightTheme,
      reduceMotion: reduceMotion
    )
    context.coordinator.renderer = renderer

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
  }
}
