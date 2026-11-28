import SwiftUI

/// Tactile press feedback + opaque hit region for iPad touch & Apple Pencil.
struct ConcentricBarButtonStyle: ButtonStyle {
  let active: Bool
  var horizontalPadding: CGFloat = 12
  var minWidth: CGFloat = 0

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, horizontalPadding)
      .frame(minWidth: minWidth, minHeight: 36)
      .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
      .background(
        active
          ? Color.primary
          : (configuration.isPressed ? Color.primary.opacity(0.12) : Color.clear),
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .opacity(configuration.isPressed && active ? 0.85 : 1.0)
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
    )
    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
  }
}

/// Slim split top bar: brand/search/sync on top-left, undo/redo/zoom on top-right.
/// Stays compact and overflow-free across landscape, portrait, and Split View widths.
struct CanvasTopBarView: View {
  let bridge: CanvasEngineBridge
  let viewportWidth: CGFloat
  var isTopDocked: Bool = false
  var onMeasureLeading: ((CGFloat) -> Void)? = nil
  var onMeasureTrailing: ((CGFloat) -> Void)? = nil

  private var isNarrow: Bool {
    viewportWidth < 560
  }

  private var isCompactSync: Bool {
    isNarrow || (isTopDocked && viewportWidth < 960)
  }

  var body: some View {
    HStack(spacing: 8) {
      FloatingBar {
        CopyText(id: "app.title", fallback: "Canvas")
          .fontWeight(.semibold)
          .padding(.horizontal, isNarrow ? 8 : 12)
          .frame(height: 36)

        Divider().frame(height: 18)

        Button {
          bridge.isPaletteOpen = true
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
              .font(.body.weight(.medium))
            if bridge.hasHardwareKeyboard && !isCompactSync {
              Text("⌘K")
                .font(.footnote.weight(.medium).monospaced())
                .foregroundStyle(.secondary)
            }
          }
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: bridge.isPaletteOpen,
            horizontalPadding: bridge.hasHardwareKeyboard && !isCompactSync ? 10 : 0,
            minWidth: 36
          )
        )
        .accessibilityLabel("Command Palette")
        .help("Command Palette (⌘K)")

        Divider().frame(height: 18)

        HStack(spacing: 6) {
          Circle()
            .fill(bridge.syncStatus == .online ? Color.green : Color.secondary.opacity(0.4))
            .frame(width: 7, height: 7)
          if !isCompactSync {
            Text(bridge.syncStatus == .online ? "Synced" : "Offline")
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          if !bridge.remotePeers.isEmpty {
            Text("+\(bridge.remotePeers.count)")
              .font(.caption.weight(.medium).monospacedDigit())
              .padding(.horizontal, 6)
              .padding(.vertical, 2)
              .background(Color.primary.opacity(0.08), in: Capsule())
          }
        }
        .padding(.horizontal, isCompactSync ? 8 : 10)
        .frame(height: 36)
        .accessibilityLabel(bridge.syncStatus == .online ? "Synced" : "Offline")
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureLeading?(width)
      }

      Spacer(minLength: 8)

      FloatingBar {
        Button {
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
        .help("Undo (⌘Z)")

        Button {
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
        .help("Redo (⇧⌘Z)")

        Divider().frame(height: 18)

        Button {
          bridge.resetCamera()
        } label: {
          Text("\(bridge.zoomPercent)%")
            .font(.subheadline.weight(.medium).monospacedDigit())
            .foregroundStyle(.secondary)
            .frame(minWidth: 56, minHeight: 36)
            .padding(.horizontal, 6)
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .keyboardShortcut("0", modifiers: .command)
        .accessibilityLabel("Zoom \(bridge.zoomPercent) percent, tap to reset")
        .help("Reset zoom to 100% (⌘0)")
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureTrailing?(width)
      }
    }
  }
}

private struct DockToolButton: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let systemImage: String
  let copyId: String
  let fallback: String
  let shortcutHint: String?
  let tooltip: String
  var active = false
  var showKeyHint = false
  let action: () -> Void

  private var showCopyLabel: Bool {
    review?.reviewMode ?? false
  }

  var body: some View {
    Button(action: action) {
      ZStack(alignment: .bottomTrailing) {
        HStack(spacing: 6) {
          Image(systemName: systemImage)
            .font(.body.weight(.medium))
          if showCopyLabel {
            CopyText(id: copyId, fallback: fallback, textStyle: .subheadline)
          }
        }
        .frame(minWidth: showCopyLabel ? 0 : 40, minHeight: 36)

        if showKeyHint, !showCopyLabel, let hint = shortcutHint {
          Text(hint)
            .font(.system(size: 9, weight: .medium))
            .opacity(0.55)
            .padding(.trailing, 3)
            .padding(.bottom, 2)
        }
      }
    }
    .buttonStyle(
      ConcentricBarButtonStyle(
        active: active,
        horizontalPadding: showCopyLabel ? 10 : 0,
        minWidth: 40
      )
    )
    .accessibilityLabel(fallback)
    .accessibilityIdentifier("copy:\(copyId)")
    .help(tooltip)
  }
}

private struct DockToolSpec: Identifiable {
  let id: String
  let mode: CanvasToolMode
  let systemImage: String
  let fallback: String
  let shortcutHint: String?
  let tooltip: String
}

/// Dockable floating tool dock supporting all four screen edges with automatic orientation flip,
/// touch/Pencil-friendly hit targets, and axis-aware scroll fallback for narrow Split View widths.
struct CanvasToolDockView: View {
  let bridge: CanvasEngineBridge
  let viewportSize: CGSize
  let dock: DockInteraction

