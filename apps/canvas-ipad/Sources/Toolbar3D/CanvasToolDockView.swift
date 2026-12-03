import SwiftUI

private struct DockToolButton: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  let spec: IslandPodToolSpec
  let tileSize: CGFloat
  let tooltipPlacement: CanvasTooltipPlacement
  let active: Bool
  let hovered: Bool
  let hideFallbackIcon: Bool
  var tooltipEnabled = true
  let onPressedChanged: @MainActor (Bool) -> Void
  let action: () -> Void

  private var showCopyLabel: Bool {
    review?.reviewMode ?? false
  }

  private var resolvedLabel: String {
    review?.entry(id: spec.id)?.template ?? spec.fallback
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
        ContextIcon(spec.icon, size: 19)
          .opacity(hideFallbackIcon ? 0 : 1)
          .animation(reduceMotion ? nil : .easeInOut(duration: 0.14), value: hideFallbackIcon)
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

/// Dockable 3D Metal Island Pods toolbar supporting all four screen edges, ProMotion 120Hz
/// demand-driven springs (0 FPS at idle), Apple Pencil/trackpad hover, and full iPadOS accessibility.
struct CanvasToolDockView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize
  let dock: DockInteraction

  @GestureState private var isGestureActive = false
  @State private var measuredHorizontalSpan: CGFloat = 532
  @State private var measuredVerticalSpan: CGFloat = 532
  @State private var podsDockSize: CGSize = .zero
  @State private var buttonFrames: [Int: CGRect] = [:]
  @State private var metalReady = false
  @State private var isDockMorphing = false
  @State private var morphSettleTask: Task<Void, Never>?
  @State private var renderEpoch = 0
  @State private var hoverIdx = -1
  @State private var pressedIdx: Int?
  @State private var pointerPos: CGPoint?

  nonisolated private static let podsCoordSpace = "toolbarPodsDock"
  private static let dockMorphSettleMs = 340

  private static let toolSpecs: [IslandPodToolSpec] = [
    IslandPodToolSpec(idx: 0, id: "toolbar.tool_select", mode: .select, icon: .cursor, fallback: "Select", shortcut: "V"),
    IslandPodToolSpec(idx: 1, id: "toolbar.tool_lasso", mode: .lasso, icon: .lasso, fallback: "Lasso", shortcut: "L"),
    IslandPodToolSpec(idx: 2, id: "toolbar.tool_hand", mode: .hand, icon: .hand, fallback: "Hand", shortcut: "H"),
    IslandPodToolSpec(idx: 3, id: "toolbar.tool_text", mode: .text, icon: .type, fallback: "Text", shortcut: "T"),
    IslandPodToolSpec(idx: 4, id: "toolbar.tool_card", mode: .card, icon: .stickyNote, fallback: "Card", shortcut: "S"),
    IslandPodToolSpec(idx: 5, id: "toolbar.tool_section", mode: .section, icon: .section, fallback: "Section", shortcut: "⇧S"),
    IslandPodToolSpec(idx: 6, id: "toolbar.tool_connector", mode: .connector, icon: .connector, fallback: "Connect", shortcut: "A"),
    IslandPodToolSpec(idx: 7, id: "toolbar.tool_ink", mode: .ink, icon: .pen, fallback: "Ink", shortcut: "P"),
    IslandPodToolSpec(idx: 8, id: "toolbar.tool_eraser", mode: .eraser, icon: .eraser, fallback: "Erase", shortcut: "E"),
  ]

  // Three semantic Island Pods matching Web: Navigate/Select, Structure, Draw
  private static let pods: [[IslandPodToolSpec]] = [
    Array(toolSpecs[0..<3]),
    Array(toolSpecs[3..<7]),
    Array(toolSpecs[7..<9]),
  ]

  private var isVertical: Bool { dock.edge.isVertical }
  private var showCopyLabels: Bool { review?.reviewMode ?? false }
  private var showMetalIcons: Bool { metalReady && !showCopyLabels && !dock.isDragging && !isDockMorphing }

  private var tileSize: CGFloat {
    let span = isVertical ? viewportSize.height : viewportSize.width
    return span < 600 ? 40 : 48
  }

  private var podGap: CGFloat {
    let span = isVertical ? viewportSize.height : viewportSize.width
    return span < 600 ? 6 : 8
  }

  private var iconSize: CGFloat {
    max(30, (tileSize * 0.88).rounded())
  }

  private var bleedX: CGFloat {
    (iconSize * 0.65).rounded()
  }

  private var bleedTop: CGFloat {
    isVertical ? bleedX : iconSize
  }

  private var bleedBottom: CGFloat {
    bleedX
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
    let measured = isVertical ? measuredVerticalSpan : measuredHorizontalSpan
    return measured > maxToolsSpan + 0.5
  }

  private var computedMetrics: [ToolbarButtonMetric] {
    let quadSz = Float(iconSize * 1.28)
    return Self.toolSpecs.map { spec in
      guard let rect = buttonFrames[spec.idx], rect.width > 1, rect.height > 1 else {
        return ToolbarButtonMetric(cx: 0, cy: 0, quadSz: 0, dockCx: 0, dockCy: 0, size: 1)
      }
      return ToolbarButtonMetric(
        cx: Float(rect.midX + bleedX),
        cy: Float(rect.midY + bleedTop),
        quadSz: quadSz,
        dockCx: Float(rect.midX),
        dockCy: Float(rect.midY),
        size: Float(max(1, rect.width))
      )
    }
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
    .onChange(of: isGestureActive) { _, active in
      if !active && dock.isDragging {
        dock.onEvent(.cancelled)
      }
    }
    .onChange(of: dock.isDragging) { wasDragging, dragging in
      if dragging {
        morphSettleTask?.cancel()
        morphSettleTask = nil
        hoverIdx = -1
        pressedIdx = nil
        pointerPos = nil
      } else if wasDragging {
        scheduleMorphSettle()
      }
    }
    .onChange(of: dock.edge) { _, _ in
      hoverIdx = -1
      pressedIdx = nil
      pointerPos = nil
      scheduleMorphSettle()
    }
    .onDisappear {
      morphSettleTask?.cancel()
      morphSettleTask = nil
    }
  }

  private func scheduleMorphSettle() {
    morphSettleTask?.cancel()
    isDockMorphing = true
    let delayMs = reduceMotion ? 32 : Self.dockMorphSettleMs
    morphSettleTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(delayMs))
      guard !Task.isCancelled else { return }
      morphSettleTask = nil
      isDockMorphing = false
      renderEpoch &+= 1
    }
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
    let canvasSize = CGSize(
      width: max(1, podsDockSize.width + bleedX * 2),
      height: max(1, podsDockSize.height + bleedTop + bleedBottom)
    )

    return podsLayout {
      ForEach(Array(Self.pods.enumerated()), id: \.offset) { _, pod in
        IslandPodContainer(axis: dock.edge.axis) {
          ForEach(pod) { spec in
            DockToolButton(
              spec: spec,
              tileSize: tileSize,
              tooltipPlacement: tooltipSide,
              active: bridge.toolMode == spec.mode,
              hovered: hoverIdx == spec.idx,
              hideFallbackIcon: showMetalIcons,
              tooltipEnabled: !dock.isDragging && !isDockMorphing,
              onPressedChanged: { pressed in
                if pressed {
                  pressedIdx = spec.idx
                } else if pressedIdx == spec.idx {
                  pressedIdx = nil
                }
              }
            ) {
              guard !dock.isTapSuppressed() else { return }
              bridge.setToolMode(spec.mode)
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.podsCoordSpace)) } action: { rect in
              guard rect.width > 4, rect.height > 4 else { return }
              buttonFrames[spec.idx] = rect
            }
          }
        }
      }
    }
    .coordinateSpace(name: Self.podsCoordSpace)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
      guard newSize.width > 10, newSize.height > 10 else { return }
      podsDockSize = newSize
      if isVertical {
        guard newSize.height >= newSize.width else { return }
        measuredVerticalSpan = newSize.height
      } else {
        guard newSize.width >= newSize.height else { return }
        measuredHorizontalSpan = newSize.width
      }
    }
    .onContinuousHover(coordinateSpace: .named(Self.podsCoordSpace)) { phase in
      switch phase {
      case .active(let loc):
        pointerPos = loc
        hoverIdx = buttonFrames.first(where: { $0.value.contains(loc) })?.key ?? -1
      case .ended:
        pointerPos = nil
        hoverIdx = -1
      }
    }
    .overlay(alignment: .topLeading) {
      if !showCopyLabels && podsDockSize.width > 10 && podsDockSize.height > 10 {
        Toolbar3DMetalView(
          activeIdx: activeIdx,
          hoverIdx: hoverIdx,
          pressedIdx: pressedIdx,
          pointerPos: pointerPos,
          metrics: computedMetrics,
          canvasPtSize: canvasSize,
          isLightTheme: colorScheme != .dark,
          reduceMotion: reduceMotion,
          isSceneActive: scenePhase == .active,
          renderEpoch: renderEpoch,
          onReadyChanged: { ready in
            metalReady = ready
          }
        )
        .frame(width: canvasSize.width, height: canvasSize.height)
        .offset(x: -bleedX, y: -bleedTop)
        .transaction { $0.animation = nil }
        .opacity(showMetalIcons ? 1 : 0)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.14), value: showMetalIcons)
        .allowsHitTesting(false)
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
