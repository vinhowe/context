import SwiftUI

/// Screen edge where the floating tool dock can snap and persist across launches.
enum ToolbarDockEdge: String, CaseIterable, Sendable, Equatable {
  case bottom
  case left
  case right
  case top

  var isVertical: Bool {
    self == .left || self == .right
  }

  var axis: Axis {
    isVertical ? .vertical : .horizontal
  }

  var label: String {
    switch self {
    case .bottom: "Bottom"
    case .left: "Left"
    case .right: "Right"
    case .top: "Top"
    }
  }

  var nextEdge: ToolbarDockEdge {
    switch self {
    case .bottom: .left
    case .left: .top
    case .top: .right
    case .right: .bottom
    }
  }

  var dockAlignment: Alignment {
    switch self {
    case .bottom: .bottom
    case .top: .top
    case .left: .leading
    case .right: .trailing
    }
  }

  /// Arrow edge pointing back toward the dock so popovers always open into the canvas.
  var popoverArrowEdge: Edge {
    switch self {
    case .bottom: .bottom
    case .top: .top
    case .left: .leading
    case .right: .trailing
    }
  }

  /// Cross-axis alignment for stacked vertical pods so every pod stays flush along the dock channel.
  var verticalPodAlignment: HorizontalAlignment {
    switch self {
    case .left: .leading
    case .right: .trailing
    case .bottom, .top: .center
    }
  }
}

/// Pure edge-snapping and safe-clearance math for the dockable iPad toolbar.
enum ToolbarDockGeometry {
  static let coordinateSpaceName = "canvasChrome"
  static let edgeMargin: CGFloat = 12
  static let topBarClearance: CGFloat = 64
  static let bottomUtilityClearance: CGFloat = 68
  static let bottomUtilityRowHeight: CGFloat = 44
  static let sideDockClearance: CGFloat = 80
  static let dockToConfigGap: CGFloat = 8
  static let defaultDockThickness: CGFloat = 58
  static let defaultConfigThickness: CGFloat = 44
  static let minimumSwitchTravel: CGFloat = 20
  static let maxRubberBandOffset: CGFloat = 20
  static let rubberBandResistance: CGFloat = 72

  /// Aspect-normalized distance from `point` to a viewport edge in `[0, 1]`.
  static func normalizedEdgeDistance(
    from point: CGPoint,
    to edge: ToolbarDockEdge,
    in viewport: CGSize
  ) -> CGFloat {
    let width = max(viewport.width, 1)
    let height = max(viewport.height, 1)
    let nx = min(max(point.x / width, 0), 1)
    let ny = min(max(point.y / height, 0), 1)

    switch edge {
    case .bottom: return 1 - ny
    case .left: return nx
    case .right: return 1 - nx
    case .top: return ny
    }
  }

  /// Pick the closest viewport edge using aspect-normalized distance so portrait,
  /// landscape, and Split View widths all snap symmetrically.
  static func nearestEdge(for point: CGPoint, in viewport: CGSize) -> ToolbarDockEdge {
    ToolbarDockEdge.allCases.min(by: {
      normalizedEdgeDistance(from: point, to: $0, in: viewport)
        < normalizedEdgeDistance(from: point, to: $1, in: viewport)
    }) ?? .bottom
  }

  /// Live magnetic edge selection with hysteresis so hovering near a diagonal or
  /// center boundary never flickers between edges.
  static func liveSnapEdge(
    for pointer: CGPoint,
    currentEdge: ToolbarDockEdge,
    in viewport: CGSize
  ) -> ToolbarDockEdge {
    let candidate = nearestEdge(for: pointer, in: viewport)
    guard candidate != currentEdge else { return currentEdge }

    let minDimension = max(min(viewport.width, viewport.height), 1)
    let hysteresis = min(0.10, max(0.045, 40 / minDimension))
    let candidateDistance = normalizedEdgeDistance(from: pointer, to: candidate, in: viewport)
    let currentDistance = normalizedEdgeDistance(from: pointer, to: currentEdge, in: viewport)

    return (candidateDistance + hysteresis < currentDistance) ? candidate : currentEdge
  }

