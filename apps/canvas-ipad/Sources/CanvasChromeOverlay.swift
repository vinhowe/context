import SwiftUI

/// Complete floating chrome overlay: top bar, contextual tool/selection bars, utility pills,
/// and the live magnetic edge-snapping `CanvasToolDockView`.
struct CanvasChromeOverlay: View {
  let bridge: CanvasEngineBridge
  let session: BoardSessionController
  let viewportSize: CGSize
  var mediaImport: MediaImportCoordinator? = nil

  @AppStorage("canvas.toolbarDockEdge") private var dockEdge: ToolbarDockEdge = .bottom
  @State private var isDragging = false
  @State private var liveDragEdge: ToolbarDockEdge?
  @State private var rubberBandAnchor: CGPoint?
  @State private var dragRubberOffset: CGSize = .zero
  @State private var hasSwitchedEdgeInDrag = false
  @State private var measuredHorizontalSize = CGSize(width: 556, height: 58)
  @State private var measuredConfigCrossAxis: CGFloat = ToolbarDockGeometry.defaultConfigThickness
  @State private var topLeadingWidth: CGFloat = 210
  @State private var topTrailingWidth: CGFloat = 170
  @State private var bottomLeadingWidth: CGFloat = 64
  @State private var bottomTrailingWidth: CGFloat = 220
  @State private var suppressTapsUntil: Date = .distantPast
  @State private var tooltipCoordinator = CanvasTooltipCoordinator()

  private var activeEdge: ToolbarDockEdge {
    liveDragEdge ?? dockEdge
  }

  private var showToolConfig: Bool {
    bridge.editSession == nil && (bridge.toolMode.isInkLike || bridge.toolMode == .eraser)
  }

  private var activeDockThickness: CGFloat {
    ToolbarDockGeometry.dockThickness(for: activeEdge, in: viewportSize)
  }

  private var effectiveConfigThickness: CGFloat {
    max(ToolbarDockGeometry.defaultConfigThickness, measuredConfigCrossAxis)
  }

  private var hasValidViewport: Bool {
    viewportSize.width > 0 && viewportSize.height > 0
  }

  private var bottomFitsInline: Bool {
    guard activeEdge == .bottom else { return true }
    return ToolbarDockGeometry.bottomDockFitsInline(
      viewportWidth: viewportSize.width,
      dockWidth: measuredHorizontalSize.width,
      leadingBarWidth: bottomLeadingWidth,
      trailingBarWidth: bottomTrailingWidth
    )
  }

  private var topFitsInline: Bool {
    ToolbarDockGeometry.topDockFitsInline(
      viewportWidth: viewportSize.width,
      dockWidth: measuredHorizontalSize.width,
      leadingBarWidth: topLeadingWidth,
      trailingBarWidth: topTrailingWidth
    )
  }

  private var contextualInsets: EdgeInsets {
    ToolbarDockGeometry.contextualBarPadding(
      for: activeEdge,
      hasToolConfig: showToolConfig,
      dockThickness: activeDockThickness,
      configThickness: effectiveConfigThickness
    )
  }

  var body: some View {
    ZStack {
      if hasValidViewport && !bridge.isUiHidden {
        staticChromeLayer

        if showToolConfig {
          toolConfigLayer
        }

        dockLayer

        CanvasHoverTooltipOverlay(viewportSize: viewportSize)
      }
    }
    .surfacePodShadowPlane()
    .frame(width: viewportSize.width, height: viewportSize.height)
    .coordinateSpace(name: ToolbarDockGeometry.coordinateSpaceName)
    .environment(tooltipCoordinator)
    .sensoryFeedback(.selection, trigger: activeEdge)
  }

  private var isShortViewport: Bool {
    viewportSize.height < 480
  }

