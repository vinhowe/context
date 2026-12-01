import SwiftUI

/// Complete floating chrome overlay: top bar, contextual tool/selection bars, utility pills,
/// and the live magnetic edge-snapping `CanvasToolDockView`.
struct CanvasChromeOverlay: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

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
  @State private var measuredHorizontalSize = CGSize(width: 431, height: 44)
  @State private var topLeadingWidth: CGFloat = 210
  @State private var topTrailingWidth: CGFloat = 170
  #if DEBUG
    @State private var bottomLeadingWidth: CGFloat = 120
  #else
    @State private var bottomLeadingWidth: CGFloat = 0
  #endif
  @State private var bottomTrailingWidth: CGFloat = 220
  @State private var suppressTapsUntil: Date = .distantPast
  @State private var tooltipCoordinator = CanvasTooltipCoordinator()

  private var activeEdge: ToolbarDockEdge {
    liveDragEdge ?? dockEdge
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

  private func dockAlignment(for edge: ToolbarDockEdge) -> Alignment {
    switch edge {
    case .bottom: .bottom
    case .top: .top
    case .left: .leading
    case .right: .trailing
    }
  }

  private func dockPadding(for edge: ToolbarDockEdge) -> EdgeInsets {
    let edgeMargin: CGFloat = 12
    switch edge {
    case .bottom:
      return EdgeInsets(top: 0, leading: edgeMargin, bottom: edgeMargin, trailing: edgeMargin)
    case .top:
      let topMargin = topFitsInline ? edgeMargin : ToolbarDockGeometry.topBarClearance
      return EdgeInsets(top: topMargin, leading: edgeMargin, bottom: 0, trailing: edgeMargin)
    case .left:
      return EdgeInsets(
        top: ToolbarDockGeometry.topBarClearance,
        leading: edgeMargin,
        bottom: ToolbarDockGeometry.bottomUtilityClearance,
        trailing: 0
      )
    case .right:
      return EdgeInsets(
        top: ToolbarDockGeometry.topBarClearance,
        leading: 0,
        bottom: ToolbarDockGeometry.bottomUtilityClearance,
        trailing: edgeMargin
      )
    }
  }

  var body: some View {
    ZStack {
      if hasValidViewport {
        staticChromeLayer

        dockLayer

        CanvasHoverTooltipOverlay(viewportSize: viewportSize)
      }
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
    .coordinateSpace(name: ToolbarDockGeometry.coordinateSpaceName)
    .environment(tooltipCoordinator)
    .sensoryFeedback(.selection, trigger: activeEdge)
  }

  private var isShortViewport: Bool {
    viewportSize.height < 480
  }

  private var staticChromeLayer: some View {
    VStack(spacing: isShortViewport ? 6 : 8) {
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
      .padding(.horizontal, viewportSize.width < 440 ? 12 : 16)
      .padding(.top, isShortViewport ? 8 : 12)

      if let noticeTitle = session.deletedNotice {
        HStack(spacing: 8) {
          Image(systemName: "info.circle")
            .font(.subheadline.weight(.medium))
            .foregroundStyle(.secondary)
          CopyText(
            id: "boards.deleted_notice",
            fallback: "Active board was deleted. Switched to {title}.",
            params: ["title": noticeTitle],
            textStyle: .subheadline
          )
          .lineLimit(2)
          Button {
            session.deletedNotice = nil
          } label: {
            Image(systemName: "xmark")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss notice")
          .accessibilityIdentifier("chrome-deleted-notice-dismiss")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        .padding(.horizontal, 16)
      }

      if let errorMsg = mediaImport?.importErrorMessage {
        HStack(spacing: 8) {
          Image(systemName: "exclamationmark.triangle")
            .font(.subheadline.weight(.medium))
            .foregroundStyle(.orange)
          Text(errorMsg)
            .font(.subheadline)
            .lineLimit(2)
          Button {
            mediaImport?.dismissError()
          } label: {
            Image(systemName: "xmark")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss import error")
          .accessibilityIdentifier("chrome-import-error-dismiss")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        .padding(.horizontal, 16)
      }

      Spacer(minLength: 0)

      bottomChromeStack
        .padding(.bottom, isShortViewport ? 8 : 12)
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
  }

  private var bottomChromeStack: some View {
    let contextualInsets = ToolbarDockGeometry.contextualBarPadding(for: activeEdge)
    let showToolConfig = bridge.editSession == nil && (bridge.toolMode == .ink || bridge.toolMode == .eraser)
    let showSelectionBar = !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil
    return VStack(spacing: 8) {
      if let agentTurn = bridge.activeAgentTurn {
        HStack(spacing: 8) {
          Image(systemName: "sparkles")
            .font(.subheadline.weight(.medium))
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
              Image(systemName: "arrow.uturn.backward")
                .font(.caption.weight(.semibold))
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
            Image(systemName: "xmark")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss agent update banner")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        .padding(contextualInsets)
        .accessibilityIdentifier("agent-turn-banner")
      }

      CanvasToastOverlay(controller: bridge.toastController)
        .padding(contextualInsets)

      if showToolConfig {
        ToolConfigBar(bridge: bridge)
          .padding(contextualInsets)
      }

      if showSelectionBar {
        selectionBar
          .padding(contextualInsets)
      }

      bottomUtilityRow
    }
    .frame(maxWidth: viewportSize.width)
  }

  #if DEBUG
    private var measuredDebugPerfPill: some View {
      debugPerfPill
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
          guard width > 10, abs(bottomLeadingWidth - width) > 0.5 else { return }
          bottomLeadingWidth = width
        }
    }
  #endif

  private var bottomTrailingUtilities: some View {
    HStack(spacing: 8) {
      if let mediaImport {
        importMediaMenu(mediaImport)
      }
      ReviewFloatingTrigger(viewportSize: viewportSize, compact: viewportSize.width < 980)
    }
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
      guard width > 10, abs(bottomTrailingWidth - width) > 0.5 else { return }
      bottomTrailingWidth = width
    }
  }

  @ViewBuilder
  private var bottomUtilityRow: some View {
    if bottomFitsInline {
      ZStack {
        #if DEBUG
          if viewportSize.width >= 420 {
            HStack {
              measuredDebugPerfPill
              Spacer()
            }
          }
        #endif

        Color.clear
          .frame(height: 44)
          .allowsHitTesting(false)

        HStack {
          Spacer()
          bottomTrailingUtilities
        }
      }
      .padding(.horizontal, 16)
    } else {
      VStack(spacing: 8) {
        HStack(spacing: 8) {
          #if DEBUG
            if viewportSize.width >= 420 {
              measuredDebugPerfPill
            }
          #endif
          Spacer(minLength: 8)
          bottomTrailingUtilities
        }
        if activeEdge == .bottom {
          Color.clear
            .frame(height: 44)
            .allowsHitTesting(false)
        }
      }
      .padding(.horizontal, 16)
    }
  }

  private var dockLayer: some View {
    CanvasToolDockView(
      bridge: bridge,
      viewportSize: viewportSize,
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
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: dockAlignment(for: activeEdge))
    .padding(dockPadding(for: activeEdge))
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

  private func importMediaMenu(_ mediaImport: MediaImportCoordinator) -> some View {
    FloatingBar {
      Menu {
        Button {
          mediaImport.isPhotosPickerPresented = true
        } label: {
          Label {
            CopyText(
              id: "media.import_photos",
              fallback: "Photos",
              exposeAccessibilityIdentifier: false
            )
          } icon: {
            Image(systemName: "photo.on.rectangle")
          }
        }
        .accessibilityIdentifier("media-import-photos")

        Button {
          mediaImport.isFileImporterPresented = true
        } label: {
          Label {
            CopyText(
              id: "media.import_files",
              fallback: "Files",
              exposeAccessibilityIdentifier: false
            )
          } icon: {
            Image(systemName: "folder")
          }
        }
        .accessibilityIdentifier("media-import-files")
      } label: {
        HStack(spacing: 6) {
          if mediaImport.isImporting {
            ProgressView()
              .controlSize(.small)
          } else {
            Image(systemName: "plus.rectangle.on.rectangle")
              .font(.body.weight(.medium))
          }
          if review?.reviewMode == true {
            CopyText(
              id: "media.import_button",
              fallback: "Import",
              textStyle: .subheadline,
              bold: true,
              exposeAccessibilityIdentifier: false
            )
          }
        }
        .padding(.horizontal, 10)
        .frame(minWidth: 36, minHeight: 36)
        .foregroundStyle(Color.primary)
        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
      .accessibilityLabel(review?.text(id: "media.import_button", fallback: "Import") ?? "Import")
      .accessibilityIdentifier("media-import-menu")
    }
  }

  private var selectionBar: some View {
    let contextualInsets = ToolbarDockGeometry.contextualBarPadding(for: activeEdge)
    let availableBarWidth = max(120, viewportSize.width - contextualInsets.leading - contextualInsets.trailing)
    let inlineEditing =
      bridge.editSession != nil || bridge.editingSectionId != nil || bridge.editingConnectorId != nil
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
      inkStyle: inlineEditing ? nil : bridge.selectionOverlay.active_ink_style,
      sectionStyle: inlineEditing ? nil : bridge.selectionOverlay.active_section_style,
      connectorStyle: inlineEditing ? nil : bridge.selectionOverlay.active_connector_style,
      colors: bridge.colors,
      onSetFont: { bridge.setSelectionFont($0) },
      onSetAlign: { bridge.setSelectionAlign($0) },
      onSetTextSizing: { bridge.setSelectedTextSizing($0) },
      onSetTextSize: { bridge.setSelectedTextSize($0) },
      onAdjustSize: { bridge.adjustSelectionFontSize($0) },
      onSetInkColor: { bridge.setSelectionInkColor($0) },
      onAdjustInkWidth: { bridge.adjustSelectionInkWidth($0) },
      onSetSectionFill: { bridge.setSelectionSectionFill($0) },
      onSetConnectorColor: { bridge.setSelectionConnectorColor($0) },
      onAdjustConnectorWidth: { bridge.adjustSelectionConnectorWidth($0) },
      onSetConnectorCaps: { bridge.setSelectionConnectorCaps(startCap: $0, endCap: $1) },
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
      .accessibilityIdentifier("debug-perf-pill")
    }
  #endif
}
