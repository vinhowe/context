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
