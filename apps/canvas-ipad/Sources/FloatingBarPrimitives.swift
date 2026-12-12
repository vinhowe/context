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
  var leadingIconOpticalInset: Bool = false

  func makeBody(configuration: Configuration) -> some View {
    ConcentricBarButtonBody(
      configuration: configuration,
      active: active,
      leadingPadding: leadingIconOpticalInset ? max(0, horizontalPadding - 3) : horizontalPadding,
      trailingPadding: horizontalPadding,
      minWidth: minWidth
    )
  }
}

private struct ConcentricBarButtonBody: View {
  let configuration: PrimitiveButtonStyle.Configuration
  let active: Bool
  let leadingPadding: CGFloat
  let trailingPadding: CGFloat
  let minWidth: CGFloat

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.isEnabled) private var isEnabled
  @State private var isPressed = false

  private var isDark: Bool {
    colorScheme == .dark
  }

  private var showPressed: Bool {
    isEnabled && isPressed
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: DesignTokens.radiusPodControl, style: .continuous)
    configuration.label
      .padding(.leading, leadingPadding)
      .padding(.trailing, trailingPadding)
      .frame(minWidth: minWidth, minHeight: 36)
      .fixedSize(horizontal: true, vertical: false)
      .foregroundStyle(
        active
          ? DesignTokens.podActiveFg.color(isDark: isDark)
          : DesignTokens.foreground.color(isDark: isDark)
      )
      .background {
        if active {
          Color.clear.surfacePodActive(cornerRadius: DesignTokens.radiusPodControl)
        } else if showPressed {
          shape.fill(DesignTokens.podHover.color(isDark: isDark))
        }
      }
      .overlay {
        ConcentricTapControl(
          isEnabled: isEnabled,
          onPressedChanged: { isPressed = $0 },
          onTap: { configuration.trigger() }
        )
      }
      .contentShape(shape)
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

/// Concentric sculpted floating bar matching Web `<FloatingBar>`:
/// uniform `insetBar` (4pt) padding around `radiusPodControl` (10pt) controls -> `radiusPod` (14pt) outer continuous squircle.
struct FloatingBar<Content: View>: View {
  var axis: Axis = .horizontal
  @ViewBuilder let content: Content

  var body: some View {
    let layout = axis == .vertical
      ? AnyLayout(VStackLayout(spacing: DesignTokens.insetBar))
      : AnyLayout(HStackLayout(spacing: DesignTokens.insetBar))
    layout {
      content
    }
    .padding(DesignTokens.insetBar)
    .surfacePod(cornerRadius: DesignTokens.radiusPod)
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
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.radiusPod, style: .continuous))
      }
      .frame(maxWidth: maxWidth)
    } else {
      uncompressed
    }
  }
}

/// Shared concentric icon button primitive for floating chrome bars:
/// encapsulates tooltip dismissal, `ConcentricBarButtonStyle`, disabled dimming,
/// accessibility metadata, and hover tooltips.
struct ChromeIconButton: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let icon: ContextIconName
  var iconSize: CGFloat = 15
  var strokeWidth: CGFloat = 2
  var active: Bool = false
  var selectable: Bool = false
  var enabled: Bool = true
  var dismissTooltip: Bool = true
  var tint: Color? = nil
  var horizontalPadding: CGFloat = 12
  var minWidth: CGFloat = 0
  let label: String
  var tooltipLabel: String? = nil
  var accessibilityValue: String? = nil
  var identifier: String? = nil
  let tooltipId: String
  var tooltipPlacement: CanvasTooltipPlacement = .top
  var tooltipEnabled: Bool? = nil
  var shortcut: String? = nil
  let action: () -> Void

  var body: some View {
    let base = Button {
      if dismissTooltip { tooltipCoordinator?.dismiss() }
      action()
    } label: {
      if let tint {
        ContextIcon(icon, size: iconSize, strokeWidth: strokeWidth)
          .foregroundStyle(tint)
      } else {
        ContextIcon(icon, size: iconSize, strokeWidth: strokeWidth)
      }
    }
    .buttonStyle(
      ConcentricBarButtonStyle(
        active: active,
        horizontalPadding: horizontalPadding,
        minWidth: minWidth
      )
    )
    .disabled(!enabled)
    .opacity(enabled ? 1.0 : 0.38)
    .accessibilityLabel(label)
    .canvasHoverTooltip(
      id: tooltipId,
      label: tooltipLabel ?? label,
      shortcut: shortcut,
      placement: tooltipPlacement,
      enabled: tooltipEnabled ?? enabled
    )

    applyAccessibility(to: base)
  }

  @ViewBuilder
  private func applyAccessibility<V: View>(to view: V) -> some View {
    if let identifier {
      applySelectionState(to: view.accessibilityIdentifier(identifier))
    } else {
      applySelectionState(to: view)
    }
  }

  @ViewBuilder
  private func applySelectionState<V: View>(to view: V) -> some View {
    if selectable {
      view
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityRemoveTraits(active ? [] : .isSelected)
    } else if let accessibilityValue {
      view.accessibilityValue(accessibilityValue)
    } else {
      view
    }
  }
}
