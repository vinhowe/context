import SwiftUI

private struct DockToolButton: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let spec: IslandPodToolSpec
  let tileSize: CGFloat
  let tooltipPlacement: CanvasTooltipPlacement
  let active: Bool
  let hovered: Bool
  let engine: Toolbar3DMetalEngine?
  var tooltipEnabled = true
  let onPressedChanged: @MainActor (Bool) -> Void
  let action: () -> Void

  private var showCopyLabel: Bool {
    review?.reviewMode ?? false
  }

  private var resolvedLabel: String {
    review?.entry(id: spec.id)?.template ?? spec.fallback
  }

  private var layerSidePt: CGFloat {
    Toolbar3DMetalEngine.layerSidePoints(for: tileSize)
  }

  var body: some View {
    Button {
      tooltipCoordinator?.dismiss()
      action()
    } label: {
      if showCopyLabel {
        HStack(spacing: 6) {
          ContextIcon(spec.icon, size: 17)
          CopyText(
            id: spec.id,
            fallback: spec.fallback,
            textStyle: .subheadline,
            opticalCapTrim: true,
            exposeAccessibilityIdentifier: false
          )
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
        }
      } else {
        // Fallback 2.5D icon is rendered ONLY when Metal failed to initialize.
        ContextIcon(spec.icon, size: 19)
          .opacity(engine != nil ? 0 : 1)
      }
    }
    .buttonStyle(
      IslandPodButtonStyle(
        active: active,
        hovered: hovered,
        tileSize: tileSize,
        showCopyLabel: showCopyLabel,
        onPressedChanged: onPressedChanged
      )
    )
    .overlay {
      if let engine, !showCopyLabel {
        Toolbar3DIconLayerView(engine: engine, iconIndex: spec.idx)
          .frame(width: layerSidePt, height: layerSidePt)
          .allowsHitTesting(false)
      }
    }
    .accessibilityLabel(resolvedLabel)
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityRemoveTraits(active ? [] : .isSelected)
    .accessibilityIdentifier("copy:\(spec.id)")
    .accessibilityShowsLargeContentViewer {
      VStack(spacing: 8) {
        ContextIcon(spec.icon, size: 48)
        Text(resolvedLabel)
      }
    }
    .canvasHoverTooltip(
      id: spec.id,
      label: resolvedLabel,
      shortcut: spec.shortcut,
      placement: tooltipPlacement,
      enabled: tooltipEnabled && !showCopyLabel
    )
  }
}

