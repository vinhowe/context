import SwiftUI

struct IslandPodToolSpec: Identifiable {
  let idx: Int
  let id: String
  let mode: CanvasToolMode
  let icon: ContextIconName
  let fallback: String
  let shortcut: String
}

/// Deterministic layout geometry for the 3 semantic Island Pods (`[3, 4, 2]`, `5pt` pod padding,
/// `3pt` intra-pod gap), enabling pointer proximity lighting & hover hit-testing without `onGeometryChange`.
enum IslandPodsDockGeometry {
  static let podCounts: [Int] = [3, 4, 2]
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
/// Concentric geometry: `11pt` tile + `5pt` uniform padding = `16pt` outer continuous radius.
struct IslandPodContainer<Content: View>: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.colorSchemeContrast) private var colorSchemeContrast

  let axis: Axis
  @ViewBuilder let content: Content

  private var isDark: Bool { colorScheme == .dark }
  private var highContrast: Bool { colorSchemeContrast == .increased }

  private var fillColor: Color {
    if isDark {
      return Color(red: 27.0 / 255.0, green: 27.0 / 255.0, blue: 30.0 / 255.0)
        .opacity(reduceTransparency ? 1.0 : 0.88)
    }
    return Color.white.opacity(reduceTransparency ? 1.0 : 0.94)
  }

  private var borderColor: Color {
    if isDark {
      return Color.white.opacity(highContrast ? 0.30 : 0.11)
    }
    return Color.black.opacity(highContrast ? 0.32 : 0.15)
  }

  private var innerTopHighlight: Color {
    isDark ? Color.white.opacity(0.09) : Color.white
  }

  var body: some View {
    let layout = axis == .vertical
      ? AnyLayout(VStackLayout(spacing: 3))
      : AnyLayout(HStackLayout(spacing: 3))
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)

    layout {
      content
    }
    .padding(5)
    .background {
      if reduceTransparency {
        shape.fill(fillColor)
      } else {
        ZStack {
          shape.fill(.ultraThinMaterial)
          shape.fill(fillColor)
        }
      }
    }
    .overlay {
      shape
        .inset(by: 1)
        .strokeBorder(
          LinearGradient(
            colors: [innerTopHighlight, .clear, isDark ? .clear : Color.black.opacity(0.04)],
            startPoint: .top,
            endPoint: .bottom
          ),
          lineWidth: 1
        )
        .allowsHitTesting(false)
    }
    .overlay {
      shape
        .strokeBorder(borderColor, lineWidth: highContrast ? 1.25 : 1)
        .allowsHitTesting(false)
    }
    .shadow(
      color: Color.black.opacity(isDark ? 0.55 : 0.10),
      radius: isDark ? 18 : 14,
      y: isDark ? 8 : 6
    )
    .shadow(
      color: Color.black.opacity(isDark ? 0.35 : 0.08),
      radius: isDark ? 4 : 2,
      y: 1
    )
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
  private var tileShape: RoundedRectangle { RoundedRectangle(cornerRadius: 11, style: .continuous) }

  private var activeGradient: LinearGradient {
    if isDark {
      return LinearGradient(
        colors: [
          OklchColor(l: 0.825, c: 0, h: 0).swiftUIColor,
          OklchColor(l: 0.775, c: 0, h: 0).swiftUIColor,
        ],
        startPoint: .top,
        endPoint: .bottom
      )
    }
    return LinearGradient(
      colors: [
        OklchColor(l: 0.425, c: 0, h: 0).swiftUIColor,
        OklchColor(l: 0.375, c: 0, h: 0).swiftUIColor,
      ],
      startPoint: .top,
      endPoint: .bottom
    )
  }

  private var hoverFill: Color {
    isDark ? Color.white.opacity(0.06) : Color.black.opacity(0.045)
  }

  var body: some View {
    configuration.label
      .padding(.horizontal, showCopyLabel ? 10 : 0)
      .frame(minWidth: tileSize, minHeight: tileSize)
      .fixedSize(horizontal: showCopyLabel, vertical: false)
      .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
      .background {
        if active {
          tileShape
            .fill(activeGradient)
            .overlay {
              tileShape
                .inset(by: 0.5)
                .strokeBorder(
                  LinearGradient(
                    colors: [Color.white.opacity(isDark ? 0.50 : 0.16), .clear],
                    startPoint: .top,
                    endPoint: .center
                  ),
                  lineWidth: 1
                )
            }
            .shadow(color: Color.black.opacity(isDark ? 0.38 : 0.22), radius: 7, y: 2)
        } else if hovered || isPressed {
          tileShape.fill(hoverFill)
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
