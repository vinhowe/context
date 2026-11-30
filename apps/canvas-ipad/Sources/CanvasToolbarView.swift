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

/// Slim split top bar: brand/search/sync on top-left, undo/redo/zoom on top-right.
/// Stays compact and overflow-free across landscape, portrait, and Split View widths.
struct CanvasTopBarView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge
  let session: BoardSessionController
  let viewportWidth: CGFloat
  var isTopDocked: Bool = false
  var onMeasureLeading: ((CGFloat) -> Void)? = nil
  var onMeasureTrailing: ((CGFloat) -> Void)? = nil

  private var isNarrow: Bool {
    viewportWidth < 560
  }

  private var isUltraNarrow: Bool {
    viewportWidth < 400
  }

  private var isCompactSync: Bool {
    isNarrow || (isTopDocked && viewportWidth < 960)
  }

  private var syncVariant: String {
    bridge.syncStatus == .online ? "online" : "offline"
  }

  private var syncFallback: String {
    bridge.syncStatus == .online ? "Synced" : "Offline — queued locally"
  }

  private var resolvedSyncLabel: String {
    review?.entry(id: "status.sync")?.variants?[syncVariant] ?? syncFallback
  }

  var body: some View {
    HStack(spacing: isUltraNarrow ? 6 : 8) {
      FloatingBar {
        if !isUltraNarrow {
          CopyText(id: "app.title", fallback: "Context", bold: true, opticalCapTrim: true)
            .padding(.horizontal, isNarrow ? 8 : 12)
            .frame(height: 36)

          Divider().frame(height: 18)
        }

        Button {
          tooltipCoordinator?.dismiss()
          session.isBoardSwitcherOpen = true
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "square.stack")
              .font(.body.weight(.medium))
            if !isNarrow {
              ClampedWidthLayout(maxWidth: 140) {
                Text(session.currentBoardTitle)
                  .font(.subheadline.weight(.medium))
                  .opticalCapTrim(textStyle: .subheadline, weight: .medium)
                  .lineLimit(1)
                  .truncationMode(.tail)
              }
            }
          }
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: session.isBoardSwitcherOpen,
            horizontalPadding: isNarrow ? 0 : 10,
            minWidth: 36
          )
        )
        .accessibilityLabel(review?.entry(id: "boards.switcher_button")?.template ?? "Boards")
        .accessibilityIdentifier("topbar-boards")
        .canvasHoverTooltip(
          id: "topbar.boards",
          label: session.currentBoardTitle,
          placement: .bottomLeading
        )

        Divider().frame(height: 18)

        Button {
          tooltipCoordinator?.dismiss()
          bridge.isPaletteOpen = true
        } label: {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: bridge.isPaletteOpen,
            horizontalPadding: 0,
            minWidth: 36
          )
        )
        .accessibilityLabel("Command Palette")
        .accessibilityIdentifier("topbar-palette")
        .canvasHoverTooltip(
          id: "topbar.palette",
          label: "Command Palette",
          shortcut: "⌘K",
          placement: .bottomLeading
        )

        Divider().frame(height: 18)

        HStack(spacing: 6) {
          Circle()
            .fill(bridge.syncStatus == .online ? Color.green : Color.secondary.opacity(0.4))
            .frame(width: 7, height: 7)
          if !isCompactSync {
            CopyText(
              id: "status.sync",
              fallback: syncFallback,
              variant: syncVariant,
              textStyle: .subheadline,
              opticalCapTrim: true,
              exposeAccessibilityIdentifier: false
            )
            .foregroundStyle(.secondary)
            .lineLimit(1)
          }
        }
        .padding(.horizontal, isCompactSync ? 8 : 10)
        .frame(height: 36)
        .accessibilityLabel(resolvedSyncLabel)
        .accessibilityIdentifier("topbar-sync-status")
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureLeading?(width)
      }

      Spacer(minLength: 8)

      FloatingBar {
        if !bridge.remotePeers.isEmpty && !isUltraNarrow {
          PresenceAvatarsView(peers: bridge.remotePeers, compact: isNarrow)
          Divider().frame(height: 18)
        }

        Button {
          tooltipCoordinator?.dismiss()
          bridge.undo()
        } label: {
          Image(systemName: "arrow.uturn.backward")
            .font(.body.weight(.medium))
        }
        .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
        .disabled(!bridge.canUndo)
        .opacity(bridge.canUndo ? 1.0 : 0.38)
        .keyboardShortcut("z", modifiers: .command)
        .accessibilityLabel("Undo")
        .accessibilityIdentifier("topbar-undo")
        .canvasHoverTooltip(
          id: "topbar.undo",
          label: "Undo",
          shortcut: "⌘Z",
          placement: .bottom,
          enabled: bridge.canUndo
        )

        Button {
          tooltipCoordinator?.dismiss()
          bridge.redo()
        } label: {
          Image(systemName: "arrow.uturn.forward")
            .font(.body.weight(.medium))
        }
        .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
        .disabled(!bridge.canRedo)
        .opacity(bridge.canRedo ? 1.0 : 0.38)
        .keyboardShortcut("z", modifiers: [.command, .shift])
        .accessibilityLabel("Redo")
        .accessibilityIdentifier("topbar-redo")
        .canvasHoverTooltip(
          id: "topbar.redo",
          label: "Redo",
          shortcut: "⇧⌘Z",
          placement: .bottom,
          enabled: bridge.canRedo
        )

        Divider().frame(height: 18)

        Button {
          tooltipCoordinator?.dismiss()
          bridge.resetCamera()
        } label: {
          CopyText(
            id: "toolbar.zoom_label",
            fallback: "\(bridge.zoomPercent)%",
            params: ["percent": "\(bridge.zoomPercent)"],
            textStyle: .subheadline,
            monospacedDigits: true,
            opticalCapTrim: true,
            exposeAccessibilityIdentifier: false
          )
          .foregroundStyle(.secondary)
          .frame(minWidth: isUltraNarrow ? 44 : 56, minHeight: 36)
          .padding(.horizontal, isUltraNarrow ? 4 : 6)
          .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(NativeTapButtonStyle())
        .keyboardShortcut("0", modifiers: .command)
        .accessibilityLabel("Zoom \(bridge.zoomPercent) percent, tap to reset")
        .accessibilityIdentifier("topbar-zoom")
        .canvasHoverTooltip(
          id: "topbar.zoom",
          label: "Reset zoom",
          shortcut: "⌘0",
          placement: .bottomTrailing
        )
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureTrailing?(width)
      }
    }
  }
}

