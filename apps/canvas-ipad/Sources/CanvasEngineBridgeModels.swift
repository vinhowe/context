import Foundation
import GameController
import Observation
import SwiftUI
import UIKit

enum CanvasToolMode: UInt8, Sendable {
  case select = 0
  case ink = 1
  case eraser = 2
  case hand = 3
  case text = 4
  case lasso = 5
  case section = 6
  case connector = 7
  case card = 8
}

enum CanvasEraserMode: UInt8, Sendable {
  case vectorSplit = 0
  case wholeStroke = 1
}

enum CanvasActionCheckKind: String, Codable, Equatable, Sendable {
  case checkbox
  case radio
}

struct CanvasActionCheckState: Codable, Equatable, Sendable {
  let kind: CanvasActionCheckKind
  let checked: Bool
  let mixed: Bool?

  var isMixed: Bool { mixed ?? false }
}

/// Mirror of Rust `canvas_engine::ActionDescriptor` returned by `canvas_search_actions_json`.
struct CanvasActionDescriptor: Codable, Identifiable, Equatable, Sendable {
  let id: String
  let copy_id: String
  let fallback_title: String
  let category: String
  let shortcut: String?
  let enabled: Bool
  let disabled_reason_copy_id: String?
  let check: CanvasActionCheckState?
  let ui_key_input: String?
  let ui_key_mods: UInt8
}

/// Perceptual OKLCH color matching `canvas_math::Oklch` and `Shaders.metal`.
struct OklchColor: Codable, Equatable, Hashable, Sendable {
  var l: Float
  var c: Float
  var h: Float
  var a: Float

  init(l: Float, c: Float, h: Float, a: Float = 1.0) {
    self.l = l
    self.c = c
    self.h = h
    self.a = a
  }

  enum CodingKeys: String, CodingKey {
    case l, c, h, a
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    l = try container.decode(Float.self, forKey: .l)
    c = try container.decode(Float.self, forKey: .c)
    h = try container.decode(Float.self, forKey: .h)
    a = try container.decodeIfPresent(Float.self, forKey: .a) ?? 1.0
  }

  var swiftUIColor: Color {
    let alpha = Double(max(0, min(1, self.a)))
    if c == 0 {
      let s = Double(Self.linearToSrgb(l * l * l))
      return Color(.displayP3, red: s, green: s, blue: s, opacity: alpha)
    }
    let rad = h * 0.01745329252
    let aOk = c * cos(rad)
    let bOk = c * sin(rad)
    let l_ = l + 0.39633778 * aOk + 0.21580376 * bOk
    let m_ = l - 0.10556135 * aOk - 0.06385417 * bOk
    let s_ = l - 0.08948418 * aOk - 1.2914855 * bOk
    let l3 = l_ * l_ * l_
    let m3 = m_ * m_ * m_
    let s3 = s_ * s_ * s_
    let rSrgb = 4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3
    let gSrgb = -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3
    let bSrgb = -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3
    let rP3 = 0.82246197 * rSrgb + 0.17753803 * gSrgb
    let gP3 = 0.03319420 * rSrgb + 0.96680580 * gSrgb
    let bP3 = 0.01708263 * rSrgb + 0.07239744 * gSrgb + 0.91051993 * bSrgb
    return Color(
      .displayP3,
      red: Double(Self.linearToSrgb(rP3)),
      green: Double(Self.linearToSrgb(gP3)),
      blue: Double(Self.linearToSrgb(bP3)),
      opacity: alpha
    )
  }

  static func fromUIColor(_ uiColor: UIColor) -> OklchColor {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 1
    uiColor.getRed(&r, green: &g, blue: &b, alpha: &a)
    let rLin = srgbToLinear(Float(r))
    let gLin = srgbToLinear(Float(g))
    let bLin = srgbToLinear(Float(b))
    let l = cbrtf(max(0, 0.41222147 * rLin + 0.53633254 * gLin + 0.051445993 * bLin))
    let m = cbrtf(max(0, 0.2119035 * rLin + 0.68069955 * gLin + 0.10739696 * bLin))
    let s = cbrtf(max(0, 0.08830246 * rLin + 0.28171884 * gLin + 0.6299787 * bLin))
    let okL = 0.21045426 * l + 0.7936178 * m - 0.004072047 * s
    let okA = 1.9779985 * l - 2.4285922 * m + 0.4505937 * s
    let okB = 0.025904037 * l + 0.78277177 * m - 0.80867577 * s
    let chroma = hypot(okA, okB)
    var hue = atan2(okB, okA) * 57.2957795
    if hue < 0 { hue += 360 }
    return OklchColor(l: max(0, min(1, okL)), c: max(0, min(0.4, chroma)), h: hue)
  }

  private static func linearToSrgb(_ v: Float) -> Float {
    let clamped = max(0, min(1, v))
    return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * pow(clamped, 1.0 / 2.4) - 0.055
  }

  private static func srgbToLinear(_ v: Float) -> Float {
    let clamped = max(0, min(1, v))
    return clamped <= 0.04045 ? clamped / 12.92 : pow((clamped + 0.055) / 1.055, 2.4)
  }
}

/// Mirror of Rust `canvas_schema::ToolPreferences` synced via `/api/prefs`.
struct CanvasToolPrefsSnapshot: Codable, Equatable, Sendable {
  let pen_presets: [Float]
  let active_pen_preset: Int
  let eraser_presets: [Float]
  let active_eraser_preset: Int
  let eraser_mode: String
  let color_presets: [OklchColor]
  let active_color_index: Int
}

