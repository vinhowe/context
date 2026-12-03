import SwiftUI
import UIKit

/// Hardware-accelerated two-layer rounded-rect shadow using explicit `CALayer.shadowPath` so
/// CoreAnimation never forces offscreen alpha-mask rasterization over `.ultraThinMaterial` or
/// nested `Toolbar3D` `CAMetalLayer`s at 120Hz.
private struct PodShadowBackdrop: UIViewRepresentable {
  let cornerRadius: CGFloat
  let ambientColor: UIColor
  let ambientRadius: CGFloat
  let ambientY: CGFloat
  let keyColor: UIColor
  let keyRadius: CGFloat
  let keyY: CGFloat

  func makeUIView(context: Context) -> PodShadowHostView {
    PodShadowHostView()
  }

  func updateUIView(_ view: PodShadowHostView, context: Context) {
    view.configure(
      cornerRadius: cornerRadius,
      ambientColor: ambientColor,
      ambientRadius: ambientRadius,
      ambientY: ambientY,
      keyColor: keyColor,
      keyRadius: keyRadius,
      keyY: keyY
    )
  }

  final class PodShadowHostView: UIView {
    private let keyLayer = CALayer()
    private var cornerRadius: CGFloat = 14
    private var lastBounds: CGRect = .zero
    private var lastConfig: (CGFloat, UIColor, CGFloat, CGFloat, UIColor, CGFloat, CGFloat)?

    override init(frame: CGRect) {
      super.init(frame: frame)
      isUserInteractionEnabled = false
      backgroundColor = .clear
      isOpaque = false
      layer.shadowOpacity = 1
      keyLayer.shadowOpacity = 1
      layer.addSublayer(keyLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    func configure(
      cornerRadius: CGFloat,
      ambientColor: UIColor,
      ambientRadius: CGFloat,
      ambientY: CGFloat,
      keyColor: UIColor,
      keyRadius: CGFloat,
      keyY: CGFloat
    ) {
      if let prev = lastConfig,
        prev.0 == cornerRadius,
        prev.1 == ambientColor,
        prev.2 == ambientRadius,
        prev.3 == ambientY,
        prev.4 == keyColor,
        prev.5 == keyRadius,
        prev.6 == keyY
      {
        return
      }
      let radiusChanged = self.cornerRadius != cornerRadius
      lastConfig = (cornerRadius, ambientColor, ambientRadius, ambientY, keyColor, keyRadius, keyY)
      self.cornerRadius = cornerRadius
      layer.shadowColor = ambientColor.cgColor
      layer.shadowRadius = ambientRadius
      layer.shadowOffset = CGSize(width: 0, height: ambientY)
      keyLayer.shadowColor = keyColor.cgColor
      keyLayer.shadowRadius = keyRadius
      keyLayer.shadowOffset = CGSize(width: 0, height: keyY)
      if radiusChanged { updatePaths() }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      if bounds != lastBounds {
        lastBounds = bounds
        keyLayer.frame = bounds
        updatePaths()
      }
    }

    private func updatePaths() {
      guard bounds.width > 0, bounds.height > 0 else { return }
      let path = UIBezierPath(roundedRect: bounds, cornerRadius: cornerRadius).cgPath
      layer.shadowPath = path
      keyLayer.shadowPath = path
    }
  }
}

private struct SurfacePodShadowItem {
  let anchor: Anchor<CGRect>
  let cornerRadius: CGFloat
}

private struct SurfacePodShadowKey: PreferenceKey {
  static let defaultValue: [SurfacePodShadowItem] = []

  static func reduce(value: inout [SurfacePodShadowItem], nextValue: () -> [SurfacePodShadowItem]) {
    value.append(contentsOf: nextValue())
  }
}

private struct SurfacePodShadowPlaneActiveKey: EnvironmentKey {
  static let defaultValue: Bool = false
}

extension EnvironmentValues {
  var surfacePodShadowPlaneActive: Bool {
    get { self[SurfacePodShadowPlaneActiveKey.self] }
    set { self[SurfacePodShadowPlaneActiveKey.self] = newValue }
  }
}

/// Renders all descendant `.surfacePod()` drop shadows on one shared background plane behind
/// every coplanar pod, punching out every pod footprint via `.destinationOut` so sibling pods
/// never cast shadows onto each other and `.ultraThinMaterial` samples clean live canvas.
private struct SurfacePodShadowPlaneModifier: ViewModifier {
  @Environment(\.colorScheme) private var colorScheme

