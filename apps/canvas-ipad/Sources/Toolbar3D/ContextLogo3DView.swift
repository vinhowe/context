import QuartzCore
import SwiftUI
import UIKit

/// Free-floating 52pt 3D Context logo backed by a dedicated `CAMetalLayer` sharing the chrome
/// Metal pipeline. Smoothly morphs Porcelain <-> Obsidian polarity to stay high-contrast against
/// whatever canvas content pans behind it.
struct ContextLogo3DView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase

  let backdropLuminance: Double?
  let onFrameChanged: ((CGRect) -> Void)?

  @State private var engine: ContextLogo3DEngine?
  @State private var hoverPoint: CGPoint?
  @State private var isPressed = false

  private var isLightTheme: Bool { colorScheme != .dark }

  var body: some View {
    ZStack {
      if let engine {
        LogoMetalLayerHost(engine: engine)
          .frame(width: ContextLogo3DEngine.layerSidePt, height: ContextLogo3DEngine.layerSidePt)
          .allowsHitTesting(false)
      }
    }
    .frame(width: ContextLogo3DEngine.logoVisualPt, height: ContextLogo3DEngine.logoVisualPt)
    .contentShape(Rectangle())
    .onContinuousHover(coordinateSpace: .local) { phase in
      switch phase {
      case .active(let pt):
        hoverPoint = pt
      case .ended:
        hoverPoint = nil
      }
    }
    .onTapGesture {
      isPressed = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) {
        isPressed = false
      }
    }
    .onGeometryChange(for: CGRect.self) { proxy in
      proxy.frame(in: .named(ToolbarDockGeometry.coordinateSpaceName))
    } action: { rect in
      onFrameChanged?(rect)
    }
    .onAppear {
      if engine == nil {
        engine = ContextLogo3DEngine(isLightTheme: isLightTheme, reduceMotion: reduceMotion)
      }
      syncEngine()
    }
    .onChange(of: isLightTheme) { _, _ in syncEngine() }
    .onChange(of: backdropLuminance) { _, _ in syncEngine() }
    .onChange(of: hoverPoint) { _, _ in syncEngine() }
    .onChange(of: isPressed) { _, _ in syncEngine() }
    .onChange(of: reduceMotion) { _, _ in syncEngine() }
    .onChange(of: scenePhase) { _, _ in syncEngine() }
    .onDisappear {
      engine?.invalidate()
      engine = nil
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Context")
    .accessibilityIdentifier("topbar-logo-3d")
  }

  private func syncEngine() {
    engine?.updateState(
      isLightTheme: isLightTheme,
      backdropLuminance: backdropLuminance,
      hoverPoint: hoverPoint,
      isPressed: isPressed,
      reduceMotion: reduceMotion,
      isSceneActive: scenePhase != .background
    )
  }
}

private struct LogoMetalLayerHost: UIViewRepresentable {
  let engine: ContextLogo3DEngine

  func makeUIView(context: Context) -> LogoMetalCanvasView {
    let view = LogoMetalCanvasView()
    view.backgroundColor = .clear
    view.isOpaque = false
    view.isUserInteractionEnabled = false
    view.attach(engine: engine)
    return view
  }

  func updateUIView(_ uiView: LogoMetalCanvasView, context: Context) {
    uiView.attach(engine: engine)
  }

  static func dismantleUIView(_ uiView: LogoMetalCanvasView, coordinator: ()) {
    uiView.detach()
  }
}

private final class LogoMetalCanvasView: UIView {
  override class var layerClass: AnyClass { CAMetalLayer.self }

  private var metalLayer: CAMetalLayer? { layer as? CAMetalLayer }
  private weak var engine: ContextLogo3DEngine?

  func attach(engine: ContextLogo3DEngine) {
    self.engine = engine
    let scale = window?.screen.scale ?? traitCollection.displayScale
    engine.attachLayer(metalLayer, scale: scale > 0 ? scale : 2)
  }

  func detach() {
    engine?.attachLayer(nil, scale: 2)
    engine = nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if let engine, window != nil {
      attach(engine: engine)
    }
  }
}