private struct DockToolButton: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let systemImage: String
  let copyId: String
  let fallback: String
  let shortcut: String
  let tooltipPlacement: CanvasTooltipPlacement
  var active = false
  var tooltipEnabled = true
  let action: () -> Void

  private var showCopyLabel: Bool {
    review?.reviewMode ?? false
  }

  private var resolvedLabel: String {
    review?.entry(id: copyId)?.template ?? fallback
  }

  var body: some View {
    Button {
      tooltipCoordinator?.dismiss()
      action()
    } label: {
      if showCopyLabel {
        HStack(spacing: 6) {
          Image(systemName: systemImage)
            .font(.body.weight(.medium))
          CopyText(
            id: copyId,
            fallback: fallback,
            textStyle: .subheadline,
            opticalCapTrim: true,
            exposeAccessibilityIdentifier: false
          )
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
        }
      } else {
        Image(systemName: systemImage)
          .font(.body.weight(.medium))
      }
    }
    .buttonStyle(
      ConcentricBarButtonStyle(
        active: active,
        horizontalPadding: showCopyLabel ? 10 : 0,
        minWidth: 40
      )
    )
    .accessibilityLabel(resolvedLabel)
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityRemoveTraits(active ? [] : .isSelected)
    .accessibilityIdentifier("copy:\(copyId)")
    .canvasHoverTooltip(
      id: copyId,
      label: resolvedLabel,
      shortcut: shortcut,
      placement: tooltipPlacement,
      enabled: tooltipEnabled && !showCopyLabel
    )
  }
}

private struct DockToolSpec: Identifiable {
  let id: String
  let mode: CanvasToolMode
  let systemImage: String
  let fallback: String
  let shortcut: String
}

/// Dockable floating tool dock supporting all four screen edges with automatic orientation flip,
/// touch/Pencil-friendly hit targets, and axis-aware scroll fallback for narrow Split View widths.
struct CanvasToolDockView: View {
  let bridge: CanvasEngineBridge
  let viewportSize: CGSize
  let dock: DockInteraction

  @GestureState private var isGestureActive = false
  @State private var measuredHorizontalToolsWidth: CGFloat = 392
  @State private var measuredVerticalToolsHeight: CGFloat = 356