  private var isDark: Bool { colorScheme == .dark }

  func body(content: Content) -> some View {
    content
      .environment(\.surfacePodShadowPlaneActive, true)
      .backgroundPreferenceValue(SurfacePodShadowKey.self) { items in
        GeometryReader { proxy in
          let ambient = DesignTokens.podShadowAmbient.color(isDark: isDark)
          let key = DesignTokens.podShadowKey.color(isDark: isDark)
          ZStack {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
              let rect = proxy[item.anchor]
              RoundedRectangle(cornerRadius: item.cornerRadius, style: .continuous)
                .fill(Color.black)
                .frame(width: rect.width, height: rect.height)
                .shadow(color: ambient, radius: isDark ? 18 : 14, y: isDark ? 8 : 6)
                .shadow(color: key, radius: isDark ? 4 : 2, y: 1)
                .position(x: rect.midX, y: rect.midY)
            }
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
              let rect = proxy[item.anchor]
              RoundedRectangle(cornerRadius: item.cornerRadius, style: .continuous)
                .fill(Color.black)
                .frame(width: rect.width, height: rect.height)
                .position(x: rect.midX, y: rect.midY)
                .blendMode(.destinationOut)
            }
          }
          .compositingGroup()
          .allowsHitTesting(false)
        }
      }
  }
}

/// Sculpted Porcelain / Obsidian floating glass surface matching Web `.surface-pod`
/// (`packages/ui-theme/theme.css`), driven by generated `DesignTokens`.
private struct SurfacePodModifier: ViewModifier {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.colorSchemeContrast) private var colorSchemeContrast
  @Environment(\.surfacePodShadowPlaneActive) private var hasShadowPlane

  let cornerRadius: CGFloat
  let borderOverride: Color?

  private var isDark: Bool { colorScheme == .dark }
  private var highContrast: Bool { colorSchemeContrast == .increased }

  private var fillColor: Color {
    DesignTokens.pod.color(isDark: isDark, opacityOverride: reduceTransparency ? 1.0 : nil)
  }

  private var borderColor: Color {
    if let borderOverride { return borderOverride }
    return DesignTokens.podBorder.color(
      isDark: isDark,
      opacityOverride: highContrast ? (isDark ? 0.30 : 0.32) : nil
    )
  }

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    content
      .background {
        ZStack {
          if !hasShadowPlane {
            PodShadowBackdrop(
              cornerRadius: cornerRadius,
              ambientColor: DesignTokens.podShadowAmbient.rgba(isDark: isDark).uiColor,
              ambientRadius: isDark ? 18 : 14,
              ambientY: isDark ? 8 : 6,
              keyColor: DesignTokens.podShadowKey.rgba(isDark: isDark).uiColor,
              keyRadius: isDark ? 4 : 2,
              keyY: 1
            )
          }
          if reduceTransparency {
            shape.fill(fillColor)
          } else {
            shape.fill(.ultraThinMaterial)
            shape.fill(fillColor)
          }
        }
      }
      .overlay {
        shape
          .inset(by: 1)
          .strokeBorder(
            LinearGradient(
              stops: [
                .init(color: DesignTokens.podRimTop.color(isDark: isDark), location: 0.0),
                .init(color: .clear, location: 0.22),
                .init(color: .clear, location: 0.80),
                .init(color: DesignTokens.podRimBottom.color(isDark: isDark), location: 1.0),
              ],
              startPoint: .top,
              endPoint: .bottom
            ),
            lineWidth: 1
          )
          .allowsHitTesting(false)
      }
      .overlay {
        shape
          .strokeBorder(borderColor, lineWidth: highContrast ? 1.25 : 1)
          .allowsHitTesting(false)
      }
      .anchorPreference(key: SurfacePodShadowKey.self, value: .bounds) { anchor in
        hasShadowPlane ? [SurfacePodShadowItem(anchor: anchor, cornerRadius: cornerRadius)] : []
      }
  }
}

/// Sculpted bevelled Graphite / Porcelain active tile matching Web `.surface-pod-active`.
private struct SurfacePodActiveModifier: ViewModifier {
  @Environment(\.colorScheme) private var colorScheme

  let cornerRadius: CGFloat

