import SwiftUI

/// Complete floating chrome overlay: top bar, contextual tool/selection bars, utility pills,
/// live edge-snap ghost preview, and the persistent draggable `CanvasToolDockView`.
struct CanvasChromeOverlay: View {
  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  @AppStorage("canvas.toolbarDockEdge") private var dockEdge: ToolbarDockEdge = .bottom
  @State private var isDragging = false
  @State private var dragOffset: CGSize = .zero
  @State private var previewEdge: ToolbarDockEdge?
  @State private var measuredDockSize: CGSize = .zero
  @State private var measuredHorizontalWidth: CGFloat = 432
  @State private var topLeadingWidth: CGFloat = 210
  @State private var topTrailingWidth: CGFloat = 170
  @State private var suppressTapsUntil: Date = .distantPast

  private var isWideBottomRow: Bool {
    viewportSize.width >= 760
  }

  private var topFitsInline: Bool {
    ToolbarDockGeometry.topDockFitsInline(
      viewportWidth: viewportSize.width,
      dockWidth: measuredHorizontalWidth,
      leadingBarWidth: topLeadingWidth,
      trailingBarWidth: topTrailingWidth
    )
  }

  var body: some View {
    ZStack {
      staticChromeLayer

      if isDragging, let target = previewEdge {
        ToolbarDockGhostView(
          edge: target,
          size: ToolbarDockGeometry.ghostSize(
            for: target,
            currentEdge: dockEdge,
            measuredDock: measuredDockSize,
            viewport: viewportSize
          ),
          topFitsInline: topFitsInline
        )
        .animation(.spring(response: 0.24, dampingFraction: 0.84), value: target)
      }

      dockLayer
    }
    .coordinateSpace(name: ToolbarDockGeometry.coordinateSpaceName)
    .sensoryFeedback(.selection, trigger: previewEdge)
    .sensoryFeedback(.impact(weight: .light), trigger: dockEdge)
  }

  private var staticChromeLayer: some View {
    VStack(spacing: 8) {
      CanvasTopBarView(
        bridge: bridge,
        viewportWidth: viewportSize.width,
        isTopDocked: dockEdge == .top || previewEdge == .top,
        onMeasureLeading: { topLeadingWidth = $0 },
        onMeasureTrailing: { topTrailingWidth = $0 }
      )
      .padding(.horizontal, 16)
      .padding(.top, 12)

      Spacer(minLength: 0)

      bottomChromeStack
        .padding(.bottom, 12)
    }
  }

  private var bottomChromeStack: some View {
    let contextualInsets = ToolbarDockGeometry.contextualBarPadding(for: dockEdge)
    return VStack(spacing: 8) {
      if bridge.toolMode == .ink || bridge.toolMode == .eraser {
        ToolConfigBar(bridge: bridge)
          .padding(contextualInsets)
      }

      if !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil {
        selectionBar
          .padding(contextualInsets)
      }

      bottomUtilityRow
    }
  }

  @ViewBuilder
  private var bottomUtilityRow: some View {
    if isWideBottomRow {
      ZStack {
        #if DEBUG
          HStack {
            debugPerfPill
            Spacer()
          }
        #endif

        Color.clear
          .frame(height: 44)
          .allowsHitTesting(false)

        HStack {
          Spacer()
          ReviewFloatingTrigger(viewportSize: viewportSize, compact: viewportSize.width < 980)
        }
      }
      .padding(.horizontal, 16)
    } else {
      VStack(spacing: 8) {
        HStack {
          Spacer()
          ReviewFloatingTrigger(viewportSize: viewportSize, compact: true)
        }
        if dockEdge == .bottom {
          Color.clear
            .frame(height: 44)
            .allowsHitTesting(false)
        }
      }
      .padding(.horizontal, 12)
    }
  }

