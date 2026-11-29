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
    can_group: false,
    can_ungroup: false,
    context_actions: [],
    hover_cursor: "default"
  )
}

/// Renders Rust-projected selection outlines, 4 corner resize handles, rotate knob, marquee, and smart snap guides.
struct SelectionOverlayView: View {
  let overlay: CanvasSelectionOverlay
  let isEditing: Bool

  var body: some View {
    ZStack(alignment: .topLeading) {
      if !isEditing, let hb = overlay.hover_box {
        RoundedRectangle(cornerRadius: 2, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.32), lineWidth: 1)
          .frame(width: hb.width, height: hb.height)
          .rotationEffect(.radians(hb.rotation_rad), anchor: .center)
          .offset(x: hb.x, y: hb.y)
      }

      if !isEditing, let sb = overlay.selection_box {
        Rectangle()
          .strokeBorder(Color.primary.opacity(0.85), lineWidth: 1.5)
          .frame(width: sb.width, height: sb.height)
          .rotationEffect(.radians(sb.rotation_rad), anchor: .center)
          .offset(x: sb.x, y: sb.y)

        if let nw = overlay.handles.first(where: { $0.kind == "nw" }),
          let ne = overlay.handles.first(where: { $0.kind == "ne" }),
          let rot = overlay.rotate_handle
        {
          Path { p in
            p.move(to: CGPoint(x: (nw.x + ne.x) * 0.5, y: (nw.y + ne.y) * 0.5))
            p.addLine(to: CGPoint(x: rot.x, y: rot.y))
          }
          .stroke(Color.primary.opacity(0.6), lineWidth: 1)
        }

        ForEach(overlay.handles) { h in
          RoundedRectangle(cornerRadius: 2.5, style: .continuous)
            .fill(CanvasSurfaceColors.cardSurface)
            .overlay(
              RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                .strokeBorder(Color.primary, lineWidth: 1.5)
            )
            .frame(width: 11, height: 11)
            .rotationEffect(.radians(sb.rotation_rad))
            .position(x: h.x, y: h.y)
        }

        if let rot = overlay.rotate_handle {
          ZStack {
            Circle()
              .fill(Color(uiColor: .systemBackground))
              .overlay(Circle().strokeBorder(Color.primary, lineWidth: 1.5))
              .shadow(color: .black.opacity(0.14), radius: 3, y: 1)
            Image(systemName: "arrow.clockwise")
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(Color.primary)
          }
          .frame(width: 22, height: 22)
          .position(x: rot.x, y: rot.y)
        }
      }

      if let mq = overlay.marquee {
        Rectangle()
          .fill(Color.primary.opacity(0.08))
          .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.6), lineWidth: 1))
          .frame(width: mq.width, height: mq.height)
          .offset(x: mq.x, y: mq.y)
      }

      if let ct = overlay.creating_text {
        Rectangle()
          .fill(Color.primary.opacity(0.04))
          .overlay(
            Rectangle()
              .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
              .foregroundStyle(Color.primary.opacity(0.55))
          )
          .frame(width: ct.width, height: ct.height)
          .offset(x: ct.x, y: ct.y)
      }

      if let cc = overlay.creating_card {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(CanvasSurfaceColors.cardSurface.opacity(0.65))
          .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [5, 3]))
              .foregroundStyle(Color.primary.opacity(0.6))
          )
          .frame(width: cc.width, height: cc.height)
          .offset(x: cc.x, y: cc.y)
      }

      if let cs = overlay.creating_section {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(Color.primary.opacity(0.06))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [5, 3]))
              .foregroundStyle(Color.primary.opacity(0.6))
          )
          .frame(width: cs.width, height: cs.height)
          .offset(x: cs.x, y: cs.y)
      }

      if overlay.lasso_polygon.count >= 2 {
        Path { p in
          if let first = overlay.lasso_polygon.first {
            p.move(to: CGPoint(x: first.x, y: first.y))
            for pt in overlay.lasso_polygon.dropFirst() {
              p.addLine(to: CGPoint(x: pt.x, y: pt.y))
            }
            p.closeSubpath()
          }
        }
        .fill(Color.primary.opacity(0.06))
        .overlay(
          Path { p in
            if let first = overlay.lasso_polygon.first {
              p.move(to: CGPoint(x: first.x, y: first.y))
              for pt in overlay.lasso_polygon.dropFirst() {
                p.addLine(to: CGPoint(x: pt.x, y: pt.y))
              }
              p.closeSubpath()
            }
          }
          .stroke(Color.primary.opacity(0.75), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
        )
      }

      if !isEditing, let ch = overlay.connector_handles {
        connectorHandleView(point: ch.start, bound: ch.start_bound)
        connectorHandleView(point: ch.end, bound: ch.end_bound)
      }

      if let sp = overlay.connector_snap_point {
        Circle()
          .fill(Color.blue.opacity(0.25))
          .overlay(Circle().strokeBorder(Color.blue, lineWidth: 2))
          .frame(width: 14, height: 14)
          .position(x: sp.x, y: sp.y)
      }

      if !overlay.snap_guides.isEmpty {
        Canvas { ctx, _ in
          for g in overlay.snap_guides {
            var p = Path()
            p.move(to: CGPoint(x: g.x1, y: g.y1))
            p.addLine(to: CGPoint(x: g.x2, y: g.y2))
            let color = g.is_gap ? Color.red.opacity(0.85) : Color.blue.opacity(0.85)
            let style = g.is_gap ? StrokeStyle(lineWidth: 1, dash: [4, 3]) : StrokeStyle(lineWidth: 1)
            ctx.stroke(p, with: .color(color), style: style)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }

  private func connectorHandleView(point: CanvasScreenPoint, bound: Bool) -> some View {
    Circle()
      .fill(bound ? Color.primary : Color(uiColor: .systemBackground))
      .overlay(Circle().strokeBorder(Color.primary, lineWidth: 1.5))
      .frame(width: 13, height: 13)
      .position(x: point.x, y: point.y)
  }
}
