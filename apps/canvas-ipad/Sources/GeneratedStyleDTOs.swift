// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

import Foundation

struct CanvasCardStroke: Codable, Equatable, Sendable {
  let color: OklchColor
  let width: Float
}

struct CanvasCardStyle: Codable, Equatable, Sendable {
  let chrome: String
  let sizing: String
  let align: String
  var vertical_align: String = "top"
  let font: String
  let base_font_size: Double
  var text_color: OklchColor? = nil
  var shape: String = "rect"
  var stroke: CanvasCardStroke? = nil
  enum CodingKeys: String, CodingKey { case chrome, sizing, align, vertical_align, font, base_font_size, text_color, shape, stroke }
  init(chrome: String, sizing: String, align: String, vertical_align: String = "top", font: String, base_font_size: Double, text_color: OklchColor? = nil, shape: String = "rect", stroke: CanvasCardStroke? = nil) {
    self.chrome = chrome
    self.sizing = sizing
    self.align = align
    self.vertical_align = vertical_align
    self.font = font
    self.base_font_size = base_font_size
    self.text_color = text_color
    self.shape = shape
    self.stroke = stroke
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    chrome = try c.decode(String.self, forKey: .chrome)
    sizing = try c.decode(String.self, forKey: .sizing)
    align = try c.decode(String.self, forKey: .align)
    vertical_align = try c.decodeIfPresent(String.self, forKey: .vertical_align) ?? "top"
    font = try c.decode(String.self, forKey: .font)
    base_font_size = try c.decode(Double.self, forKey: .base_font_size)
    text_color = try c.decodeIfPresent(OklchColor.self, forKey: .text_color)
    shape = try c.decodeIfPresent(String.self, forKey: .shape) ?? "rect"
    stroke = try c.decodeIfPresent(CanvasCardStroke.self, forKey: .stroke)
  }
}

struct CanvasCardSurfaceStyle: Codable, Equatable, Sendable {
  let fill: OklchColor?
  let shape: String?
  let vertical_align: String?
  let stroke_color: OklchColor?
  let stroke_width: Float?
}

struct CanvasTextStyle: Codable, Equatable, Sendable {
  let sizing: String?
  let align: String?
  let font: String?
  let base_font_size: Double?
}

struct CanvasInkStyle: Codable, Equatable, Sendable {
  let color: OklchColor?
  let base_width: Float?
}

struct CanvasSectionStyle: Codable, Equatable, Sendable {
  let fill: OklchColor?
  let is_hidden: Bool?
}

struct CanvasConnectorStyle: Codable, Equatable, Sendable {
  let color: OklchColor?
  let width: Float?
  let start_cap: String?
  let end_cap: String?
  let routing: String?
}

struct CanvasMediaStyle: Codable, Equatable, Sendable {
  let frame: String?
  let is_cropped: Bool?
  let is_cropping: Bool
}

struct CanvasLinkUnfurlStyle: Codable, Equatable, Sendable {
  let size: String?
}
