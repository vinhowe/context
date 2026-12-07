// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

import Foundation

enum CanvasActionCheckKind: String, Codable, Equatable, Sendable {
  case checkbox
  case radio
}

enum CanvasToastTone: String, Codable, Equatable, Sendable {
  case neutral
  case blocked
}

enum CanvasImageAssetKind: String, Codable, Equatable, Sendable {
  case media_image
  case media_pdf_page
  case widget_snapshot
  case widget_html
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

struct CanvasSnapGuide: Codable, Equatable, Sendable {
  let x1: Double
  let y1: Double
  let x2: Double
  let y2: Double
  let is_gap: Bool
}

struct CanvasConnectorHandles: Codable, Equatable, Sendable {
  let start: CanvasScreenPoint
  let end: CanvasScreenPoint
  let start_bound: Bool
  let end_bound: Bool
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
  let is_hidden: Bool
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
  let active_card_style: CanvasCardSurfaceStyle?
  let active_ink_style: CanvasInkStyle?
  let active_section_style: CanvasSectionStyle?
  let active_connector_style: CanvasConnectorStyle?
  let active_media_style: CanvasMediaStyle?
  let active_link_unfurl_style: CanvasLinkUnfurlStyle?
  let active_media_lock: Bool?
  let active_aspect_lock: Bool?
  let can_group: Bool
  let can_ungroup: Bool
  let context_actions: [CanvasContextAction]
  let hover_cursor: String
}

struct CanvasEditSession: Codable, Equatable, Sendable {
  let node_id: String
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let use_upright_lens: Bool
  let zoom: Double
  let text: String
  let caret_utf16: Int
  let style: CanvasCardStyle
  var fill: OklchColor? = nil
}

struct CanvasActionCheckState: Codable, Equatable, Sendable {
  let kind: CanvasActionCheckKind
  let checked: Bool
  let mixed: Bool?
}

struct CanvasActionDescriptor: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let copy_id: String
  let fallback_title: String
  let category: String
  let shortcut: String?
  let enabled: Bool
  let disabled_reason_copy_id: String?
  let check: CanvasActionCheckState?
  var ui_key_input: String? = nil
  var ui_key_mods: UInt8 = 0
  enum CodingKeys: String, CodingKey { case id, copy_id, fallback_title, category, shortcut, enabled, disabled_reason_copy_id, check, ui_key_input, ui_key_mods }
  init(id: String, copy_id: String, fallback_title: String, category: String, shortcut: String? = nil, enabled: Bool, disabled_reason_copy_id: String? = nil, check: CanvasActionCheckState? = nil, ui_key_input: String? = nil, ui_key_mods: UInt8 = 0) {
    self.id = id
    self.copy_id = copy_id
    self.fallback_title = fallback_title
    self.category = category
    self.shortcut = shortcut
    self.enabled = enabled
    self.disabled_reason_copy_id = disabled_reason_copy_id
    self.check = check
    self.ui_key_input = ui_key_input
    self.ui_key_mods = ui_key_mods
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    copy_id = try c.decode(String.self, forKey: .copy_id)
    fallback_title = try c.decode(String.self, forKey: .fallback_title)
    category = try c.decode(String.self, forKey: .category)
    shortcut = try c.decodeIfPresent(String.self, forKey: .shortcut)
    enabled = try c.decode(Bool.self, forKey: .enabled)
    disabled_reason_copy_id = try c.decodeIfPresent(String.self, forKey: .disabled_reason_copy_id)
    check = try c.decodeIfPresent(CanvasActionCheckState.self, forKey: .check)
    ui_key_input = try c.decodeIfPresent(String.self, forKey: .ui_key_input)
    ui_key_mods = try c.decodeIfPresent(UInt8.self, forKey: .ui_key_mods) ?? 0
  }
}

struct CanvasActionToast: Codable, Equatable, Sendable {
  let copy_id: String
  let variant: String?
  let fallback: String
  let tone: CanvasToastTone
}

struct CanvasActionOutcome: Codable, Equatable, Sendable {
  let effect: String
  let handled: Bool
  let prefs_changed: Bool
  let toast: CanvasActionToast?
}

struct CanvasKeyOutcome: Codable, Equatable, Sendable {
  let handled: Bool
  let effect: String
  let action_id: String?
  let space_pan: Bool?
  let prefs_changed: Bool
  let toast: CanvasActionToast?
}