  private static let toolSpecs: [DockToolSpec] = [
    DockToolSpec(id: "toolbar.tool_select", mode: .select, systemImage: "cursorarrow", fallback: "Select", shortcut: "V"),
    DockToolSpec(id: "toolbar.tool_lasso", mode: .lasso, systemImage: "lasso", fallback: "Lasso", shortcut: "L"),
    DockToolSpec(id: "toolbar.tool_hand", mode: .hand, systemImage: "hand.raised", fallback: "Hand", shortcut: "H"),
    DockToolSpec(id: "toolbar.tool_text", mode: .text, systemImage: "textformat", fallback: "Text", shortcut: "T"),
    DockToolSpec(id: "toolbar.tool_card", mode: .card, systemImage: "note.text", fallback: "Card", shortcut: "S"),
    DockToolSpec(id: "toolbar.tool_section", mode: .section, systemImage: "rectangle.dashed", fallback: "Section", shortcut: "⇧S"),
    DockToolSpec(id: "toolbar.tool_connector", mode: .connector, systemImage: "arrow.turn.down.right", fallback: "Connect", shortcut: "A"),
    DockToolSpec(id: "toolbar.tool_ink", mode: .ink, systemImage: "pencil.tip", fallback: "Ink", shortcut: "P"),
    DockToolSpec(id: "toolbar.tool_eraser", mode: .eraser, systemImage: "eraser", fallback: "Erase", shortcut: "E"),
  ]

  private var isVertical: Bool {
    dock.edge.isVertical
  }

  private var maxToolsSpan: CGFloat {
    let maxSpan = ToolbarDockGeometry.maxDockSpan(for: dock.edge, in: viewportSize)
    // 8pt FloatingBar padding + 18pt DockGrabHandle + 4pt stack spacing
    let chromeOverhead: CGFloat = 30
    let axisMax = isVertical ? maxSpan.height : maxSpan.width
    return max(80, axisMax - chromeOverhead)
  }

  private var needsScroll: Bool {
    let measured = isVertical ? measuredVerticalToolsHeight : measuredHorizontalToolsWidth
    return measured > maxToolsSpan + 0.5
  }

  var body: some View {
    FloatingBar(axis: dock.edge.axis) {
      DockGrabHandle(
        edge: dock.edge,
        isDragging: dock.isDragging,
        onSelectEdge: { dock.onEvent(.selectEdge($0)) }
      )
      .gesture(dockDragGesture(minimumDistance: 4))

      toolsContainer
    }
    .onChange(of: isGestureActive) { _, active in
      if !active && dock.isDragging {
        dock.onEvent(.cancelled)
      }
    }
  }

  @ViewBuilder
  private var toolsContainer: some View {
    if needsScroll {
      ScrollView(isVertical ? .vertical : .horizontal, showsIndicators: false) {
        toolsContent
      }
      .id(isVertical)
      .scrollBounceBehavior(.basedOnSize)
      .frame(
        width: isVertical ? nil : maxToolsSpan,
        height: isVertical ? maxToolsSpan : nil
      )
      .fixedSize(horizontal: isVertical, vertical: !isVertical)
    } else {
      toolsContent
    }
  }

  private var toolsContent: some View {
    let layout = isVertical
      ? AnyLayout(VStackLayout(spacing: 4))
      : AnyLayout(HStackLayout(spacing: 4))
    let tooltipSide = dock.edge.tooltipPlacement

    return layout {
      ForEach(Self.toolSpecs) { spec in
        DockToolButton(
          systemImage: spec.systemImage,
          copyId: spec.id,
          fallback: spec.fallback,
          shortcut: spec.shortcut,
          tooltipPlacement: tooltipSide,
          active: bridge.toolMode == spec.mode,
          tooltipEnabled: !dock.isDragging
        ) {
          guard !dock.isTapSuppressed() else { return }
          bridge.setToolMode(spec.mode)
        }
      }
    }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
      guard newSize.width > 10, newSize.height > 10 else { return }
      if isVertical {
        guard newSize.height >= newSize.width else { return }
        measuredVerticalToolsHeight = newSize.height
      } else {
        guard newSize.width >= newSize.height else { return }
        measuredHorizontalToolsWidth = newSize.width
      }
    }
  }

  private func dockDragGesture(minimumDistance: CGFloat) -> some Gesture {
    DragGesture(
      minimumDistance: minimumDistance,
      coordinateSpace: .named(ToolbarDockGeometry.coordinateSpaceName)
    )
    .updating($isGestureActive) { _, active, _ in
      active = true
    }
    .onChanged { value in
      dock.onEvent(.changed(value))
    }
    .onEnded { value in
      dock.onEvent(.ended(value))
    }
  }
}
