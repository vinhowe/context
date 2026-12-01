import SwiftUI

struct CanvasCardStyle: Codable, Equatable, Sendable {
  let chrome: String
  let sizing: String
  let align: String
  let font: String
  let base_font_size: Double

  static let defaultCard = CanvasCardStyle(
    chrome: "card",
    sizing: "auto_height",
    align: "left",
    font: "serif",
    base_font_size: 14.0
  )
}

/// Multi-selection aggregated typography state (`nil` = mixed across selected text nodes).
struct CanvasTextStyle: Codable, Equatable, Sendable {
  let sizing: String?
  let align: String?
  let font: String?
  let base_font_size: Double?

  init(cardStyle: CanvasCardStyle) {
    self.sizing = cardStyle.sizing
    self.align = cardStyle.align
    self.font = cardStyle.font
    self.base_font_size = cardStyle.base_font_size
  }
}

struct CanvasScreenBox: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let rotation_rad: Double
}

struct CanvasScreenHandle: Codable, Equatable, Identifiable, Sendable {
  let kind: String
  let x: Double
  let y: Double
  var id: String { kind }
}

struct CanvasScreenPoint: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
}

struct CanvasScreenRect: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct CanvasSnapGuide: Codable, Equatable, Sendable {
  let x1: Double
  let y1: Double
  let x2: Double
  let y2: Double
  let is_gap: Bool
}

struct CanvasInkStyle: Codable, Equatable, Sendable {
  let color: OklchColor?
  let base_width: Float?
}

struct CanvasConnectorHandles: Codable, Equatable, Sendable {
  let start: CanvasScreenPoint
  let end: CanvasScreenPoint
  let start_bound: Bool
  let end_bound: Bool
}

struct CanvasSectionStyle: Codable, Equatable, Sendable {
  let fill: OklchColor?
}

struct CanvasConnectorStyle: Codable, Equatable, Sendable {
  let color: OklchColor?
  let width: Float?
  let start_cap: String?
  let end_cap: String?
}

struct CanvasVisibleSection: Codable, Equatable, Identifiable, Sendable {
  let node_id: String
  let title: String
  let fill: OklchColor
  let header_x: Double
  let header_y: Double
  let header_width: Double
  let header_height: Double
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let zoom: Double
  let is_selected: Bool
  var id: String { node_id }
}

struct CanvasVisibleConnector: Codable, Equatable, Identifiable, Sendable {
  let node_id: String
  let label: String?
  let mid_x: Double
  let mid_y: Double
  let color: OklchColor
  let zoom: Double
  let is_selected: Bool
  var id: String { node_id }
}

struct CanvasContextAction: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let copy_id: String
  let fallback_title: String
  let shortcut: String?
  let destructive: Bool
}

struct CanvasSelectionOverlay: Codable, Equatable, Sendable {
  let selected_ids: [String]
  let selection_box: CanvasScreenBox?
  let handles: [CanvasScreenHandle]
  let rotate_handle: CanvasScreenPoint?
  let hover_box: CanvasScreenBox?
  let marquee: CanvasScreenRect?
  let lasso_polygon: [CanvasScreenPoint]
  let creating_text: CanvasScreenRect?
  let creating_card: CanvasScreenRect?
  let creating_section: CanvasScreenRect?
  let connector_handles: CanvasConnectorHandles?
  let connector_snap_point: CanvasScreenPoint?
  let snap_guides: [CanvasSnapGuide]
  let active_text_style: CanvasTextStyle?
  let active_ink_style: CanvasInkStyle?
  let active_section_style: CanvasSectionStyle?
  let active_connector_style: CanvasConnectorStyle?
  let active_media_lock: Bool?
  let active_aspect_lock: Bool?
  let can_group: Bool
  let can_ungroup: Bool
  let context_actions: [CanvasContextAction]
  let hover_cursor: String

  static let empty = CanvasSelectionOverlay(
    selected_ids: [],
    selection_box: nil,
    handles: [],
    rotate_handle: nil,
    hover_box: nil,
    marquee: nil,
    lasso_polygon: [],
    creating_text: nil,
    creating_card: nil,
    creating_section: nil,
    connector_handles: nil,
    connector_snap_point: nil,
    snap_guides: [],
    active_text_style: nil,
    active_ink_style: nil,
    active_section_style: nil,
    active_connector_style: nil,
    active_media_lock: nil,
    active_aspect_lock: nil,
    can_group: false,
    can_ungroup: false,
    context_actions: [],
    hover_cursor: "default"
  )
}
