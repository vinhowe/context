import SwiftUI
import UIKit

/// Adaptive canvas surface matching Web `--color-surface`:
/// pure white (`oklch(1 0 0)`) in light mode and elevated charcoal (`oklch(0.205 0 0)`) in dark mode.
enum CanvasSurfaceColors {
  static let cardSurface = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark ? UIColor(white: 0.13, alpha: 1.0) : .white
    }
  )
}

struct CanvasLayoutRun: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let font_size: Double
  let bold: Bool
  let italic: Bool
  let kind: String
  let text: String
}

struct CanvasLayoutRule: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let thickness: Double
}

struct CanvasLayoutPillRect: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct CanvasLayoutPill: Codable, Equatable, Sendable {
  let rect: CanvasLayoutPillRect
  let is_error: Bool
}

struct CanvasCardLayout: Codable, Equatable, Sendable {
  let size_width: Double
  let size_height: Double
  let runs: [CanvasLayoutRun]
  let rules: [CanvasLayoutRule]
  let pills: [CanvasLayoutPill]
  let spoken_text: String
}

struct CanvasRenderedCard: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let zoom: Double
  let is_editing: Bool
  let style: CanvasCardStyle
  let layout: CanvasCardLayout

  var id: String { node_id }
}

/// Renders Rust's deterministic portable Markdown + LaTeX layout at rest (zero UIKit layout backflow),
/// pinning every run's `.firstTextBaseline` directly onto Rust's canonical `run.y + baseline_from_top`.
struct CardLayoutOverlay: View {
  let cards: [CanvasRenderedCard]

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(cards) { card in
        if !card.is_editing {
          renderedCardView(card)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }

  private func renderedCardView(_ card: CanvasRenderedCard) -> some View {
    let z = max(card.zoom, 0.01)
    let isLoose = card.style.chrome == "loose"
    let cardW = max(card.screen_width, card.layout.size_width * z)
    let cardH = max(card.screen_height, card.layout.size_height * z)
    let cornerR = isLoose ? 0.0 : 12.0 * z
    return ZStack(alignment: .topLeading) {
      if !isLoose {
        RoundedRectangle(cornerRadius: cornerR, style: .continuous)
          .fill(CanvasSurfaceColors.cardSurface)
          .overlay(
            RoundedRectangle(cornerRadius: cornerR, style: .continuous)
              .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
          )
          .shadow(color: .black.opacity(0.08), radius: 4 * z, y: 1 * z)
      }

      ForEach(Array(card.layout.pills.enumerated()), id: \.offset) { _, pill in
        RoundedRectangle(cornerRadius: 4 * z, style: .continuous)
          .fill(pill.is_error ? Color.red.opacity(0.12) : Color.primary.opacity(0.08))
          .overlay {
            if pill.is_error {
              RoundedRectangle(cornerRadius: 4 * z, style: .continuous)
                .strokeBorder(Color.red.opacity(0.40), lineWidth: 1)
            }
          }
          .frame(width: pill.rect.width * z, height: pill.rect.height * z)
          .offset(x: pill.rect.x * z, y: pill.rect.y * z)
      }

      ForEach(Array(card.layout.rules.enumerated()), id: \.offset) { _, rule in
        Rectangle()
          .fill(Color.primary.opacity(0.8))
          .frame(width: rule.width * z, height: max(1.0, rule.thickness * z))
          .offset(x: rule.x * z, y: rule.y * z)
      }

      ForEach(Array(card.layout.runs.enumerated()), id: \.offset) { _, run in
        let baselineY =
          (run.y + CanvasCardMetrics.baselineFromTop(kind: run.kind, fontSize: run.font_size)) * z
        Color.clear
          .frame(width: 0, height: 0)
          .overlay(
            Text(run.text)
              .font(runFont(run, voice: card.style.font, zoom: z))
              .foregroundStyle(run.kind == "math_fallback" ? Color.red : Color.primary)
              .fixedSize(),
            alignment: Alignment(horizontal: .leading, vertical: .firstTextBaseline)
          )
          .offset(x: run.x * z, y: baselineY)
      }
    }
    .frame(width: cardW, height: cardH, alignment: .topLeading)
    .rotationEffect(.radians(card.rotation_rad), anchor: .center)
    .offset(x: card.screen_x, y: card.screen_y)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(card.layout.spoken_text.isEmpty ? "Empty card" : card.layout.spoken_text)
  }

  private func runFont(_ run: CanvasLayoutRun, voice: String, zoom: Double) -> Font {
    let resolvedVoice: String = switch run.kind {
    case "code", "math_fallback": "mono"
    case "heading": voice == "serif" ? "sans" : voice
    default: voice
    }
    return CanvasFonts.swiftUIFont(
      voice: resolvedVoice,
      size: CGFloat(max(1.0, run.font_size * zoom)),
      bold: run.bold,
      italic: run.italic
    )
  }
}
