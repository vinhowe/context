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

  var alignment: Alignment {
    switch self {
    case .bottom: .bottom
    case .left: .leading
    case .right: .trailing
    case .top: .top
    }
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
}

/// Pure edge-snapping and safe-clearance math for the dockable iPad toolbar.
enum ToolbarDockGeometry {
  static let coordinateSpaceName = "canvasChrome"
  static let topBarClearance: CGFloat = 64
  static let bottomUtilityClearance: CGFloat = 68
  static let sideDockClearance: CGFloat = 68

  /// Pick the closest viewport edge using aspect-normalized distance so portrait,
  /// landscape, and Split View widths all snap symmetrically.
  static func nearestEdge(for point: CGPoint, in viewport: CGSize) -> ToolbarDockEdge {
    let width = max(viewport.width, 1)
    let height = max(viewport.height, 1)
    let nx = min(max(point.x / width, 0), 1)
    let ny = min(max(point.y / height, 0), 1)

    let candidates: [(ToolbarDockEdge, CGFloat)] = [
      (.bottom, 1 - ny),
      (.left, nx),
      (.right, 1 - nx),
      (.top, ny),
    ]
    return candidates.min(by: { $0.1 < $1.1 })?.0 ?? .bottom
  }

  /// True when a horizontally centered top-docked toolbar fits cleanly between the
  /// split leading/trailing pills of `CanvasTopBarView` on a single top row.
  static func topDockFitsInline(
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

  /// Safe edge insets that keep the dock clear of `CanvasTopBarView` and corner utility pills.
  /// When docked at `.top` on wide viewports, shares the top row flush at `top: 12` between
  /// the split top-bar pills instead of hanging in a second row.
  static func dockInsets(for edge: ToolbarDockEdge, topFitsInline: Bool = false) -> EdgeInsets {
    switch edge {
    case .top:
      EdgeInsets(top: topFitsInline ? 12 : topBarClearance, leading: 12, bottom: 12, trailing: 12)
    case .bottom:
      EdgeInsets(top: topBarClearance, leading: 12, bottom: 12, trailing: 12)
    case .left, .right:
      EdgeInsets(top: topBarClearance, leading: 12, bottom: bottomUtilityClearance, trailing: 12)
    }
  }

  /// Horizontal padding for bottom contextual bars (`ToolConfigBar` / `SelectionBarView`)
  /// so they never overlap a vertically docked toolbar.
  static func contextualBarPadding(for edge: ToolbarDockEdge) -> EdgeInsets {
    EdgeInsets(
      top: 0,
      leading: edge == .left ? sideDockClearance : 16,
      bottom: 0,
      trailing: edge == .right ? sideDockClearance : 16
    )
  }

  /// Target ghost pill dimensions for the given snap edge, adapting smoothly on orientation flip.
  static func ghostSize(
    for targetEdge: ToolbarDockEdge,
    currentEdge: ToolbarDockEdge,
    measuredDock: CGSize,
    viewport: CGSize
  ) -> CGSize {
    let longSpan = max(measuredDock.width, measuredDock.height)
    let fallbackLong: CGFloat = targetEdge.isVertical ? 392 : 428
    let targetLong = longSpan > 60 ? longSpan : fallbackLong

    if targetEdge.isVertical {
      let maxH = max(120, viewport.height - topBarClearance - bottomUtilityClearance)
      let width = currentEdge.isVertical && measuredDock.width > 36 ? measuredDock.width : 48
      return CGSize(width: width, height: min(targetLong, maxH))
    } else {
      let maxW = max(160, viewport.width - 32)
      let height = !currentEdge.isVertical && measuredDock.height > 36 ? measuredDock.height : 44
      return CGSize(width: min(targetLong, maxW), height: height)
    }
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
  let onSelectEdge: (ToolbarDockEdge) -> Void

  var body: some View {
    Capsule(style: .continuous)
      .fill(Color.primary.opacity(isDragging ? 0.55 : 0.24))
      .frame(
        width: edge.isVertical ? 18 : 3.5,
        height: edge.isVertical ? 3.5 : 18
      )
      .frame(
        width: edge.isVertical ? 40 : 18,
        height: edge.isVertical ? 18 : 36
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

/// Translucent achromatic snap target outline shown while dragging the tool dock.
struct ToolbarDockGhostView: View {
  let edge: ToolbarDockEdge
  let size: CGSize
  var topFitsInline: Bool = false

  var body: some View {
    ZStack(alignment: edge.alignment) {
      Color.clear
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(Color.primary.opacity(0.06))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(
              Color.primary.opacity(0.28),
              style: StrokeStyle(lineWidth: 1.5, dash: [6, 5])
            )
        )
        .frame(width: size.width, height: size.height)
        .padding(ToolbarDockGeometry.dockInsets(for: edge, topFitsInline: topFitsInline))
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .allowsHitTesting(false)
    .transition(.opacity.combined(with: .scale(scale: 0.98)))
  }
}
