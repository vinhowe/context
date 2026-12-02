import SwiftUI
import UIKit

/// UIKit `UIButton`-backed tap & press overlay so SwiftUI chrome buttons hit-test at full bounds
/// and fire `.touchUpInside` directly through UIKit's `UIControl` target-action pipeline
/// regardless of whether `_UIHostingView` attaches `UIKitResponderGestureRecognizer`.
struct ConcentricTapControl: UIViewRepresentable {
  let isEnabled: Bool
  let onPressedChanged: @MainActor (Bool) -> Void
  let onTap: @MainActor () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(onPressedChanged: onPressedChanged, onTap: onTap)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UIButton, context: Context) -> CGSize? {
    proposal.replacingUnspecifiedDimensions()
  }

  func makeUIView(context: Context) -> UIButton {
    let button = UIButton(type: .custom)
    button.backgroundColor = .clear
    button.isOpaque = false
    button.isAccessibilityElement = false
    button.accessibilityElementsHidden = true
    button.isExclusiveTouch = false
    button.isEnabled = isEnabled
    button.isUserInteractionEnabled = isEnabled

    let coordinator = context.coordinator
    button.addTarget(
      coordinator,
      action: #selector(Coordinator.handleTouchDown),
      for: [.touchDown, .touchDragEnter]
    )
    button.addTarget(
      coordinator,
      action: #selector(Coordinator.handleTouchCancel),
      for: [.touchDragExit, .touchCancel, .touchUpOutside]
    )
    button.addTarget(
      coordinator,
      action: #selector(Coordinator.handleTouchUpInside),
      for: .touchUpInside
    )
    return button
  }

  func updateUIView(_ uiView: UIButton, context: Context) {
    context.coordinator.onPressedChanged = onPressedChanged
    context.coordinator.onTap = onTap
    if uiView.isEnabled != isEnabled {
      uiView.isEnabled = isEnabled
    }
    if uiView.isUserInteractionEnabled != isEnabled {
      uiView.isUserInteractionEnabled = isEnabled
    }
  }

  @MainActor
  final class Coordinator: NSObject {
    var onPressedChanged: @MainActor (Bool) -> Void
    var onTap: @MainActor () -> Void

    init(
      onPressedChanged: @escaping @MainActor (Bool) -> Void,
      onTap: @escaping @MainActor () -> Void
    ) {
      self.onPressedChanged = onPressedChanged
      self.onTap = onTap
    }

    @objc func handleTouchDown() {
      onPressedChanged(true)
    }

    @objc func handleTouchCancel() {
      onPressedChanged(false)
    }

    @objc func handleTouchUpInside() {
      onPressedChanged(false)
      onTap()
    }
  }
}

/// Tactile press feedback + opaque hit region for iPad touch & Apple Pencil.
struct ConcentricBarButtonStyle: PrimitiveButtonStyle {
  let active: Bool
  var horizontalPadding: CGFloat = 12
  var minWidth: CGFloat = 0

  func makeBody(configuration: Configuration) -> some View {
    ConcentricBarButtonBody(
      configuration: configuration,
      active: active,
      horizontalPadding: horizontalPadding,
      minWidth: minWidth
    )
  }
}

private struct ConcentricBarButtonBody: View {
  let configuration: PrimitiveButtonStyle.Configuration
  let active: Bool
  let horizontalPadding: CGFloat
  let minWidth: CGFloat

  @Environment(\.isEnabled) private var isEnabled
  @State private var isPressed = false

  private var showPressed: Bool {
    isEnabled && isPressed
  }

  var body: some View {
    configuration.label
      .padding(.horizontal, horizontalPadding)
      .frame(minWidth: minWidth, minHeight: 36)
      .fixedSize(horizontal: true, vertical: false)
      .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
      .background(
        active
          ? Color.primary
          : (showPressed ? Color.primary.opacity(0.12) : Color.clear),
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .overlay {
        ConcentricTapControl(
          isEnabled: isEnabled,
          onPressedChanged: { isPressed = $0 },
          onTap: { configuration.trigger() }
        )
      }
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .opacity(showPressed && active ? 0.85 : 1.0)
      .onChange(of: isEnabled) { _, enabled in
        if !enabled && isPressed {
          isPressed = false
        }
      }
  }
}

/// Lightweight `PrimitiveButtonStyle` backed by `ConcentricTapControl` for `.plain`-styled chrome controls.
struct NativeTapButtonStyle: PrimitiveButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    NativeTapButtonBody(configuration: configuration)
  }
}

private struct NativeTapButtonBody: View {
  let configuration: PrimitiveButtonStyle.Configuration

  @Environment(\.isEnabled) private var isEnabled
  @State private var isPressed = false

  private var showPressed: Bool {
    isEnabled && isPressed
  }

  var body: some View {
    configuration.label
      .opacity(showPressed ? 0.65 : 1.0)
      .overlay {
        ConcentricTapControl(
          isEnabled: isEnabled,
          onPressedChanged: { isPressed = $0 },
          onTap: { configuration.trigger() }
        )
      }
      .onChange(of: isEnabled) { _, enabled in
        if !enabled && isPressed {
          isPressed = false
        }
      }
  }
}

/// Hugs its child's natural width while clamping the maximum width to `maxWidth`
/// (true CSS `max-width` semantics without SwiftUI `.frame(maxWidth:)`'s greedy expansion).
struct ClampedWidthLayout: Layout {
  let maxWidth: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let child = subviews.first else { return .zero }
    let cappedWidth = proposal.width.map { min($0, maxWidth) } ?? maxWidth
    return child.sizeThatFits(ProposedViewSize(width: cappedWidth, height: proposal.height))
  }

  func placeSubviews(
    in bounds: CGRect,
    proposal: ProposedViewSize,
    subviews: Subviews,
    cache: inout ()
  ) {
    guard let child = subviews.first else { return }
    child.place(
      at: CGPoint(x: bounds.minX, y: bounds.midY),
      anchor: .leading,
      proposal: ProposedViewSize(width: bounds.width, height: bounds.height)
    )
  }
}

/// Concentric floating bar scaled for iPad touch targets (44pt cross-axis):
/// uniform 4pt inset around 36pt controls (`R_inner = 8pt` -> `R_outer = 12pt`).
struct FloatingBar<Content: View>: View {
  var axis: Axis = .horizontal
  @ViewBuilder let content: Content

  var body: some View {
    let layout = axis == .vertical
      ? AnyLayout(VStackLayout(spacing: 4))
      : AnyLayout(HStackLayout(spacing: 4))
    layout {
      content
    }
    .padding(4)
    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        .allowsHitTesting(false)
    )
    .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
  }
}

/// Renders a horizontal `FloatingBar` at its uncompressed natural width when it fits,
/// switching cleanly to a concentric horizontal `ScrollView` when wider than `maxWidth`.
struct HorizontalOverflowBar<Content: View>: View {
  let maxWidth: CGFloat?
  @ViewBuilder let content: Content

  private var uncompressed: some View {
    content.fixedSize(horizontal: true, vertical: false)
  }

  var body: some View {
    if let maxWidth {
      ViewThatFits(in: .horizontal) {
        uncompressed
        ScrollView(.horizontal, showsIndicators: false) {
          uncompressed
        }
        .scrollBounceBehavior(.basedOnSize)
        .fixedSize(horizontal: false, vertical: true)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
      }
      .frame(maxWidth: maxWidth)
    } else {
      uncompressed
    }
  }
}
