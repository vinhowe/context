import SwiftUI

/// Canvas-facing tooltip placement so floating pills never cover the dock or clip screen edges.
enum CanvasTooltipPlacement: Sendable, Equatable {
  case top
  case bottom
  case bottomLeading
  case bottomTrailing
  case leading
  case trailing
}

extension ToolbarDockEdge {
  var tooltipPlacement: CanvasTooltipPlacement {
    switch self {
    case .bottom: .top
    case .top: .bottom
    case .left: .trailing
    case .right: .leading
    }
  }
}

/// Active hover tooltip payload rendered by the root-level `CanvasHoverTooltipOverlay`.
struct CanvasTooltipItem: Equatable, Sendable {
  let id: String
  let label: String
  let shortcut: String?
  let placement: CanvasTooltipPlacement
}

/// Pure positioning math for the root-level hover tooltip pill in `"canvasChrome"` space.
enum CanvasTooltipGeometry {
  static let anchorGap: CGFloat = 10
  static let viewportMargin: CGFloat = 12

  static func center(
    for placement: CanvasTooltipPlacement,
    anchorRect: CGRect,
    pillSize: CGSize,
    in viewport: CGSize
  ) -> CGPoint {
    let halfW = pillSize.width * 0.5
    let halfH = pillSize.height * 0.5

    let rawX: CGFloat
    let rawY: CGFloat
    switch placement {
    case .top:
      rawX = anchorRect.midX
      rawY = anchorRect.minY - anchorGap - halfH
    case .bottom:
      rawX = anchorRect.midX
      rawY = anchorRect.maxY + anchorGap + halfH
    case .bottomLeading:
      rawX = anchorRect.minX + halfW
      rawY = anchorRect.maxY + anchorGap + halfH
    case .bottomTrailing:
      rawX = anchorRect.maxX - halfW
      rawY = anchorRect.maxY + anchorGap + halfH
    case .leading:
      rawX = anchorRect.minX - anchorGap - halfW
      rawY = anchorRect.midY
    case .trailing:
      rawX = anchorRect.maxX + anchorGap + halfW
      rawY = anchorRect.midY
    }

    let minX = min(viewport.width * 0.5, viewportMargin + halfW)
    let maxX = max(viewport.width * 0.5, viewport.width - viewportMargin - halfW)
    let minY = min(viewport.height * 0.5, viewportMargin + halfH)
    let maxY = max(viewport.height * 0.5, viewport.height - viewportMargin - halfH)

    return CGPoint(
      x: min(max(rawX, minX), maxX),
      y: min(max(rawY, minY), maxY)
    )
  }
}

/// Coordinates FigJam/tldraw-style hover tooltip timing and anchor frames across iPad chrome:
/// 180ms cold hover delay, 55ms leave grace so sibling gaps glide smoothly without teardown,
/// 350ms warm instant reopen, and root-level placement.
@MainActor
@Observable
final class CanvasTooltipCoordinator {
  private(set) var activeItem: CanvasTooltipItem?
  private(set) var activeAnchorRect: CGRect?

  private let hoverDelayMs: Int
  private let leaveGraceMs: Int

  @ObservationIgnored private var anchorRects: [String: CGRect] = [:]
  @ObservationIgnored private var pendingTask: Task<Void, Never>?
  @ObservationIgnored private var pendingId: String?
  @ObservationIgnored private var leaveTask: Task<Void, Never>?
  @ObservationIgnored private var leavingId: String?
  @ObservationIgnored private var warmUntil: Date = .distantPast

  init(hoverDelayMs: Int = 180, leaveGraceMs: Int = 55) {
    self.hoverDelayMs = hoverDelayMs
    self.leaveGraceMs = leaveGraceMs
  }

  func updateAnchor(id: String, rect: CGRect) {
    guard rect.width > 0, rect.height > 0 else { return }
    anchorRects[id] = rect
    if activeItem?.id == id, activeAnchorRect != rect {
      activeAnchorRect = rect
    }
  }

  func removeAnchor(id: String) {
    anchorRects.removeValue(forKey: id)
    if activeItem?.id == id || pendingId == id || leavingId == id {
      dismiss(id: id)
    }
  }

  func updateItemIfActive(_ item: CanvasTooltipItem) {
    if activeItem?.id == item.id, activeItem != item {
      activeItem = item
    }
  }

