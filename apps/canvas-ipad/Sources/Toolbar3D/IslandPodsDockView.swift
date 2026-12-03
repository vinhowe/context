import SwiftUI

enum IslandPodItemKind {
  case tool(CanvasToolMode)
  case action(String)
  case media

  var toolMode: CanvasToolMode? {
    if case .tool(let mode) = self { return mode }
    return nil
  }
}

struct IslandPodToolSpec: Identifiable {
  let idx: Int
  let id: String
  let kind: IslandPodItemKind
  let icon: ContextIconName
  let fallback: String
  let shortcut: String?

  var mode: CanvasToolMode? { kind.toolMode }
}

/// Deterministic layout geometry for the 4 semantic Island Pods (`[3, 4, 2, 2]`, `5pt` pod padding,
/// `3pt` intra-pod gap), enabling pointer proximity lighting & hover hit-testing without `onGeometryChange`.
/// Note: `plus` remains baked at index 11 in `toolbar-icons-bezier.json` for future use.
enum IslandPodsDockGeometry {
  static let podCounts: [Int] = [3, 4, 2, 2]
  static let podPadding: CGFloat = 5
  static let intraPodGap: CGFloat = 3

  static func buttonCenter(
    index: Int,
    isVertical: Bool,
    tileSize: CGFloat,
    podGap: CGFloat
  ) -> CGPoint {
    var cursor: CGFloat = 0
    var runningIndex = 0
    let crossCenter = podPadding + tileSize * 0.5

    for (podIdx, count) in podCounts.enumerated() {
      cursor += podPadding
      for localIdx in 0..<count {
        let primaryCenter = cursor + tileSize * 0.5
        if runningIndex == index {
          return isVertical
            ? CGPoint(x: crossCenter, y: primaryCenter)
            : CGPoint(x: primaryCenter, y: crossCenter)
        }
        runningIndex += 1
        cursor += tileSize
        if localIdx + 1 < count {
          cursor += intraPodGap
        }
      }
      cursor += podPadding
      if podIdx + 1 < podCounts.count {
        cursor += podGap
      }
    }
    return CGPoint(x: crossCenter, y: crossCenter)
  }

  static func totalPrimarySpan(tileSize: CGFloat, podGap: CGFloat) -> CGFloat {
    let tiles = CGFloat(podCounts.reduce(0, +)) * tileSize
    let intra = CGFloat(podCounts.reduce(0) { $0 + max(0, $1 - 1) }) * intraPodGap
    let pads = CGFloat(podCounts.count) * podPadding * 2
    let gaps = CGFloat(max(0, podCounts.count - 1)) * podGap
    return tiles + intra + pads + gaps
  }

  static func hitTestButton(
    at point: CGPoint,
    isVertical: Bool,
    tileSize: CGFloat,
    podGap: CGFloat
  ) -> Int {
    let half = tileSize * 0.5
    let total = podCounts.reduce(0, +)
    for idx in 0..<total {
      let c = buttonCenter(index: idx, isVertical: isVertical, tileSize: tileSize, podGap: podGap)
      if abs(point.x - c.x) <= half && abs(point.y - c.y) <= half {
        return idx
      }
    }
    return -1
  }
}

/// Frosted Porcelain / Obsidian Island Pod container matching Web `CanvasToolButtons.svelte`:
/// Concentric geometry: `radiusDockTile` (11pt) + `insetDock` (5pt) = `radiusDock` (16pt) outer continuous squircle.
struct IslandPodContainer<Content: View>: View {
  let axis: Axis
  @ViewBuilder let content: Content

  var body: some View {
    let layout = axis == .vertical
      ? AnyLayout(VStackLayout(spacing: 3))
      : AnyLayout(HStackLayout(spacing: 3))

    layout {
      content
    }
    .padding(DesignTokens.insetDock)
    .surfacePod(cornerRadius: DesignTokens.radiusDock)
  }
}

/// Inverted Porcelain/Graphite active tile button style backed by UIKit `ConcentricTapControl`
/// so touch, Apple Pencil, VoiceOver, Full Keyboard Access, and XCUITest work seamlessly.
struct IslandPodButtonStyle: PrimitiveButtonStyle {
  let active: Bool
  let hovered: Bool
  let tileSize: CGFloat
  let showCopyLabel: Bool
  let onPressedChanged: @MainActor (Bool) -> Void

  func makeBody(configuration: Configuration) -> some View {
    IslandPodButtonBody(
      configuration: configuration,
      active: active,
      hovered: hovered,
      tileSize: tileSize,
      showCopyLabel: showCopyLabel,
      onPressedChanged: onPressedChanged
    )
  }
}

private struct IslandPodButtonBody: View {
  let configuration: PrimitiveButtonStyle.Configuration
  let active: Bool
  let hovered: Bool
  let tileSize: CGFloat
  let showCopyLabel: Bool
  let onPressedChanged: @MainActor (Bool) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.isEnabled) private var isEnabled
  @State private var isPressed = false

  private var isDark: Bool { colorScheme == .dark }
  private var tileShape: RoundedRectangle {
    RoundedRectangle(cornerRadius: DesignTokens.radiusDockTile, style: .continuous)
  }

  var body: some View {
    configuration.label
      .padding(.horizontal, showCopyLabel ? 10 : 0)
      .frame(minWidth: tileSize, minHeight: tileSize)
      .fixedSize(horizontal: showCopyLabel, vertical: false)
      .foregroundStyle(
        active
          ? DesignTokens.podActiveFg.color(isDark: isDark)
          : DesignTokens.foreground.color(isDark: isDark)
      )
      .background {
        if active {
          Color.clear.surfacePodActive(cornerRadius: DesignTokens.radiusDockTile)
        } else if hovered || isPressed {
          tileShape.fill(DesignTokens.podHover.color(isDark: isDark))
        }
      }
      .overlay {
        ConcentricTapControl(
          isEnabled: isEnabled,
          onPressedChanged: { pressed in
            isPressed = pressed
            onPressedChanged(pressed)
          },
          onTap: { configuration.trigger() }
        )
      }
      .contentShape(tileShape)
      .animation(.easeOut(duration: 0.14), value: active)
  }
}