  /// Resolve final edge on release: normal drags always stay on the live snapped edge
  /// the user is already seeing; brisk flicks honor the throw direction.
  static func releaseEdge(
    for pointer: CGPoint,
    velocity: CGSize,
    currentEdge: ToolbarDockEdge,
    in viewport: CGSize
  ) -> ToolbarDockEdge {
    let speed = hypot(velocity.width, velocity.height)
    guard speed > 450 else {
      return currentEdge
    }
    let maxThrow = max(viewport.width, viewport.height) * 0.55
    let projected = CGPoint(
      x: pointer.x + max(-maxThrow, min(maxThrow, velocity.width * 0.35)),
      y: pointer.y + max(-maxThrow, min(maxThrow, velocity.height * 0.35))
    )
    return liveSnapEdge(for: projected, currentEdge: currentEdge, in: viewport)
  }

  /// Smooth, radially damped rubber-band tug toward the pointer while holding the
  /// toolbar at its currently-snapped magnetic edge, with extra bezel resistance so
  /// the dock never clips off-screen.
  static func rubberBandOffset(for delta: CGSize, dockedAt edge: ToolbarDockEdge) -> CGSize {
    let distance = hypot(delta.width, delta.height)
    guard distance > 0.001 else { return .zero }
    let damped = maxRubberBandOffset * (distance / (distance + rubberBandResistance))
    let scale = damped / distance
    var dx = delta.width * scale
    var dy = delta.height * scale
    let bezelDamping: CGFloat = 0.25
    switch edge {
    case .bottom where dy > 0: dy *= bezelDamping
    case .top where dy < 0: dy *= bezelDamping
    case .left where dx < 0: dx *= bezelDamping
    case .right where dx > 0: dx *= bezelDamping
    default: break
    }
    return CGSize(width: dx, height: dy)
  }

  /// Maximum width/height available to the dock at a given edge before falling back to scroll.
  static func maxDockSpan(for edge: ToolbarDockEdge, in viewport: CGSize) -> CGSize {
    if edge.isVertical {
      return CGSize(
        width: max(48, viewport.width - 24),
        height: max(120, viewport.height - topBarClearance - bottomUtilityClearance)
      )
    }
    return CGSize(
      width: max(160, viewport.width - 24),
      height: max(44, viewport.height - 24)
    )
  }

  /// True when a horizontally centered dock fits cleanly between split leading and
  /// trailing side clusters on a single row without overlapping either side.
  static func centeredDockFitsInline(
    viewportWidth: CGFloat,
    dockWidth: CGFloat,
    leadingBarWidth: CGFloat,
    trailingBarWidth: CGFloat
  ) -> Bool {
    let edgeMargin: CGFloat = 16
    let gap: CGFloat = 12
    let maxSide = max(leadingBarWidth, trailingBarWidth)
    let halfAvailable = viewportWidth * 0.5 - edgeMargin - maxSide - gap
    return dockWidth * 0.5 <= halfAvailable
  }

  /// True when a horizontally centered top-docked toolbar fits cleanly between the
  /// split leading/trailing pills of `CanvasTopBarView` on a single top row.
  static func topDockFitsInline(
    viewportWidth: CGFloat,
    dockWidth: CGFloat,
    leadingBarWidth: CGFloat,
    trailingBarWidth: CGFloat
  ) -> Bool {
    centeredDockFitsInline(
      viewportWidth: viewportWidth,
      dockWidth: dockWidth,
      leadingBarWidth: leadingBarWidth,
      trailingBarWidth: trailingBarWidth
    )
  }

  /// True when a horizontally centered bottom-docked toolbar fits cleanly between the
  /// bottom leading and trailing utility clusters on a single bottom row.
  static func bottomDockFitsInline(
    viewportWidth: CGFloat,
    dockWidth: CGFloat,
    leadingBarWidth: CGFloat,
    trailingBarWidth: CGFloat
  ) -> Bool {
    centeredDockFitsInline(
      viewportWidth: viewportWidth,
      dockWidth: dockWidth,
      leadingBarWidth: leadingBarWidth,
      trailingBarWidth: trailingBarWidth
    )
  }

  /// Deterministic resting center in `"canvasChrome"` coordinates for any edge and dock size.
  /// Using one unified coordinate space eliminates alignment/offset jumps during edge switches.
  static func restCenter(
    for edge: ToolbarDockEdge,
    dockSize: CGSize,
    viewport: CGSize,
    topFitsInline: Bool
  ) -> CGPoint {
    let halfW = dockSize.width * 0.5
    let halfH = dockSize.height * 0.5
    let edgeMargin: CGFloat = 12
    let topMargin = topFitsInline ? edgeMargin : topBarClearance
    let minX = min(viewport.width * 0.5, edgeMargin + halfW)
    let maxX = max(viewport.width * 0.5, viewport.width - edgeMargin - halfW)
    let minY = min(viewport.height * 0.5, topMargin + halfH)
    let maxY = max(viewport.height * 0.5, viewport.height - edgeMargin - halfH)

    let sideMinY = topBarClearance + halfH
    let sideMaxY = max(sideMinY, viewport.height - bottomUtilityClearance - halfH)
    let sideCenterY = min(max((topBarClearance + viewport.height - bottomUtilityClearance) * 0.5, sideMinY), sideMaxY)

    switch edge {
    case .bottom:
      return CGPoint(x: viewport.width * 0.5, y: maxY)
    case .top:
      return CGPoint(x: viewport.width * 0.5, y: minY)
    case .left:
      return CGPoint(x: minX, y: sideCenterY)
    case .right:
      return CGPoint(x: maxX, y: sideCenterY)
    }
  }

