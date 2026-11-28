import SwiftUI

/// Canvas-facing tooltip placement so floating pills never cover the dock or clip screen edges.
enum CanvasTooltipPlacement: Sendable {
  case top
  case bottom
  case bottomLeading
  case bottomTrailing
  case leading
  case trailing

  var overlayAlignment: Alignment {
    switch self {
    case .top: .top
    case .bottom: .bottom
    case .bottomLeading: .bottomLeading
    case .bottomTrailing: .bottomTrailing
    case .leading: .leading
    case .trailing: .trailing
    }
  }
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

/// Coordinates FigJam/tldraw-style hover tooltip timing across iPad chrome controls:
/// 180ms delay on cold hover, instant switch when gliding across adjacent buttons.
@MainActor
@Observable
final class CanvasTooltipCoordinator {
  private(set) var activeId: String?
  private var pendingTask: Task<Void, Never>?
  private var warmUntil: Date = .distantPast

  func hoverChanged(id: String, hovering: Bool) {
    if hovering {
      pendingTask?.cancel()
      pendingTask = nil
      if activeId == id { return }
      if activeId != nil || Date() < warmUntil {
        withAnimation(.easeOut(duration: 0.1)) {
          activeId = id
        }
        return
      }
      pendingTask = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(180))
        guard !Task.isCancelled, let self else { return }
        withAnimation(.easeOut(duration: 0.12)) {
          self.activeId = id
        }
      }
    } else {
      pendingTask?.cancel()
      pendingTask = nil
      if activeId == id {
        warmUntil = Date().addingTimeInterval(0.35)
        withAnimation(.easeOut(duration: 0.08)) {
          activeId = nil
        }
      }
    }
  }

  func dismiss(id: String? = nil) {
    pendingTask?.cancel()
    pendingTask = nil
    if id == nil || activeId == id {
      warmUntil = .distantPast
      activeId = nil
    }
  }
}

private enum TooltipShortcutParser {
  private static let appleMods: Set<Character> = ["⌘", "⇧", "⌥"]

  static func tokens(for shortcut: String) -> [String] {
    var result: [String] = []
    var rest = Substring(shortcut.trimmingCharacters(in: .whitespaces))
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

/// Pure achromatic inverted tooltip pill (Concentric Geometry: R_inner 4pt + 4pt pad = R_outer 8pt).
private struct CanvasHoverTooltipPill: View {
  let label: String
  let shortcut: String?

  var body: some View {
    HStack(spacing: 6) {
      Text(label)
        .font(.caption.weight(.medium))
        .foregroundStyle(Color(uiColor: .systemBackground))
        .lineLimit(1)

      if let shortcut, !shortcut.isEmpty {
        HStack(spacing: 2) {
          ForEach(Array(TooltipShortcutParser.tokens(for: shortcut).enumerated()), id: \.offset) { _, token in
            keycap(for: token)
          }
        }
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(Color.primary, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
    .fixedSize()
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private func keycap(for token: String) -> some View {
    Group {
      switch token {
      case "⌘":
        Image(systemName: "command")
          .font(.system(size: 9, weight: .semibold))
      case "⇧":
        Image(systemName: "shift")
          .font(.system(size: 9, weight: .semibold))
      case "⌥":
        Image(systemName: "option")
          .font(.system(size: 9, weight: .semibold))
      default:
        Text(token)
          .font(.system(size: 10, weight: .semibold))
      }
    }
    .foregroundStyle(Color(uiColor: .systemBackground).opacity(0.95))
    .padding(.horizontal, 4)
    .frame(minWidth: 18, minHeight: 18)
    .background(
      Color(uiColor: .systemBackground).opacity(0.18),
      in: RoundedRectangle(cornerRadius: 4, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 4, style: .continuous)
        .strokeBorder(Color(uiColor: .systemBackground).opacity(0.24), lineWidth: 0.5)
    )
  }
}

private struct CanvasHoverTooltipModifier: ViewModifier {
  @Environment(CanvasTooltipCoordinator.self) private var coordinator: CanvasTooltipCoordinator?

  let id: String
  let label: String
  let shortcut: String?
  let placement: CanvasTooltipPlacement
  let enabled: Bool

  private var isShowing: Bool {
    enabled && coordinator?.activeId == id
  }

  func body(content: Content) -> some View {
    content
      .onHover { hovering in
        guard enabled else {
          coordinator?.dismiss(id: id)
          return
        }
        coordinator?.hoverChanged(id: id, hovering: hovering)
      }
      .onChange(of: enabled) { _, ok in
        if !ok {
          coordinator?.dismiss(id: id)
        }
      }
      .zIndex(isShowing ? 50 : 0)
      .overlay(alignment: placement.overlayAlignment) {
        if isShowing {
          positionedPill
            .transition(.opacity.combined(with: .scale(scale: 0.95)))
        }
      }
  }

  @ViewBuilder
  private var positionedPill: some View {
    let pill = CanvasHoverTooltipPill(label: label, shortcut: shortcut)
    let gap: CGFloat = 10
    switch placement {
    case .top:
      pill.alignmentGuide(.top) { $0[.bottom] + gap }
    case .bottom, .bottomLeading, .bottomTrailing:
      pill.alignmentGuide(.bottom) { $0[.top] - gap }
    case .leading:
      pill.alignmentGuide(.leading) { $0[.trailing] + gap }
    case .trailing:
      pill.alignmentGuide(.trailing) { $0[.leading] - gap }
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