/// Dockable 3D Metal Island Pods toolbar supporting all four screen edges.
/// Each button hosts its own fixed-square `CAMetalLayer` driven by one shared `Toolbar3DMetalEngine`,
/// so edge morphs ride natively along SwiftUI's `AnyLayout` spring at 120Hz with 0 Metal passes.
struct CanvasToolDockView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize
  var mediaImport: MediaImportCoordinator? = nil
  let dock: DockInteraction

  @GestureState private var isGestureActive = false
  @State private var engine: Toolbar3DMetalEngine?
  @State private var didAttemptEngineInit = false
  @State private var hoverIdx = -1
  @State private var pressedIdx: Int?
  @State private var pointerPos: CGPoint?
  private enum PendingMediaPicker {
    case photos
    case files
  }

  @State private var isMediaImportChooserPresented = false
  @State private var pendingMediaPicker: PendingMediaPicker?

  nonisolated private static let podsCoordSpace = "toolbarPodsDock"

  private static let toolSpecs: [IslandPodToolSpec] = [
    IslandPodToolSpec(idx: 0, id: "toolbar.tool_select", kind: .tool(.select), icon: .cursor, fallback: "Select", shortcut: "V"),
    IslandPodToolSpec(idx: 1, id: "toolbar.tool_lasso", kind: .tool(.lasso), icon: .lasso, fallback: "Lasso", shortcut: "L"),
    IslandPodToolSpec(idx: 2, id: "toolbar.tool_hand", kind: .tool(.hand), icon: .hand, fallback: "Hand", shortcut: "H"),
    IslandPodToolSpec(idx: 3, id: "toolbar.tool_text", kind: .tool(.text), icon: .type, fallback: "Text", shortcut: "T"),
    IslandPodToolSpec(idx: 4, id: "toolbar.tool_card", kind: .tool(.card), icon: .stickyNote, fallback: "Card", shortcut: "S"),
    IslandPodToolSpec(idx: 5, id: "toolbar.tool_section", kind: .tool(.section), icon: .section, fallback: "Section", shortcut: "⇧S"),
    IslandPodToolSpec(idx: 6, id: "toolbar.tool_connector", kind: .tool(.connector), icon: .connector, fallback: "Connect", shortcut: "A"),
    IslandPodToolSpec(idx: 7, id: "toolbar.tool_ink", kind: .tool(.ink), icon: .pen, fallback: "Ink", shortcut: "P"),
    IslandPodToolSpec(idx: 8, id: "toolbar.tool_eraser", kind: .tool(.eraser), icon: .eraser, fallback: "Erase", shortcut: "E"),
    IslandPodToolSpec(idx: 9, id: "toolbar.tool_media", kind: .media, icon: .image, fallback: "Media", shortcut: nil),
    IslandPodToolSpec(idx: 10, id: "toolbar.tool_website", kind: .action("insert.live_frame"), icon: .globe, fallback: "Website", shortcut: nil),
  ]

  // Four semantic Island Pods matching Web: Navigate/Select, Structure, Draw, Insert (Media/Website).
  // `plus` remains baked at index 11 in `toolbar-icons-bezier.json` for future use.
  private static let pods: [[IslandPodToolSpec]] = [
    Array(toolSpecs[0..<3]),
    Array(toolSpecs[3..<7]),
    Array(toolSpecs[7..<9]),
    Array(toolSpecs[9..<11]),
  ]

  private var isVertical: Bool { dock.edge.isVertical }
  private var showCopyLabels: Bool { review?.reviewMode ?? false }

  private var tileSize: CGFloat {
    let span = isVertical ? viewportSize.height : viewportSize.width
    return span < 600 ? 40 : 48
  }

  private var podGap: CGFloat {
    let span = isVertical ? viewportSize.height : viewportSize.width
    return span < 600 ? 6 : 8
  }

  private var activeIdx: Int {
    Self.toolSpecs.firstIndex(where: { $0.mode == bridge.toolMode }) ?? 0
  }

  private var maxToolsSpan: CGFloat {
    let maxSpan = ToolbarDockGeometry.maxDockSpan(for: dock.edge, in: viewportSize)
    let chromeOverhead: CGFloat = 38
    let axisMax = isVertical ? maxSpan.height : maxSpan.width
    return max(120, axisMax - chromeOverhead)
  }

  private var needsScroll: Bool {
    guard !showCopyLabels else { return true }
    let span = IslandPodsDockGeometry.totalPrimarySpan(tileSize: tileSize, podGap: podGap)
    return span > maxToolsSpan + 0.5
  }

  var body: some View {
    let outerLayout = isVertical
      ? AnyLayout(VStackLayout(spacing: podGap))
      : AnyLayout(HStackLayout(spacing: podGap))

    outerLayout {
      IslandPodContainer(axis: dock.edge.axis) {
        DockGrabHandle(
          edge: dock.edge,
          isDragging: dock.isDragging,
          crossAxisSize: tileSize,
          onSelectEdge: { dock.onEvent(.selectEdge($0)) }
        )
        .gesture(dockDragGesture(minimumDistance: 4))
      }

      toolsContainer
    }
    .onAppear {
      ensureEngine()
      syncEngine()
    }
    .onDisappear {
      engine?.invalidate()
      engine = nil
      didAttemptEngineInit = false
    }
    .onChange(of: isGestureActive) { _, active in
      if !active && dock.isDragging {
        dock.onEvent(.cancelled)
      }
    }
    .onChange(of: dock.isDragging) { _, dragging in
      if dragging {
        hoverIdx = -1
        pressedIdx = nil
        pointerPos = nil
        syncEngine()
      }
    }
    .onChange(of: dock.edge) { _, _ in
      hoverIdx = -1
      pressedIdx = nil
      pointerPos = nil
      syncEngine()
    }
    .onChange(of: bridge.toolMode) { _, _ in syncEngine() }
    .onChange(of: colorScheme) { _, _ in syncEngine() }
    .onChange(of: reduceMotion) { _, _ in syncEngine() }
    .onChange(of: scenePhase) { _, _ in syncEngine() }
    .onChange(of: viewportSize) { _, _ in syncEngine() }
  }

  @ViewBuilder
  private var toolsContainer: some View {
    if needsScroll {
      ScrollView(isVertical ? .vertical : .horizontal, showsIndicators: false) {
        podsGroupContent
      }
      .id(isVertical)
      .scrollBounceBehavior(.basedOnSize)
      .frame(
        width: isVertical ? nil : maxToolsSpan,
        height: isVertical ? maxToolsSpan : nil
      )
      .fixedSize(horizontal: isVertical, vertical: !isVertical)
    } else {
      podsGroupContent
    }
  }

  private var podsGroupContent: some View {
    let podsLayout = isVertical
      ? AnyLayout(VStackLayout(spacing: podGap))
      : AnyLayout(HStackLayout(spacing: podGap))
    let tooltipSide = dock.edge.tooltipPlacement

    return podsLayout {
      ForEach(Array(Self.pods.enumerated()), id: \.offset) { _, pod in
        IslandPodContainer(axis: dock.edge.axis) {
          ForEach(pod) { spec in
            DockToolButton(
              spec: spec,
              tileSize: tileSize,
              tooltipPlacement: tooltipSide,
              active: spec.mode == bridge.toolMode,
              hovered: hoverIdx == spec.idx,
              engine: engine,
              tooltipEnabled: !dock.isDragging,
              onPressedChanged: { pressed in
                if pressed {
                  pressedIdx = spec.idx
                } else if pressedIdx == spec.idx {
                  pressedIdx = nil
                }
                syncEngine()
              }
            ) {
              guard !dock.isTapSuppressed() else { return }
              switch spec.kind {
              case .tool(let mode):
                bridge.setToolMode(mode)
              case .action(let actionId):
                bridge.runAction(
                  id: actionId,
                  viewportW: Double(viewportSize.width),
                  viewportH: Double(viewportSize.height),
                  source: .toolbar
                )
              case .media:
                if mediaImport != nil {
                  isMediaImportChooserPresented = true
                }
              }
            }
            .popover(
              isPresented: Binding(
                get: { spec.idx == 9 && isMediaImportChooserPresented },
                set: { if spec.idx == 9 { isMediaImportChooserPresented = $0 } }
              ),
              arrowEdge: popoverArrowEdge
            ) {
              if let mediaImport {
                mediaImportPopoverContent(mediaImport)
              }
            }
          }
        }
      }
    }
    .coordinateSpace(name: Self.podsCoordSpace)
    .onContinuousHover(coordinateSpace: .named(Self.podsCoordSpace)) { phase in
      guard !dock.isDragging else { return }
      switch phase {
      case .active(let loc):
        pointerPos = loc
        hoverIdx = IslandPodsDockGeometry.hitTestButton(
          at: loc,
          isVertical: isVertical,
          tileSize: tileSize,
          podGap: podGap
        )
      case .ended:
        pointerPos = nil
        hoverIdx = -1
      }
      syncEngine()
    }
  }

  private var popoverArrowEdge: Edge {
    switch dock.edge {
    case .bottom: .bottom
    case .top: .top
    case .left: .leading
    case .right: .trailing
    }
  }

  private func mediaImportPopoverContent(_ mediaImport: MediaImportCoordinator) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Button {
        pendingMediaPicker = .photos
        isMediaImportChooserPresented = false
      } label: {
        HStack(spacing: 8) {
          ContextIcon(.image, size: 15)
          CopyText(id: "media.import_photos", fallback: "Photos", textStyle: .subheadline, exposeAccessibilityIdentifier: false)
          Spacer(minLength: 8)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("media-import-photos")

      Button {
        pendingMediaPicker = .files
        isMediaImportChooserPresented = false
      } label: {
        HStack(spacing: 8) {
          ContextIcon(.folder, size: 15)
          CopyText(id: "media.import_files", fallback: "Files", textStyle: .subheadline, exposeAccessibilityIdentifier: false)
          Spacer(minLength: 8)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("media-import-files")
    }
    .padding(6)
    .frame(minWidth: 148)
    .presentationCompactAdaptation(.popover)
    .onDisappear {
      guard let pending = pendingMediaPicker else { return }
      pendingMediaPicker = nil
      Task { @MainActor in
        switch pending {
        case .photos:
          mediaImport.isPhotosPickerPresented = true
        case .files:
          mediaImport.isFileImporterPresented = true
        }
      }
    }
  }

  private func ensureEngine() {
    guard !didAttemptEngineInit else { return }
    didAttemptEngineInit = true
    engine = Toolbar3DMetalEngine(
      initialActiveIdx: activeIdx,
      isLightTheme: colorScheme != .dark,
      reduceMotion: reduceMotion
    )
  }

  private func syncEngine() {
    guard let engine else { return }
    engine.updateLayout(tileSize: tileSize, podGap: podGap, isVertical: isVertical)
    engine.updateState(
      activeIdx: activeIdx,
      hoverIdx: hoverIdx,
      pressedIdx: pressedIdx,
      pointerPos: pointerPos,
      isLightTheme: colorScheme != .dark,
      reduceMotion: reduceMotion,
      isSceneActive: scenePhase == .active
    )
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