  private var isDark: Bool { colorScheme == .dark }

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    content
      .background {
        shape
          .fill(
            LinearGradient(
              colors: [
                DesignTokens.podActiveTop.color(isDark: isDark),
                DesignTokens.podActiveBottom.color(isDark: isDark),
              ],
              startPoint: .top,
              endPoint: .bottom
            )
          )
          .overlay {
            shape
              .inset(by: 0.5)
              .strokeBorder(
                LinearGradient(
                  stops: [
                    .init(color: DesignTokens.podActiveRim.color(isDark: isDark), location: 0.0),
                    .init(color: .clear, location: 0.28),
                  ],
                  startPoint: .top,
                  endPoint: .bottom
                ),
                lineWidth: 1
              )
              .allowsHitTesting(false)
          }
          .shadow(
            color: DesignTokens.podActiveShadow.color(isDark: isDark),
            radius: 7,
            y: 2
          )
      }
  }
}

/// Sculpted inverted Graphite / Porcelain callout pill matching Web `.surface-pod-inverted`
/// (tooltips & toasts).
private struct SurfacePodInvertedModifier: ViewModifier {
  @Environment(\.colorScheme) private var colorScheme

  let cornerRadius: CGFloat

  private var isDark: Bool { colorScheme == .dark }

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    content
      .background {
        ZStack {
          PodShadowBackdrop(
            cornerRadius: cornerRadius,
            ambientColor: DesignTokens.podShadowAmbient.rgba(isDark: isDark).uiColor,
            ambientRadius: isDark ? 12 : 9,
            ambientY: 4,
            keyColor: DesignTokens.podShadowKey.rgba(isDark: isDark).uiColor,
            keyRadius: 2,
            keyY: 1
          )
          shape.fill(DesignTokens.podInverted.color(isDark: isDark))
        }
      }
      .overlay {
        shape
          .inset(by: 0.5)
          .strokeBorder(
            LinearGradient(
              stops: [
                .init(color: DesignTokens.podInvertedRim.color(isDark: isDark), location: 0.0),
                .init(color: .clear, location: 0.28),
              ],
              startPoint: .top,
              endPoint: .bottom
            ),
            lineWidth: 1
          )
          .allowsHitTesting(false)
      }
      .overlay {
        shape
          .strokeBorder(DesignTokens.podBorder.color(isDark: isDark), lineWidth: 0.5)
          .allowsHitTesting(false)
      }
  }
}

extension View {
  func surfacePod(
    cornerRadius: CGFloat = DesignTokens.radiusPod,
    borderOverride: Color? = nil
  ) -> some View {
    modifier(SurfacePodModifier(cornerRadius: cornerRadius, borderOverride: borderOverride))
  }

  func surfacePodShadowPlane() -> some View {
    modifier(SurfacePodShadowPlaneModifier())
  }

  func surfacePodActive(cornerRadius: CGFloat = DesignTokens.radiusPodControl) -> some View {
    modifier(SurfacePodActiveModifier(cornerRadius: cornerRadius))
  }

  func surfacePodInverted(cornerRadius: CGFloat = DesignTokens.radiusPodControl) -> some View {
    modifier(SurfacePodInvertedModifier(cornerRadius: cornerRadius))
  }
}

/// Ceramic color swatch matching Web `<ColorSwatch>` / `.surface-ceramic-swatch`:
/// Display P3 OKLCH fill, top-left studio radial specular sheen, top/bottom ceramic rim,
/// grounded shadow, and crisp active selection ring.
struct CeramicColorSwatch: View {
  @Environment(\.colorScheme) private var colorScheme

  let color: OklchColor
  let selected: Bool
  var size: CGFloat = 19

  private var isDark: Bool { colorScheme == .dark }

  var body: some View {
    ZStack {
      if selected {
        Circle()
          .strokeBorder(DesignTokens.foreground.color(isDark: isDark), lineWidth: 2)
          .frame(width: size + 7, height: size + 7)
      }
      Circle()
        .fill(color.swiftUIColor)
        .overlay {
          Circle()
            .fill(
              RadialGradient(
                colors: [Color.white.opacity(0.34), Color.white.opacity(0.0)],
                center: UnitPoint(x: 0.32, y: 0.28),
                startRadius: 0,
                endRadius: size * 0.62
              )
            )
        }
        .overlay {
          Circle()
            .strokeBorder(
              LinearGradient(
                colors: [Color.white.opacity(0.36), Color.clear, Color.black.opacity(0.24)],
                startPoint: .top,
                endPoint: .bottom
              ),
              lineWidth: 1
            )
        }
        .shadow(color: Color.black.opacity(0.18), radius: 1.5, y: 1)
        .frame(width: size, height: size)
    }
  }
}