  func hoverChanged(item: CanvasTooltipItem, hovering: Bool) {
    if hovering {
      cancelPending()
      cancelLeave()
      if activeItem?.id == item.id {
        show(item)
        return
      }
      if activeItem != nil {
        // Already showing a sibling tooltip: glide the live pill smoothly to the new anchor.
        withAnimation(.interactiveSpring(response: 0.20, dampingFraction: 0.88)) {
          show(item)
        }
        return
      }
      if Date() < warmUntil {
        withAnimation(.easeOut(duration: 0.1)) {
          show(item)
        }
        return
      }
      pendingId = item.id
      let delay = hoverDelayMs
      pendingTask = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(delay))
        guard !Task.isCancelled, let self, self.pendingId == item.id else { return }
        self.pendingId = nil
        withAnimation(.easeOut(duration: 0.12)) {
          self.show(item)
        }
      }
    } else {
      if pendingId == item.id {
        cancelPending()
      }
      if activeItem?.id == item.id {
        cancelLeave()
        leavingId = item.id
        let grace = leaveGraceMs
        leaveTask = Task { [weak self] in
          try? await Task.sleep(for: .milliseconds(grace))
          guard !Task.isCancelled, let self, self.leavingId == item.id, self.activeItem?.id == item.id else { return }
          self.leaveTask = nil
          self.leavingId = nil
          self.warmUntil = Date().addingTimeInterval(0.35)
          withAnimation(.easeOut(duration: 0.08)) {
            self.activeItem = nil
            self.activeAnchorRect = nil
          }
        }
      }
    }
  }

  func dismiss(id: String? = nil) {
    if let id {
      if pendingId == id {
        cancelPending()
      }
      if leavingId == id {
        cancelLeave()
      }
      if activeItem?.id == id {
        warmUntil = .distantPast
        activeItem = nil
        activeAnchorRect = nil
      }
    } else {
      cancelPending()
      cancelLeave()
      warmUntil = .distantPast
      activeItem = nil
      activeAnchorRect = nil
    }
  }

  private func cancelPending() {
    pendingTask?.cancel()
    pendingTask = nil
    pendingId = nil
  }

  private func cancelLeave() {
    leaveTask?.cancel()
    leaveTask = nil
    leavingId = nil
  }

  private func show(_ item: CanvasTooltipItem) {
    activeItem = item
    activeAnchorRect = anchorRects[item.id]
  }
}

enum ShortcutKeyParser {
  private static let appleMods: Set<Character> = ["⌘", "⇧", "⌥", "⌃"]

  static func tokens(for shortcut: String) -> [String] {
    let trimmed = shortcut.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { return [] }
    if trimmed.contains("+"), !trimmed.hasSuffix("+") {
      return trimmed.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }
    }
    var result: [String] = []
    var rest = Substring(trimmed)
    while let first = rest.first, appleMods.contains(first) {
      result.append(String(first))
      rest = rest.dropFirst()
    }
    if !rest.isEmpty {
      result.append(String(rest))
    }
    return result
  }
}

/// Shared segmented SF Symbol keycaps for hover tooltips and the Command Palette.
struct ShortcutKeycapsView: View {
  let shortcut: String
  var foreground: Color = .secondary
  var fill: Color = Color.primary.opacity(0.08)
  var border: Color = Color.primary.opacity(0.14)

  var body: some View {
    HStack(spacing: 2) {
      ForEach(Array(ShortcutKeyParser.tokens(for: shortcut).enumerated()), id: \.offset) { _, token in
        keycap(for: token)
      }
    }
  }

  @ViewBuilder
  private func keycap(for token: String) -> some View {
    Group {
      switch token {
      case "⌘":
        ContextIcon(.command, size: 10, strokeWidth: 2.25, relativeTo: .caption2)
      case "⇧":
        ContextIcon(.shift, size: 10, strokeWidth: 2.25, relativeTo: .caption2)
      case "⌥":
        ContextIcon(.option, size: 10, strokeWidth: 2.25, relativeTo: .caption2)
      case "⌃":
        ContextIcon(.chevronUp, size: 10, strokeWidth: 2.25, relativeTo: .caption2)
      case "⌫":
        ContextIcon(.backspace, size: 10, strokeWidth: 2.25, relativeTo: .caption2)
      default:
        Text(token)
          .font(.system(size: 10, weight: .semibold))
          .opticalCapTrim(systemSize: 10, weight: .semibold)
      }
    }
    .foregroundStyle(foreground)
    .padding(.horizontal, 4)
    .frame(minWidth: 18, minHeight: 18)
    .background(fill, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 4, style: .continuous)
        .strokeBorder(border, lineWidth: 0.5)
    )
  }
}

/// High-contrast opaque achromatic tooltip pill rendered outside material/vibrancy contexts
/// (Concentric Geometry: R_inner 4pt + 4pt pad = R_outer 8pt).
private struct CanvasHoverTooltipPill: View {
  @Environment(\.colorScheme) private var colorScheme

