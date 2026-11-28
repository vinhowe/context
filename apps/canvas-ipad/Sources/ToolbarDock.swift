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

  /// Resolve final snap edge on release, honoring intentional flicks while keeping slow
  /// drags aligned with the live ghost preview.
  static func targetEdge(
    forDropCenter dropCenter: CGPoint,
    velocity: CGSize,
    in viewport: CGSize
  ) -> ToolbarDockEdge {
    let speed = hypot(velocity.width, velocity.height)
    guard speed > 320 else {
      return nearestEdge(for: dropCenter, in: viewport)
    }
    let projected = CGPoint(
      x: dropCenter.x + max(-260, min(260, velocity.width * 0.18)),
      y: dropCenter.y + max(-260, min(260, velocity.height * 0.18))
    )
    return nearestEdge(for: projected, in: viewport)
  }

  /// Keep the live dragged dock center comfortably inside the viewport.
  static func clampDragCenter(_ point: CGPoint, in viewport: CGSize) -> CGPoint {
    let margin: CGFloat = 24
    let maxX = max(margin, viewport.width - margin)
    let maxY = max(margin, viewport.height - margin)
    return CGPoint(
      x: min(max(point.x, margin), maxX),
      y: min(max(point.y, margin), maxY)
    )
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
  let center: CGPoint
  let size: CGSize

  var body: some View {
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
      .position(center)
      .allowsHitTesting(false)
      .transition(.opacity.combined(with: .scale(scale: 0.98)))
  }
}