  private var staticChromeLayer: some View {
    let topExtraPadding = ToolbarDockGeometry.topSecondaryChromePadding(
      for: activeEdge,
      topFitsInline: topFitsInline,
      hasToolConfig: showToolConfig,
      dockThickness: activeDockThickness,
      configThickness: effectiveConfigThickness,
      isShortViewport: isShortViewport
    )
    let horizontalEdgePad: CGFloat = viewportSize.width < 440 ? 12 : 16
    return VStack(spacing: isShortViewport ? 6 : 8) {
      CanvasTopBarView(
        bridge: bridge,
        session: session,
        viewportWidth: viewportSize.width,
        isTopDocked: activeEdge == .top,
        onMeasureLeading: { width in
          if isDragging {
            withAnimation(.interactiveSpring(response: 0.26, dampingFraction: 0.86)) {
              topLeadingWidth = width
            }
          } else {
            topLeadingWidth = width
          }
        },
        onMeasureTrailing: { width in
          if isDragging {
            withAnimation(.interactiveSpring(response: 0.26, dampingFraction: 0.86)) {
              topTrailingWidth = width
            }
          } else {
            topTrailingWidth = width
          }
        }
      )
      .padding(.horizontal, horizontalEdgePad)
      .padding(.top, isShortViewport ? 8 : 12)

      if viewportSize.width >= 420 {
        HStack {
          Spacer(minLength: 0)
          PerfHudPillView(bridge: bridge, session: session)
        }
        .padding(.leading, horizontalEdgePad)
        .padding(.trailing, activeEdge == .right ? contextualInsets.trailing : horizontalEdgePad)
        .padding(.top, topExtraPadding)
      }

      BoardStatusBannersView(session: session, mediaImport: mediaImport)
        .padding(.top, viewportSize.width < 420 ? topExtraPadding : 0)

      Spacer(minLength: 0)

      bottomChromeStack
        .padding(.bottom, isShortViewport ? 8 : 12)
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
  }

  private var bottomChromeStack: some View {
    let insets = contextualInsets
    let showSelectionBar = !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil
    return VStack(spacing: 8) {
      if let agentTurn = bridge.activeAgentTurn {
        HStack(spacing: 8) {
          ContextIcon(.cpu, size: 15)
            .foregroundStyle(Color.accentColor)
          CopyText(
            id: "agent.turn_committed",
            fallback: "Agent updated board (\(agentTurn.opCount))",
            params: ["count": "\(agentTurn.opCount)"],
            textStyle: .subheadline,
            bold: true,
            exposeAccessibilityIdentifier: false
          )
          .lineLimit(1)
          Button {
            bridge.undoActiveAgentTurn()
          } label: {
            HStack(spacing: 4) {
              ContextIcon(.rotateCcw, size: 12, strokeWidth: 2.25)
              CopyText(
                id: "agent.turn_undo_button",
                fallback: "Undo",
                textStyle: .footnote,
                bold: true,
                exposeAccessibilityIdentifier: false
              )
            }
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
          }
          .buttonStyle(NativeTapButtonStyle())
          .disabled(agentTurn.undoing)
          .accessibilityIdentifier("agent-turn-undo")
          Button {
            bridge.dismissAgentTurn()
          } label: {
            ContextIcon(.x, size: 12, strokeWidth: 2.25)
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss agent update banner")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .surfacePod(cornerRadius: DesignTokens.radiusPod)
        .padding(insets)
        .accessibilityIdentifier("agent-turn-banner")
      }

      CanvasToastOverlay(controller: bridge.toastController)
        .padding(insets)

      if bridge.isContentOffscreen && bridge.editSession == nil {
        CanvasBackToContentPillView(bridge: bridge)
          .padding(insets)
      }

      if showSelectionBar {
        selectionBar
          .padding(insets)
      }

      if activeEdge == .bottom && showToolConfig {
        Color.clear
          .frame(height: effectiveConfigThickness + (isShortViewport ? 4 : 0))
          .allowsHitTesting(false)
      }

      bottomUtilityRow
    }
    .frame(maxWidth: viewportSize.width)
  }

  private var bottomLeadingUtilities: some View {
    CanvasZoomPillView(bridge: bridge)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        let nextWidth = width > 1 ? width : 0
        guard abs(bottomLeadingWidth - nextWidth) > 0.5 else { return }
        bottomLeadingWidth = nextWidth
      }
  }

  private var bottomTrailingUtilities: some View {
    ReviewFloatingTrigger(viewportSize: viewportSize, compact: viewportSize.width < 980)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        guard width > 10, abs(bottomTrailingWidth - width) > 0.5 else { return }
        bottomTrailingWidth = width
      }
  }

  @ViewBuilder
  private var bottomUtilityRow: some View {
    if bottomFitsInline {
      ZStack(alignment: .bottom) {
        HStack(alignment: .bottom) {
          bottomLeadingUtilities
          Spacer()
          bottomTrailingUtilities
        }
        Color.clear.frame(height: max(44, measuredHorizontalSize.height)).allowsHitTesting(false)
      }
      .padding(.horizontal, 16)
    } else {
      VStack(spacing: 8) {
        HStack(alignment: .bottom, spacing: 8) {
          bottomLeadingUtilities
          Spacer(minLength: 8)
          bottomTrailingUtilities
        }
        if activeEdge == .bottom {
          Color.clear.frame(height: max(44, measuredHorizontalSize.height)).allowsHitTesting(false)
        }
      }
      .padding(.horizontal, 16)
    }
  }

  private var toolConfigLayer: some View {
    let configInsets = ToolbarDockGeometry.toolConfigPadding(
      for: activeEdge,
      dockThickness: activeDockThickness,
      topFitsInline: topFitsInline,
      bottomFitsInline: bottomFitsInline
    )
    return ToolConfigBar(bridge: bridge, edge: activeEdge, isDragging: isDragging)
      .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
        let newCross = activeEdge.isVertical ? newSize.width : newSize.height
        guard hasValidViewport, !isDragging,
          newCross >= ToolbarDockGeometry.defaultConfigThickness - 1,
          newCross < 140,
          abs(measuredConfigCrossAxis - newCross) > 0.5
        else { return }
        measuredConfigCrossAxis = newCross
      }
      .opacity(isDragging ? 0.82 : 1.0)
      .allowsHitTesting(!isDragging)
      .offset(dragRubberOffset)
      .animation(.spring(response: 0.22, dampingFraction: 0.84), value: isDragging)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: activeEdge.dockAlignment)
      .padding(configInsets)
  }

  private var dockLayer: some View {
    CanvasToolDockView(
      bridge: bridge, viewportSize: viewportSize, mediaImport: mediaImport,
      dock: DockInteraction(
        edge: activeEdge,
        isDragging: isDragging,
        isTapSuppressed: { Date() < suppressTapsUntil },
        onEvent: { handleDockEvent($0) }
      )
    )
    .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
      guard hasValidViewport, !isDragging, !activeEdge.isVertical,
        newSize.width > 20, newSize.height > 20, newSize.height < 100,
        abs(measuredHorizontalSize.width - newSize.width) > 0.5
          || abs(measuredHorizontalSize.height - newSize.height) > 0.5
      else { return }
      measuredHorizontalSize = newSize
    }
    .scaleEffect(isDragging ? 1.025 : 1.0)
    .shadow(
      color: .black.opacity(isDragging ? 0.16 : 0),
      radius: isDragging ? 14 : 0,
      y: isDragging ? 6 : 0
    )
    .offset(dragRubberOffset)
    .animation(.spring(response: 0.22, dampingFraction: 0.84), value: isDragging)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: activeEdge.dockAlignment)
    .padding(ToolbarDockGeometry.dockPadding(for: activeEdge, topFitsInline: topFitsInline))
  }

  private func handleDockEvent(_ event: DockDragEvent) {
    switch event {
    case .changed(let value):
      if !isDragging {
        tooltipCoordinator.dismiss()
        isDragging = true
        liveDragEdge = dockEdge
        rubberBandAnchor = value.startLocation
        hasSwitchedEdgeInDrag = false
      }

      let currentEdge = activeEdge
      let travel = hypot(value.translation.width, value.translation.height)
      let canSwitch = hasSwitchedEdgeInDrag || travel >= ToolbarDockGeometry.minimumSwitchTravel
      let nextEdge = canSwitch
        ? ToolbarDockGeometry.liveSnapEdge(
          for: value.location,
          currentEdge: currentEdge,
          in: viewportSize
        )
        : currentEdge

      if nextEdge != currentEdge {
        hasSwitchedEdgeInDrag = true
        rubberBandAnchor = value.location
        withAnimation(.interactiveSpring(response: 0.30, dampingFraction: 0.84)) {
          liveDragEdge = nextEdge
          dragRubberOffset = .zero
        }
      } else {
        let anchor = rubberBandAnchor ?? value.startLocation
        let delta = CGSize(
          width: value.location.x - anchor.x,
          height: value.location.y - anchor.y
        )
        let targetOffset = ToolbarDockGeometry.rubberBandOffset(for: delta, dockedAt: currentEdge)
        withAnimation(.interactiveSpring(response: 0.12, dampingFraction: 0.88)) {
          dragRubberOffset = targetOffset
        }
      }

    case .ended(let value):
      let target = ToolbarDockGeometry.releaseEdge(
        for: value.location,
        velocity: value.velocity,
        currentEdge: activeEdge,
        in: viewportSize
      )
      suppressTapsUntil = Date().addingTimeInterval(0.15)
      finishDrag(snappingTo: target)

    case .cancelled:
      finishDrag(snappingTo: dockEdge)

    case .selectEdge(let edge):
      tooltipCoordinator.dismiss()
      finishDrag(snappingTo: edge)
    }
  }

  private func finishDrag(snappingTo edge: ToolbarDockEdge) {
    rubberBandAnchor = nil
    hasSwitchedEdgeInDrag = false
    withAnimation(.interactiveSpring(response: 0.30, dampingFraction: 0.84)) {
      dockEdge = edge
      liveDragEdge = nil
      dragRubberOffset = .zero
      isDragging = false
    }
  }

  private var selectionBar: some View {
    let insets = contextualInsets
    let availableBarWidth = max(120, viewportSize.width - insets.leading - insets.trailing)
    let inlineEditing = bridge.isInlineTextEditing
    let hasMediaSelection = bridge.selectionOverlay.context_actions.contains {
      $0.id == "arrange.toggle_lock"
    }
    let hasAspectLockSelection = bridge.selectionOverlay.context_actions.contains {
      $0.id == "arrange.toggle_aspect_lock"
    }
    let hasUnlockedSelection = bridge.selectionOverlay.context_actions.contains {
      $0.id == "edit.delete_selection"
    }
    return SelectionBarView(
      hasSelection: !bridge.selectionOverlay.selected_ids.isEmpty,
      selectedCount: bridge.selectionOverlay.selected_ids.count,
      isEditing: inlineEditing,
      canGroup: bridge.selectionOverlay.can_group,
      canUngroup: bridge.selectionOverlay.can_ungroup,
      hasMediaSelection: hasMediaSelection,
      activeMediaLock: bridge.activeMediaLock,
      hasAspectLockSelection: hasAspectLockSelection,
      activeAspectLock: bridge.activeAspectLock,
      hasUnlockedSelection: hasUnlockedSelection,
      maxWidth: availableBarWidth,
      textStyle: bridge.editSession.map { CanvasTextStyle(cardStyle: $0.style) }
        ?? bridge.selectionOverlay.active_text_style,
      cardStyle: inlineEditing ? nil : bridge.selectionOverlay.active_card_style,
      inkStyle: inlineEditing ? nil : bridge.selectionOverlay.active_ink_style,
      sectionStyle: inlineEditing ? nil : bridge.selectionOverlay.active_section_style,
      connectorStyle: inlineEditing ? nil : bridge.selectionOverlay.active_connector_style,
      mediaStyle: inlineEditing ? nil : bridge.selectionOverlay.active_media_style,
      linkUnfurlStyle: inlineEditing ? nil : bridge.selectionOverlay.active_link_unfurl_style,
      colors: bridge.colors,
      onSetFont: { bridge.setSelectionFont($0) },
      onSetAlign: { bridge.setSelectionAlign($0) },
      onSetVerticalAlign: { bridge.setSelectionVerticalAlign($0) },
      onSetTextSizing: { bridge.setSelectedTextSizing($0) },
      onSetTextSize: { bridge.setSelectedTextSize($0) },
      onAdjustSize: { bridge.adjustSelectionFontSize($0) },
      onSetCardFill: { bridge.setSelectionCardFill($0) },
      onSetCardShape: { bridge.setSelectionCardShape($0) },
      onSetCardStroke: { bridge.setSelectionCardStroke($0, width: $1) },
      onSetInkColor: { bridge.setSelectionInkColor($0) },
      onAdjustInkWidth: { bridge.adjustSelectionInkWidth($0) },
      onSetSectionFill: { bridge.setSelectionSectionFill($0) },
      onSetSectionHidden: { bridge.setSelectionSectionHidden($0) },
      onSetConnectorColor: { bridge.setSelectionConnectorColor($0) },
      onAdjustConnectorWidth: { bridge.adjustSelectionConnectorWidth($0) },
      onSetConnectorCaps: { bridge.setSelectionConnectorCaps(startCap: $0, endCap: $1) },
      onSetConnectorRouting: { bridge.setSelectionConnectorRouting($0) },
      onSetMediaFrame: { bridge.setSelectionMediaFrame($0) },
      onSetMediaCropping: { bridge.setMediaCropping($0) },
      onResetMediaCrop: { bridge.resetSelectionMediaCrop() },
      onSetLinkUnfurlSize: { bridge.setSelectionLinkUnfurlSize($0) },
      onEditConnectorLabel: {
        bridge.runAction(
          id: "connector.edit_label",
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
        )
      },
      onRunAction: { actionId in
        bridge.runAction(
          id: actionId,
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
        )
      }
    )
  }
}