  let label: String
  let shortcut: String?

  private var isDark: Bool {
    colorScheme == .dark
  }

  private var pillFill: Color {
    isDark
      ? Color(red: 0.94, green: 0.94, blue: 0.96)
      : Color(red: 0.10, green: 0.10, blue: 0.11)
  }

  private var textColor: Color {
    isDark
      ? Color(red: 0.08, green: 0.08, blue: 0.09)
      : Color.white
  }

  private var keycapFill: Color {
    isDark ? Color.black.opacity(0.10) : Color.white.opacity(0.16)
  }

  private var keycapBorder: Color {
    isDark ? Color.black.opacity(0.14) : Color.white.opacity(0.22)
  }

  var body: some View {
    HStack(spacing: 6) {
      Text(label)
        .font(.caption.weight(.medium))
        .opticalCapTrim(textStyle: .caption1, weight: .medium)
        .foregroundStyle(textColor)
        .lineLimit(1)

      if let shortcut, !shortcut.isEmpty {
        ShortcutKeycapsView(
          shortcut: shortcut,
          foreground: textColor.opacity(0.95),
          fill: keycapFill,
          border: keycapBorder
        )
      }
    }
    .frame(minHeight: 18)
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(pillFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .strokeBorder(keycapBorder, lineWidth: 0.5)
    )
    .shadow(color: .black.opacity(isDark ? 0.30 : 0.22), radius: 8, y: 3)
    .fixedSize()
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// Single root-level tooltip layer rendered above all chrome bars, materials, and the tool dock.
struct CanvasHoverTooltipOverlay: View {
  @Environment(CanvasTooltipCoordinator.self) private var coordinator: CanvasTooltipCoordinator?

  let viewportSize: CGSize

  @State private var measuredPillSize: CGSize = .zero

  var body: some View {
    ZStack {
      if let item = coordinator?.activeItem,
        let anchorRect = coordinator?.activeAnchorRect,
        viewportSize.width > 0,
        viewportSize.height > 0
      {
        let center = CanvasTooltipGeometry.center(
          for: item.placement,
          anchorRect: anchorRect,
          pillSize: measuredPillSize,
          in: viewportSize
        )
        let scaleAnchor = UnitPoint(
          x: center.x / viewportSize.width,
          y: center.y / viewportSize.height
        )
        CanvasHoverTooltipPill(label: item.label, shortcut: item.shortcut)
          .onGeometryChange(for: CGSize.self) { $0.size } action: { newSize in
            guard newSize.width > 0, newSize.height > 0 else { return }
            if measuredPillSize == .zero {
              var snap = Transaction()
              snap.disablesAnimations = true
              withTransaction(snap) {
                measuredPillSize = newSize
              }
            } else {
              measuredPillSize = newSize
            }
          }
          .opacity(measuredPillSize.width > 0 ? 1 : 0)
          .position(center)
          .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: scaleAnchor)))
          .onDisappear {
            measuredPillSize = .zero
          }
      }
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

private struct CanvasHoverTooltipModifier: ViewModifier {
  @Environment(CanvasTooltipCoordinator.self) private var coordinator: CanvasTooltipCoordinator?

  let id: String
  let label: String
  let shortcut: String?
  let placement: CanvasTooltipPlacement
  let enabled: Bool

  private var item: CanvasTooltipItem {
    CanvasTooltipItem(id: id, label: label, shortcut: shortcut, placement: placement)
  }

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) { proxy in
        proxy.frame(in: .named(ToolbarDockGeometry.coordinateSpaceName))
      } action: { rect in
        coordinator?.updateAnchor(id: id, rect: rect)
      }
      .onHover { hovering in
        guard enabled else {
          coordinator?.dismiss(id: id)
          return
        }
        coordinator?.hoverChanged(item: item, hovering: hovering)
      }
      .onChange(of: enabled) { _, ok in
        if !ok {
          coordinator?.dismiss(id: id)
        }
      }
      .onChange(of: item) { _, updated in
        coordinator?.updateItemIfActive(updated)
      }
      .onDisappear {
        coordinator?.removeAnchor(id: id)
      }
  }
}

extension View {
  func canvasHoverTooltip(
    id: String,
    label: String,
    shortcut: String? = nil,
    placement: CanvasTooltipPlacement = .top,
    enabled: Bool = true
  ) -> some View {
    modifier(
      CanvasHoverTooltipModifier(
        id: id,
        label: label,
        shortcut: shortcut,
        placement: placement,
        enabled: enabled
      )
    )
  }
}