  /// Deterministic tile size for `CanvasToolDockView` based on the dock's primary viewport span.
  static func dockTileSize(for edge: ToolbarDockEdge, in viewport: CGSize) -> CGFloat {
    let span = edge.isVertical ? viewport.height : viewport.width
    return span < 600 ? 40 : 48
  }

  /// Cross-axis thickness of the primary `CanvasToolDockView` (tile + concentric dock insets).
  static func dockThickness(for edge: ToolbarDockEdge, in viewport: CGSize) -> CGFloat {
    dockTileSize(for: edge, in: viewport) + DesignTokens.insetDock * 2
  }

  /// Outer viewport insets placing the primary `CanvasToolDockView` safely along `edge`.
  static func dockPadding(for edge: ToolbarDockEdge, topFitsInline: Bool) -> EdgeInsets {
    switch edge {
    case .bottom:
      return EdgeInsets(top: 0, leading: edgeMargin, bottom: edgeMargin, trailing: edgeMargin)
    case .top:
      let topMargin = topFitsInline ? edgeMargin : topBarClearance
      return EdgeInsets(top: topMargin, leading: edgeMargin, bottom: 0, trailing: edgeMargin)
    case .left:
      return EdgeInsets(
        top: topBarClearance,
        leading: edgeMargin,
        bottom: bottomUtilityClearance,
        trailing: 0
      )
    case .right:
      return EdgeInsets(
        top: topBarClearance,
        leading: 0,
        bottom: bottomUtilityClearance,
        trailing: edgeMargin
      )
    }
  }

  /// Outer viewport insets placing `ToolConfigBar` ("toolbar 2") on the canvas-facing side of the
  /// primary dock, clearing the primary dock, top bar, and bottom utility pills on every edge.
  static func toolConfigPadding(
    for edge: ToolbarDockEdge,
    dockThickness: CGFloat = defaultDockThickness,
    topFitsInline: Bool = true,
    bottomFitsInline: Bool = true
  ) -> EdgeInsets {
    let effectiveDock = max(44, dockThickness)
    switch edge {
    case .bottom:
      let bottomOffset = bottomFitsInline
        ? edgeMargin + effectiveDock + dockToConfigGap
        : edgeMargin + effectiveDock + dockToConfigGap + bottomUtilityRowHeight + dockToConfigGap
      return EdgeInsets(top: 0, leading: edgeMargin, bottom: bottomOffset, trailing: edgeMargin)
    case .top:
      let topBase = topFitsInline ? edgeMargin : topBarClearance
      let topOffset = topBase + effectiveDock + dockToConfigGap
      return EdgeInsets(top: topOffset, leading: edgeMargin, bottom: 0, trailing: edgeMargin)
    case .left:
      let leadingOffset = edgeMargin + effectiveDock + dockToConfigGap
      return EdgeInsets(
        top: topBarClearance,
        leading: leadingOffset,
        bottom: bottomUtilityClearance,
        trailing: edgeMargin
      )
    case .right:
      let trailingOffset = edgeMargin + effectiveDock + dockToConfigGap
      return EdgeInsets(
        top: topBarClearance,
        leading: edgeMargin,
        bottom: bottomUtilityClearance,
        trailing: trailingOffset
      )
    }
  }

  /// Maximum width/height available to `ToolConfigBar` along `edge` before falling back to scroll.
  static func toolConfigMaxSpan(
    for edge: ToolbarDockEdge,
    in viewport: CGSize,
    dockThickness: CGFloat = defaultDockThickness,
    topFitsInline: Bool = true,
    bottomFitsInline: Bool = true
  ) -> CGSize {
    let insets = toolConfigPadding(
      for: edge,
      dockThickness: dockThickness,
      topFitsInline: topFitsInline,
      bottomFitsInline: bottomFitsInline
    )
    if edge.isVertical {
      return CGSize(
        width: max(44, viewport.width - insets.leading - insets.trailing),
        height: max(120, viewport.height - insets.top - insets.bottom)
      )
    }
    return CGSize(
      width: max(160, viewport.width - insets.leading - insets.trailing),
      height: max(44, viewport.height - insets.top - insets.bottom)
    )
  }