struct CanvasToolPrefsSnapshot: Codable, Equatable, Sendable {
  let pen_presets: [Float]
  let active_pen_preset: Int
  var highlighter_presets: [Float] = [16.0, 24.0, 40.0]
  var active_highlighter_preset: Int = 1
  let eraser_presets: [Float]
  let active_eraser_preset: Int
  let eraser_mode: String
  let color_presets: [OklchColor]
  let active_color_index: Int
  var vim_mode: Bool = false
  enum CodingKeys: String, CodingKey { case pen_presets, active_pen_preset, highlighter_presets, active_highlighter_preset, eraser_presets, active_eraser_preset, eraser_mode, color_presets, active_color_index, vim_mode }
  init(pen_presets: [Float], active_pen_preset: Int, highlighter_presets: [Float] = [16.0, 24.0, 40.0], active_highlighter_preset: Int = 1, eraser_presets: [Float], active_eraser_preset: Int, eraser_mode: String, color_presets: [OklchColor], active_color_index: Int, vim_mode: Bool = false) {
    self.pen_presets = pen_presets
    self.active_pen_preset = active_pen_preset
    self.highlighter_presets = highlighter_presets
    self.active_highlighter_preset = active_highlighter_preset
    self.eraser_presets = eraser_presets
    self.active_eraser_preset = active_eraser_preset
    self.eraser_mode = eraser_mode
    self.color_presets = color_presets
    self.active_color_index = active_color_index
    self.vim_mode = vim_mode
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    pen_presets = try c.decode([Float].self, forKey: .pen_presets)
    active_pen_preset = try c.decode(Int.self, forKey: .active_pen_preset)
    highlighter_presets = try c.decodeIfPresent([Float].self, forKey: .highlighter_presets) ?? [16.0, 24.0, 40.0]
    active_highlighter_preset = try c.decodeIfPresent(Int.self, forKey: .active_highlighter_preset) ?? 1
    eraser_presets = try c.decode([Float].self, forKey: .eraser_presets)
    active_eraser_preset = try c.decode(Int.self, forKey: .active_eraser_preset)
    eraser_mode = try c.decode(String.self, forKey: .eraser_mode)
    color_presets = try c.decode([OklchColor].self, forKey: .color_presets)
    active_color_index = try c.decode(Int.self, forKey: .active_color_index)
    vim_mode = try c.decodeIfPresent(Bool.self, forKey: .vim_mode) ?? false
  }
}

struct CanvasSemanticNode: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let role: String
  let label: String
  let screen_rect: CanvasScreenRect
  let children: [String]
  var source_id: String? = nil
  var target_id: String? = nil
  var heading_level: UInt8? = nil
  var spoken_math: String? = nil
  var math_ml: String? = nil
  var markdown_source: String? = nil
}

struct CanvasSemanticTree: Codable, Equatable, Sendable {
  let reading_order: [CanvasSemanticNode]
  var raw_ink_stroke_count: Int = 0
  enum CodingKeys: String, CodingKey { case reading_order, raw_ink_stroke_count }
  init(reading_order: [CanvasSemanticNode], raw_ink_stroke_count: Int = 0) {
    self.reading_order = reading_order
    self.raw_ink_stroke_count = raw_ink_stroke_count
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    reading_order = try c.decode([CanvasSemanticNode].self, forKey: .reading_order)
    raw_ink_stroke_count = try c.decodeIfPresent(Int.self, forKey: .raw_ink_stroke_count) ?? 0
  }
}

struct CanvasRenderedWidget: Codable, Equatable, Identifiable, Sendable {
  let node_id: String
  let bundle_id: String
  let title: String?
  var html: String? = nil
  var html_hash: UInt64? = nil
  let state_json: String
  var has_snapshot: Bool = false
  let snapshot_data_url: String?
  let summary: String?
  let error_message: String?
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let zoom: Double
  let is_selected: Bool
  let is_interacting: Bool
  var is_paused: Bool = false
  var untrusted: Bool = false
  var id: String { node_id }
  enum CodingKeys: String, CodingKey { case node_id, bundle_id, title, html, html_hash, state_json, has_snapshot, snapshot_data_url, summary, error_message, screen_x, screen_y, screen_width, screen_height, rotation_rad, zoom, is_selected, is_interacting, is_paused, untrusted }
  init(node_id: String, bundle_id: String, title: String? = nil, html: String? = nil, html_hash: UInt64? = nil, state_json: String, has_snapshot: Bool = false, snapshot_data_url: String? = nil, summary: String? = nil, error_message: String? = nil, screen_x: Double, screen_y: Double, screen_width: Double, screen_height: Double, rotation_rad: Double, zoom: Double, is_selected: Bool, is_interacting: Bool, is_paused: Bool = false, untrusted: Bool = false) {
    self.node_id = node_id
    self.bundle_id = bundle_id
    self.title = title
    self.html = html
    self.html_hash = html_hash
    self.state_json = state_json
    self.has_snapshot = has_snapshot
    self.snapshot_data_url = snapshot_data_url
    self.summary = summary
    self.error_message = error_message
    self.screen_x = screen_x
    self.screen_y = screen_y
    self.screen_width = screen_width
    self.screen_height = screen_height
    self.rotation_rad = rotation_rad
    self.zoom = zoom
    self.is_selected = is_selected
    self.is_interacting = is_interacting
    self.is_paused = is_paused
    self.untrusted = untrusted
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    node_id = try c.decode(String.self, forKey: .node_id)
    bundle_id = try c.decode(String.self, forKey: .bundle_id)
    title = try c.decodeIfPresent(String.self, forKey: .title)
    html = try c.decodeIfPresent(String.self, forKey: .html)
    html_hash = try c.decodeIfPresent(UInt64.self, forKey: .html_hash)
    state_json = try c.decode(String.self, forKey: .state_json)
    has_snapshot = try c.decodeIfPresent(Bool.self, forKey: .has_snapshot) ?? false
    snapshot_data_url = try c.decodeIfPresent(String.self, forKey: .snapshot_data_url)
    summary = try c.decodeIfPresent(String.self, forKey: .summary)
    error_message = try c.decodeIfPresent(String.self, forKey: .error_message)
    screen_x = try c.decode(Double.self, forKey: .screen_x)
    screen_y = try c.decode(Double.self, forKey: .screen_y)
    screen_width = try c.decode(Double.self, forKey: .screen_width)
    screen_height = try c.decode(Double.self, forKey: .screen_height)
    rotation_rad = try c.decode(Double.self, forKey: .rotation_rad)
    zoom = try c.decode(Double.self, forKey: .zoom)
    is_selected = try c.decode(Bool.self, forKey: .is_selected)
    is_interacting = try c.decode(Bool.self, forKey: .is_interacting)
    is_paused = try c.decodeIfPresent(Bool.self, forKey: .is_paused) ?? false
    untrusted = try c.decodeIfPresent(Bool.self, forKey: .untrusted) ?? false
  }
}