  @GestureState private var isGestureActive = false

  private static let toolSpecs: [DockToolSpec] = [
    DockToolSpec(id: "toolbar.tool_select", mode: .select, systemImage: "cursorarrow", fallback: "Select", shortcutHint: "V", tooltip: "Select (V)"),
    DockToolSpec(id: "toolbar.tool_lasso", mode: .lasso, systemImage: "lasso", fallback: "Lasso", shortcutHint: "L", tooltip: "Lasso (L)"),
    DockToolSpec(id: "toolbar.tool_hand", mode: .hand, systemImage: "hand.raised", fallback: "Hand", shortcutHint: "H", tooltip: "Hand / Pan (H)"),
    DockToolSpec(id: "toolbar.tool_text", mode: .text, systemImage: "textformat", fallback: "Text", shortcutHint: "T", tooltip: "Text (T)"),
    DockToolSpec(id: "toolbar.tool_section", mode: .section, systemImage: "rectangle.dashed", fallback: "Section", shortcutHint: nil, tooltip: "Section (Shift+S)"),
    DockToolSpec(id: "toolbar.tool_connector", mode: .connector, systemImage: "arrow.turn.down.right", fallback: "Connect", shortcutHint: "A", tooltip: "Connector (A)"),
    DockToolSpec(id: "toolbar.tool_ink", mode: .ink, systemImage: "pencil.tip", fallback: "Ink", shortcutHint: "P", tooltip: "Ink (P)"),
    DockToolSpec(id: "toolbar.tool_eraser", mode: .eraser, systemImage: "eraser", fallback: "Erase", shortcutHint: "E", tooltip: "Erase (E)"),
  ]

  private var isVertical: Bool {
    dock.edge.isVertical
  }

  var body: some View {
    FloatingBar(axis: dock.edge.axis) {
      DockGrabHandle(
        edge: dock.edge,
        isDragging: dock.isDragging,
        onSelectEdge: { dock.onEvent(.selectEdge($0)) }
      )
      .gesture(dockDragGesture(minimumDistance: 4))

      ViewThatFits(in: isVertical ? .vertical : .horizontal) {
        toolsContent
          .simultaneousGesture(dockDragGesture(minimumDistance: 14))
        ScrollView(isVertical ? .vertical : .horizontal, showsIndicators: false) {
          toolsContent
        }
      }
    }
    .onChange(of: isGestureActive) { _, active in
      if !active && dock.isDragging {
        dock.onEvent(.cancelled)
      }
    }
  }

  private var toolsContent: some View {
    let layout = isVertical
      ? AnyLayout(VStackLayout(spacing: 4))
      : AnyLayout(HStackLayout(spacing: 4))
    let showKeys = bridge.hasHardwareKeyboard

    return layout {
      ForEach(Self.toolSpecs) { spec in
        DockToolButton(
          systemImage: spec.systemImage,
          copyId: spec.id,
          fallback: spec.fallback,
          shortcutHint: spec.shortcutHint,
          tooltip: spec.tooltip,
          active: bridge.toolMode == spec.mode,
          showKeyHint: showKeys
        ) {
          guard !dock.isTapSuppressed() else { return }
          bridge.setToolMode(spec.mode)
        }
      }

      Rectangle()
        .fill(Color.primary.opacity(0.14))
        .frame(width: isVertical ? 18 : 1, height: isVertical ? 1 : 18)
        .padding(.horizontal, isVertical ? 0 : 2)
        .padding(.vertical, isVertical ? 2 : 0)
        .accessibilityHidden(true)

      DockToolButton(
        systemImage: "plus",
        copyId: "toolbar.add_card",
        fallback: "New Card",
        shortcutHint: "S",
        tooltip: "New Card (S)",
        showKeyHint: showKeys
      ) {
        guard !dock.isTapSuppressed() else { return }
        bridge.runAction(
          id: "board.create_card",
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
        )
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