  /// Extra top padding below `CanvasTopBarView` so `PerfHudPillView` and `BoardStatusBannersView`
  /// clear a top-docked primary toolbar and/or its companion `ToolConfigBar`.
  static func topSecondaryChromePadding(
    for edge: ToolbarDockEdge,
    topFitsInline: Bool,
    hasToolConfig: Bool,
    dockThickness: CGFloat = defaultDockThickness,
    configThickness: CGFloat = defaultConfigThickness,
    isShortViewport: Bool = false
  ) -> CGFloat {
    guard edge == .top else { return 0 }
    let effectiveDock = max(44, dockThickness)
    let effectiveConfig = max(defaultConfigThickness, configThickness)
    if !topFitsInline {
      let dockSpace = effectiveDock + dockToConfigGap
      return hasToolConfig ? dockSpace + effectiveConfig + dockToConfigGap : dockSpace
    }
    guard hasToolConfig else { return 0 }
    let dockOverflow = max(0, (edgeMargin + effectiveDock) - topBarClearance)
    let shortAdjust: CGFloat = isShortViewport ? 6 : 0
    return effectiveConfig + dockToConfigGap + dockOverflow + shortAdjust
  }

  /// Horizontal padding for bottom contextual bars (`SelectionBarView`, toasts, banners)
  /// so they never overlap a vertically docked toolbar or its companion `ToolConfigBar`.
  static func contextualBarPadding(
    for edge: ToolbarDockEdge,
    hasToolConfig: Bool = false,
    dockThickness: CGFloat = defaultDockThickness,
    configThickness: CGFloat = defaultConfigThickness
  ) -> EdgeInsets {
    let effectiveDock = max(44, dockThickness)
    let effectiveConfig = max(defaultConfigThickness, configThickness)
    let sideClearance = hasToolConfig
      ? max(
        sideDockClearance,
        edgeMargin + effectiveDock + dockToConfigGap + effectiveConfig + dockToConfigGap
      )
      : max(sideDockClearance, edgeMargin + effectiveDock + 10)
    return EdgeInsets(
      top: 0,
      leading: edge == .left ? sideClearance : 16,
      bottom: 0,
      trailing: edge == .right ? sideClearance : 16
    )
  }
}

/// Drag and docking events emitted by `CanvasToolDockView`.
enum DockDragEvent {
  case changed(DragGesture.Value)
  case ended(DragGesture.Value)
  case cancelled
  case selectEdge(ToolbarDockEdge)
}

/// Bundles dock orientation, drag state, and event dispatch into a single parameter.
struct DockInteraction {
  let edge: ToolbarDockEdge
  let isDragging: Bool
  let isTapSuppressed: () -> Bool
  let onEvent: (DockDragEvent) -> Void
}

/// Subtle concentric grabber pill inside `CanvasToolDockView` with full VoiceOver edge controls.
struct DockGrabHandle: View {
  let edge: ToolbarDockEdge
  let isDragging: Bool
  var crossAxisSize: CGFloat = 36
  let onSelectEdge: (ToolbarDockEdge) -> Void

  var body: some View {
    Capsule(style: .continuous)
      .fill(Color.primary.opacity(isDragging ? 0.55 : 0.24))
      .frame(
        width: edge.isVertical ? 18 : 3.5,
        height: edge.isVertical ? 3.5 : 18
      )
      .frame(
        width: edge.isVertical ? crossAxisSize : 18,
        height: edge.isVertical ? 18 : crossAxisSize
      )
      .contentShape(Rectangle())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Toolbar dock handle")
      .accessibilityValue("Docked to \(edge.label.lowercased())")
      .accessibilityHint("Drag to move toolbar to any screen edge")
      .accessibilityAddTraits(.isButton)
      .accessibilityAction(named: "Move to next edge") {
        onSelectEdge(edge.nextEdge)
      }
      .accessibilityAction(named: "Dock to bottom") { onSelectEdge(.bottom) }
      .accessibilityAction(named: "Dock to left") { onSelectEdge(.left) }
      .accessibilityAction(named: "Dock to right") { onSelectEdge(.right) }
      .accessibilityAction(named: "Dock to top") { onSelectEdge(.top) }
  }
}