struct CanvasSemanticNode: Codable, Identifiable, Equatable, Sendable {
  let id: String
  let role: String
  let label: String
  let screen_rect: CanvasScreenRect
  let children: [String]
  let source_id: String?
  let target_id: String?
  let heading_level: UInt8?
  let spoken_math: String?
  let math_ml: String?
  let markdown_source: String?
}

struct CanvasSemanticTree: Codable, Equatable, Sendable {
  let reading_order: [CanvasSemanticNode]
}

struct CanvasRenderedWidget: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let bundle_id: String
  let title: String?
  let html: String?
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

  enum CodingKeys: String, CodingKey {
    case node_id, bundle_id, title, html, html_hash, state_json, has_snapshot
    case snapshot_data_url, summary, error_message
    case screen_x, screen_y, screen_width, screen_height, rotation_rad, zoom
    case is_selected, is_interacting, is_paused, untrusted
  }

  init(
    node_id: String,
    bundle_id: String,
    title: String?,
    html: String?,
    html_hash: UInt64? = nil,
    state_json: String,
    has_snapshot: Bool = false,
    snapshot_data_url: String?,
    summary: String?,
    error_message: String?,
    screen_x: Double,
    screen_y: Double,
    screen_width: Double,
    screen_height: Double,
    rotation_rad: Double,
    zoom: Double,
    is_selected: Bool,
    is_interacting: Bool,
    is_paused: Bool = false,
    untrusted: Bool = false
  ) {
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

  var id: String { node_id }

  var hasHtmlContent: Bool {
    if let h = html_hash, h != 0 { return true }
    guard let raw = html else { return false }
    return !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  func withHtml(_ resolvedHtml: String?) -> CanvasRenderedWidget {
    CanvasRenderedWidget(
      node_id: node_id,
      bundle_id: bundle_id,
      title: title,
      html: resolvedHtml,
      html_hash: html_hash,
      state_json: state_json,
      has_snapshot: has_snapshot,
      snapshot_data_url: snapshot_data_url,
      summary: summary,
      error_message: error_message,
      screen_x: screen_x,
      screen_y: screen_y,
      screen_width: screen_width,
      screen_height: screen_height,
      rotation_rad: rotation_rad,
      zoom: zoom,
      is_selected: is_selected,
      is_interacting: is_interacting,
      is_paused: is_paused,
      untrusted: untrusted
    )
  }
}

struct CanvasPendingOcrStroke: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let bounds: CanvasScreenRect
  let origin: CanvasScreenPoint
  let base_width: Float
  let abs_points: [CanvasScreenPoint]
  let created_at_ms: Int64
  let ocr_updated_at_ms: Int64?

  var id: String { node_id }
}

struct CanvasInkOcrPayload: Codable, Equatable, Sendable {
  let node_id: String
  let ocr_text: String
  let confidence: Float
  let lang: String?
  let updated_at_ms: Int64
}

enum CanvasMediaLockState: Equatable, Sendable {
  case none
  case unlocked
  case locked
  case mixed
}

enum CanvasImageAssetKind: String, Codable, Equatable, Sendable {
  case media_image
  case media_pdf_page
  case widget_snapshot
  case widget_html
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

enum CanvasMediaSourceSpec: Encodable, Sendable {
  case image(blob: String, mime: String)
  case pdfPage(blob: String, pageIndex: UInt32)

  private enum CodingKeys: String, CodingKey {
    case kind, blob, mime, page_index
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .image(let blob, let mime):
      try container.encode("image", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(mime, forKey: .mime)
    case .pdfPage(let blob, let pageIndex):
      try container.encode("pdf_page", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(pageIndex, forKey: .page_index)
    }
  }
}

struct CanvasMediaCreateItem: Encodable, Sendable {
  let source: CanvasMediaSourceSpec
  let width: Double
  let height: Double
  let x: Double?
  let y: Double?
  let is_locked: Bool?

  init(
    source: CanvasMediaSourceSpec,
    width: Double,
    height: Double,
    x: Double? = nil,
    y: Double? = nil,
    is_locked: Bool? = nil
  ) {
    self.source = source
    self.width = width
    self.height = height
    self.x = x
    self.y = y
    self.is_locked = is_locked
  }
}

struct CanvasMediaCreateRequest: Encodable {
  let items: [CanvasMediaCreateItem]
  let screen_x: Double?
  let screen_y: Double?
  let gap: Double
  let select_created: Bool
}

/// Adaptive canvas surface matching Web `--color-surface`:
/// pure white (`oklch(1 0 0)`) in light mode and elevated charcoal (`oklch(0.205 0 0)`) in dark mode.
enum CanvasSurfaceColors {
  static let cardSurface = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark ? UIColor(white: 0.13, alpha: 1.0) : .white
    }
  )
}

struct WidgetRefreshKey: Equatable, Sendable {
  let originX: Double
  let originY: Double
  let zoom: Double
  let viewportW: Double
  let viewportH: Double
  let imageAssetsEpoch: UInt64
  let semanticHash: UInt64
  let overlayFlags: UInt32
  let nodeCount: Int
  let hasActiveWidget: Bool
}

func withOptionalCString<R>(_ value: String?, _ body: (UnsafePointer<CChar>?) -> R) -> R {
  if let value {
    return value.withCString { body($0) }
  }
  return body(nil)
}

