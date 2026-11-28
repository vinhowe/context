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
  let color: OklchColor
  let base_width: Float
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
  let creating_text: CanvasScreenRect?
  let snap_guides: [CanvasSnapGuide]
  let active_text_style: CanvasCardStyle?
  let active_ink_style: CanvasInkStyle?
  let context_actions: [CanvasContextAction]
  let hover_cursor: String

  static let empty = CanvasSelectionOverlay(
    selected_ids: [],
    selection_box: nil,
    handles: [],
    rotate_handle: nil,
    hover_box: nil,
    marquee: nil,
    creating_text: nil,
    snap_guides: [],
    active_text_style: nil,
    active_ink_style: nil,
    context_actions: [],
    hover_cursor: "default"
  )
}

/// Renders Rust-projected selection outlines, 8 resize handles, rotate knob, marquee, and smart snap guides.
struct SelectionOverlayView: View {
  let overlay: CanvasSelectionOverlay
  let isEditing: Bool

  var body: some View {
    ZStack(alignment: .topLeading) {
      if !isEditing, let hb = overlay.hover_box {
        Rectangle()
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

        if let nHandle = overlay.handles.first(where: { $0.kind == "n" }),
          let rot = overlay.rotate_handle
        {
          Path { p in
            p.move(to: CGPoint(x: nHandle.x, y: nHandle.y))
            p.addLine(to: CGPoint(x: rot.x, y: rot.y))
          }
          .stroke(Color.primary.opacity(0.6), lineWidth: 1)
        }

        ForEach(overlay.handles) { h in
          RoundedRectangle(cornerRadius: 2.5, style: .continuous)
            .fill(Color(uiColor: .systemBackground))
            .overlay(
              RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                .strokeBorder(Color.primary, lineWidth: 1.5)
            )
            .frame(width: 11, height: 11)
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
}