  private var dockLayer: some View {
    ZStack(alignment: dockEdge.alignment) {
      Color.clear
        .allowsHitTesting(false)

      CanvasToolDockView(
        bridge: bridge,
        viewportSize: viewportSize,
        dock: DockInteraction(
          edge: dockEdge,
          isDragging: isDragging,
          isTapSuppressed: { Date() < suppressTapsUntil },
          onEvent: { handleDockEvent($0) }
        )
      )
      .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
        if !isDragging {
          measuredDockSize = newSize
          if !dockEdge.isVertical && newSize.width > 60 {
            measuredHorizontalWidth = newSize.width
          }
        }
      }
      .padding(ToolbarDockGeometry.dockInsets(for: dockEdge, topFitsInline: topFitsInline))
      .offset(dragOffset)
      .scaleEffect(isDragging ? 1.03 : 1.0)
      .shadow(
        color: .black.opacity(isDragging ? 0.16 : 0),
        radius: isDragging ? 14 : 0,
        y: isDragging ? 6 : 0
      )
      .animation(.spring(response: 0.22, dampingFraction: 0.82), value: isDragging)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func handleDockEvent(_ event: DockDragEvent) {
    switch event {
    case .changed(let value):
      if !isDragging {
        isDragging = true
      }
      dragOffset = value.translation
      let nearest = ToolbarDockGeometry.nearestEdge(for: value.location, in: viewportSize)
      if previewEdge != nearest {
        withAnimation(.spring(response: 0.22, dampingFraction: 0.85)) {
          previewEdge = nearest
        }
      }
    case .ended(let value):
      let target = previewEdge ?? ToolbarDockGeometry.nearestEdge(for: value.location, in: viewportSize)
      suppressTapsUntil = Date().addingTimeInterval(0.15)
      snapTo(target)
    case .cancelled:
      withAnimation(.spring(response: 0.3, dampingFraction: 0.84)) {
        dragOffset = .zero
        isDragging = false
        previewEdge = nil
      }
    case .selectEdge(let edge):
      snapTo(edge)
    }
  }

  private func snapTo(_ edge: ToolbarDockEdge) {
    withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) {
      dockEdge = edge
      dragOffset = .zero
      isDragging = false
      previewEdge = nil
    }
  }

  private var selectionBar: some View {
    SelectionBarView(
      hasSelection: !bridge.selectionOverlay.selected_ids.isEmpty,
      isEditing: bridge.editSession != nil,
      canGroup: bridge.selectionOverlay.can_group,
      canUngroup: bridge.selectionOverlay.can_ungroup,
      textStyle: bridge.editSession?.style ?? bridge.selectionOverlay.active_text_style,
      inkStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_ink_style : nil,
      sectionStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_section_style : nil,
      connectorStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_connector_style : nil,
      colors: bridge.colors,
      onSetFont: { bridge.setSelectionFont($0) },
      onSetAlign: { bridge.setSelectionAlign($0) },
      onAdjustSize: { bridge.adjustSelectionFontSize($0) },
      onToggleChrome: { bridge.toggleSelectionChrome() },
      onSetInkColor: { bridge.setSelectionInkColor($0) },
      onAdjustInkWidth: { bridge.adjustSelectionInkWidth($0) },
      onSetSectionFill: { bridge.setSelectionSectionFill($0) },
      onSetConnectorColor: { bridge.setSelectionConnectorColor($0) },
      onAdjustConnectorWidth: { bridge.adjustSelectionConnectorWidth($0) },
      onCycleConnectorCaps: { bridge.cycleSelectionConnectorCaps() },
      onRunAction: { actionId in
        bridge.runAction(
          id: actionId,
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
        )
      }
    )
  }

  #if DEBUG
    private var debugPerfPill: some View {
      FloatingBar {
        HStack(spacing: 8) {
          if bridge.isIdle {
            Text("idle")
              .foregroundStyle(.secondary)
          } else {
            Text("\(bridge.fps) fps")
            Text(String(format: "%.2f ms", bridge.rustPrepMs))
              .foregroundStyle(.secondary)
          }
        }
        .font(.footnote.weight(.medium).monospacedDigit())
        .padding(.horizontal, 10)
        .frame(height: 36)
      }
    }
  #endif
}