struct ScreenPeerPresence: Codable, Equatable, Identifiable, Sendable {
  let client_id: String
  let display_name: String
  let is_agent: Bool
  var client_kind: String = "web"
  let screen_x: Double?
  let screen_y: Double?
  let tool: String
  let hue: Float
  var selected_ids: [String] = []
  var focused_node_id: String? = nil
  var id: String { client_id }
  enum CodingKeys: String, CodingKey { case client_id, display_name, is_agent, client_kind, screen_x, screen_y, tool, hue, selected_ids, focused_node_id }
  init(client_id: String, display_name: String, is_agent: Bool, client_kind: String = "web", screen_x: Double? = nil, screen_y: Double? = nil, tool: String, hue: Float, selected_ids: [String] = [], focused_node_id: String? = nil) {
    self.client_id = client_id
    self.display_name = display_name
    self.is_agent = is_agent
    self.client_kind = client_kind
    self.screen_x = screen_x
    self.screen_y = screen_y
    self.tool = tool
    self.hue = hue
    self.selected_ids = selected_ids
    self.focused_node_id = focused_node_id
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    client_id = try c.decode(String.self, forKey: .client_id)
    display_name = try c.decode(String.self, forKey: .display_name)
    is_agent = try c.decode(Bool.self, forKey: .is_agent)
    client_kind = try c.decodeIfPresent(String.self, forKey: .client_kind) ?? "web"
    screen_x = try c.decodeIfPresent(Double.self, forKey: .screen_x)
    screen_y = try c.decodeIfPresent(Double.self, forKey: .screen_y)
    tool = try c.decode(String.self, forKey: .tool)
    hue = try c.decode(Float.self, forKey: .hue)
    selected_ids = try c.decodeIfPresent([String].self, forKey: .selected_ids) ?? []
    focused_node_id = try c.decodeIfPresent(String.self, forKey: .focused_node_id)
  }
}

struct CanvasImageAssetDescriptor: Codable, Equatable, Sendable {
  let texture_id: UInt32
  let kind: CanvasImageAssetKind
  var node_id: String? = nil
  let sha256: String?
  let mime: String?
  let page_index: UInt32?
  let data_url: String?
  var data_url_hash: UInt64? = nil
  let world_width: Double
  let world_height: Double
  let target_px_w: UInt32
  let target_px_h: UInt32
}

struct BoardSummary: Codable, Equatable, Hashable, Identifiable, Sendable {
  let id: String
  let title: String
  let parent_folder_id: String?
  let tags: [String]
  let archived: Bool
  let server_seq: Int
  let node_count: Int
  let created_at_ms: Int64
  let updated_at_ms: Int64
}

struct FolderSummary: Codable, Equatable, Hashable, Identifiable, Sendable {
  let id: String
  let name: String
  let parent_folder_id: String?
  let sort_order: Int
  let board_count: Int
  let created_at_ms: Int64
  let updated_at_ms: Int64
}

struct BoardSearchHit: Codable, Equatable, Hashable, Identifiable, Sendable {
  let board_id: String
  let board_title: String
  let parent_folder_id: String?
  let tags: [String]
  let archived: Bool
  let snippet: String
  let rank: Double
  var id: String { board_id }
}

struct DeleteResult: Codable, Equatable, Sendable {
  let ok: Bool
  let deleted_id: String
}

struct ApiErrorBody: Codable, Equatable, Sendable {
  let error: String
}
