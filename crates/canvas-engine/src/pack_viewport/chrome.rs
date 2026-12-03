use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::shapes::foreground_oklch;
use super::text_emit::InlineDraw;
use crate::frame::{RectOpSpec, push_rect_op_with_mode, safe_linear_srgb, surface_oklch};
use crate::select::{FrameSelectionChrome, ScreenBox, ScreenHandle, ScreenSnapGuide};
use crate::state::{InputModality, SelectionHandleHit, ToolState};
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, Node, NodeKind, TextFont};
use canvas_sync::TextCrdt;
use ratex_types::path_command::PathCommand;

const PEER_DART_PATH_HASH: u64 = 0x5045_4552_4441_5254;

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn pack_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let is_editing = matches!(
            self.env.tool,
            ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
        );
        if !is_editing {
            self.pack_resting_selection_chrome(chrome);
        }
        self.pack_active_tool_previews(chrome);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU chrome f32")]
    fn pack_resting_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);

        if let Some(hb) = &chrome.hover_box {
            let hovered = self
                .env
                .hovered_node
                .and_then(|id| self.env.scene.doc.nodes.get(id));
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: screen_box_to_world(hb, self.env.camera, zoom),
                    rotation_rad: hb.rotation_rad,
                    color: safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.30)),
                    corner_radius: hover_box_corner_radius(hovered, zoom),
                    stroke_width: (1.0 / zoom) as f32,
                    stroke_mode: 1.0,
                },
                self.env.camera,
            );
        }
        if let Some(sb) = &chrome.selection_box {
            self.pack_selection_box_and_handles(sb, &chrome.handles);
        }
        if let Some(rh) = chrome.rotate_handle {
            let c = self.env.camera.screen_to_world(rh);
            let dia = 28.0 / zoom;
            self.emit_filled_bordered_rect(
                Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
                0.0,
                (
                    safe_linear_srgb(surf),
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.25)),
                ),
                ((14.0 / zoom) as f32, (1.0 / zoom) as f32),
            );
            self.emit_rotate_cw_icon(c, zoom, safe_linear_srgb(fg));
        }
        self.pack_connector_selection_chrome(chrome);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU handles f32")]
    fn pack_selection_box_and_handles(&mut self, sb: &ScreenBox, handles: &[ScreenHandle]) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: screen_box_to_world(sb, self.env.camera, zoom),
                rotation_rad: sb.rotation_rad,
                color: safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.85)),
                corner_radius: 0.0,
                stroke_width: (1.5 / zoom) as f32,
                stroke_mode: 1.0,
            },
            self.env.camera,
        );
        let (h_px, r_px, b_px) = match self.env.input_modality {
            InputModality::Fine => (8.0, 1.5, 1.0),
            InputModality::Coarse => (11.0, 2.5, 1.5),
        };
        let h_w = h_px / zoom;
        let fill_lin = safe_linear_srgb(surf);
        let border_lin = safe_linear_srgb(fg);
        for h in handles {
            let c = self.env.camera.screen_to_world(Vec2::new(h.x, h.y));
            self.emit_filled_bordered_rect(
                Rect::new(c.x - h_w * 0.5, c.y - h_w * 0.5, h_w, h_w),
                sb.rotation_rad,
                (fill_lin, border_lin),
                ((r_px / zoom) as f32, (b_px / zoom) as f32),
            );
        }
    }

    fn pack_connector_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        self.pack_connector_target_chrome(chrome);
        self.pack_connector_handles_chrome(chrome);
        self.pack_connector_snap_chrome(chrome);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU handles f32")]
    fn pack_connector_target_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let surf_lin = safe_linear_srgb(surface_oklch(self.env.is_dark));

        if let Some(tb) = &chrome.connector_target_box {
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: screen_box_to_world(tb, self.env.camera, zoom),
                    rotation_rad: tb.rotation_rad,
                    color: safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 0.72)),
                    corner_radius: (8.0 / zoom) as f32,
                    stroke_width: (1.5 / zoom) as f32,
                    stroke_mode: 1.0,
                },
                self.env.camera,
            );
        }
        if !chrome.connector_target_ports.is_empty() {
            let port_dia = 7.0 / zoom;
            let port_rad = (3.5 / zoom) as f32;
            let port_bw = (1.25 / zoom) as f32;
            let port_border = safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 0.80));
            for &pt in &chrome.connector_target_ports {
                let c = self.env.camera.screen_to_world(pt);
                self.emit_filled_bordered_rect(
                    Rect::new(
                        c.x - port_dia * 0.5,
                        c.y - port_dia * 0.5,
                        port_dia,
                        port_dia,
                    ),
                    0.0,
                    (surf_lin, port_border),
                    (port_rad, port_bw),
                );
            }
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU handles f32")]
    fn pack_connector_handles_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let Some(ch) = chrome.connector_handles else {
            return;
        };
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf_lin = safe_linear_srgb(surface_oklch(self.env.is_dark));
        let fg_lin = safe_linear_srgb(fg);
        let accent_lin = safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 1.0));
        let dia_px = match self.env.input_modality {
            InputModality::Fine => 9.0,
            InputModality::Coarse => 12.0,
        };
        let dia = dia_px / zoom;
        let rad = (dia_px * 0.5 / zoom) as f32;
        let endpoints = [
            (ch.start, ch.start_bound, SelectionHandleHit::ConnectorStart),
            (ch.end, ch.end_bound, SelectionHandleHit::ConnectorEnd),
        ];
        for (pt, bound, kind) in endpoints {
            let c = self.env.camera.screen_to_world(pt);
            if chrome.hovered_connector_handle == Some(kind) {
                let halo = (dia_px + 7.0) / zoom;
                let halo_col = if bound {
                    Oklch::new(0.62, 0.19, 255.0, 0.22)
                } else {
                    Oklch::new(fg.l, fg.c, fg.h, 0.18)
                };
                self.emit_circle_fill(c, halo, halo_col);
            }
            let (border_col, bw_px) = if bound {
                (accent_lin, 1.75)
            } else {
                (fg_lin, 1.5)
            };
            self.emit_filled_bordered_rect(
                Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
                0.0,
                (surf_lin, border_col),
                (rad, (bw_px / zoom) as f32),
            );
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU handles f32")]
    fn pack_connector_snap_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let Some(sp) = chrome.connector_snap_point else {
            return;
        };
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let c = self.env.camera.screen_to_world(sp);
        self.emit_circle_fill(c, 18.0 / zoom, Oklch::new(0.62, 0.19, 255.0, 0.20));
        let dia = 10.0 / zoom;
        self.emit_filled_bordered_rect(
            Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
            0.0,
            (
                safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 1.0)),
                safe_linear_srgb(surface_oklch(self.env.is_dark)),
            ),
            ((5.0 / zoom) as f32, (1.5 / zoom) as f32),
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU circle f32")]
    fn emit_circle_fill(&mut self, center: Vec2, dia: f64, color: Oklch) {
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: Rect::new(center.x - dia * 0.5, center.y - dia * 0.5, dia, dia),
                rotation_rad: 0.0,
                color: safe_linear_srgb(color),
                corner_radius: (dia * 0.5) as f32,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU preview f32")]
    fn pack_active_tool_previews(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);

        if let Some(mq) = chrome.marquee {
            let wr = screen_rect_to_world(mq, self.env.camera, zoom);
            self.emit_filled_bordered_rect(
                wr,
                0.0,
                (
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.08)),
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.60)),
                ),
                (0.0, (1.0 / zoom) as f32),
            );
        }
        if let Some(ct) = chrome.creating_text {
            self.emit_creating_box(
                ct,
                0.0,
                Oklch::new(fg.l, fg.c, fg.h, 0.04),
                ((4.0, 3.0), 0.55),
            );
        }
        if let Some(cc) = chrome.creating_card {
            self.emit_creating_box(
                cc,
                (10.0 / zoom) as f32,
                Oklch::new(surf.l, surf.c, surf.h, 0.65),
                ((5.0, 3.0), 0.60),
            );
        }
        if let Some(cs) = chrome.creating_section {
            self.emit_creating_box(
                cs,
                (12.0 / zoom) as f32,
                Oklch::new(fg.l, fg.c, fg.h, 0.06),
                ((5.0, 3.0), 0.60),
            );
        }
        if chrome.lasso_polygon.len() >= 2 {
            let world_pts: Vec<Vec2> = chrome
                .lasso_polygon
                .iter()
                .map(|&p| self.env.camera.screen_to_world(p))
                .collect();
            self.emit_dashed_closed_polyline(
                &world_pts,
                (4.0 / zoom, 3.0 / zoom),
                (0.625 / zoom) as f32,
                safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.72)),
            );
        }
        self.pack_snap_guides(&chrome.snap_guides);
    }

    fn emit_creating_box(
        &mut self,
        screen_rect: Rect,
        corner_radius: f32,
        fill: Oklch,
        dash_and_alpha: ((f64, f64), f32),
    ) {
        let (dash_px, border_alpha) = dash_and_alpha;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let wr = screen_rect_to_world(screen_rect, self.env.camera, zoom);
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: wr,
                rotation_rad: 0.0,
                color: safe_linear_srgb(fill),
                corner_radius,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
        self.emit_dashed_rect(
            wr,
            dash_px,
            (1.0, Oklch::new(fg.l, fg.c, fg.h, border_alpha)),
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU guide f32")]
    fn pack_snap_guides(&mut self, guides: &[ScreenSnapGuide]) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let r = (0.5 / zoom) as f32;
        for g in guides {
            let p1 = self.env.camera.screen_to_world(Vec2::new(g.x1, g.y1));
            let p2 = self.env.camera.screen_to_world(Vec2::new(g.x2, g.y2));
            if g.is_gap {
                let col = safe_linear_srgb(Oklch::new(0.62, 0.21, 25.0, 1.0));
                self.emit_dashed_segment((p1, p2), (3.0 / zoom, 2.0 / zoom), r, col);
            } else {
                let col = safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 1.0));
                self.emit_solid_ink_segments(&[(p1, p2)], r, col);
            }
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU cursor f32")]
    #[expect(clippy::cast_precision_loss, reason = "label char count to f64")]
    pub(super) fn pack_peer_cursors(&mut self) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let peers = self.env.peers.project_screen(self.env.camera);
        for peer in peers {
            let (Some(sx), Some(sy)) = (peer.screen_x, peer.screen_y) else {
                continue;
            };
            if !(sx.is_finite() && sy.is_finite()) {
                continue;
            }
            let tip_world = self.env.camera.screen_to_world(Vec2::new(sx, sy));
            let dart_sz = 16.0 / zoom;
            let outline_col = safe_linear_srgb(Oklch::new(1.0, 0.0, 0.0, 0.92));
            self.emit_peer_dart_outline(tip_world, dart_sz, (0.5 / zoom) as f32, outline_col);
            if let Some(cached) = self.slug_cache.get_or_insert_path(
                self.scratch,
                PEER_DART_PATH_HASH,
                &peer_dart_commands(),
            ) && !cached.is_empty()
            {
                let dart_col = safe_linear_srgb(Oklch::new(0.65, 0.16, peer.hue, 1.0));
                self.emit_slug_glyph((tip_world, dart_sz as f32, (1.0, 0.0)), dart_col, cached);
            }

            let font_px = 10.0;
            let font_world = font_px / zoom;
            let text_w_px = self
                .bufs
                .inline_cache
                .get_or_shape(&peer.display_name, InlineRole::SansMedium, self.env.fonts)
                .map_or(peer.display_name.chars().count() as f64 * 6.0, |l| {
                    l.width_per_px * font_px
                });
            let pill_w = (text_w_px + 12.0) / zoom;
            let pill_h = 16.0 / zoom;
            let pill_tl = self
                .env
                .camera
                .screen_to_world(Vec2::new(sx + 18.0, sy + 2.0));
            let pill_rect = Rect::new(pill_tl.x, pill_tl.y, pill_w, pill_h);
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: pill_rect,
                    rotation_rad: 0.0,
                    color: safe_linear_srgb(Oklch::new(0.55, 0.15, peer.hue, 1.0)),
                    corner_radius: (pill_h * 0.5) as f32,
                    stroke_width: 0.0,
                    stroke_mode: 0.0,
                },
                self.env.camera,
            );
            let baseline_y = pill_rect.y
                + (pill_rect.height - font_world) * 0.5
                + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
            self.emit_inline_text(&InlineDraw {
                text: &peer.display_name,
                role: InlineRole::SansMedium,
                origin: Vec2::new(pill_rect.x + 6.0 / zoom, baseline_y),
                rot: 0.0,
                font_world,
                max_width_world: None,
                center_x: false,
                color: LinearRgb {
                    r: 1.0,
                    g: 1.0,
                    b: 1.0,
                    a: 1.0,
                },
            });
        }
    }
}

fn peer_dart_commands() -> [PathCommand; 6] {
    [
        PathCommand::MoveTo { x: 0.0, y: 0.0 },
        PathCommand::LineTo { x: 1.0, y: 0.39 },
        PathCommand::LineTo { x: 0.58, y: 0.49 },
        PathCommand::QuadTo {
            x1: 0.49,
            y1: 0.49,
            x: 0.49,
            y: 0.58,
        },
        PathCommand::LineTo { x: 0.39, y: 1.0 },
        PathCommand::Close,
    ]
}

fn screen_box_to_world(sb: &ScreenBox, cam: Camera, zoom: f64) -> Rect {
    let tl = cam.screen_to_world(Vec2::new(sb.x, sb.y));
    Rect::new(tl.x, tl.y, sb.width / zoom, sb.height / zoom)
}

fn screen_rect_to_world(r: Rect, cam: Camera, zoom: f64) -> Rect {
    let tl = cam.screen_to_world(Vec2::new(r.x, r.y));
    Rect::new(tl.x, tl.y, r.width / zoom, r.height / zoom)
}

#[expect(clippy::cast_possible_truncation, reason = "GPU corner radius f32")]
fn hover_box_corner_radius(node: Option<&Node>, zoom: f64) -> f32 {
    match node.map(|n| &n.kind) {
        Some(NodeKind::Section { .. }) => 14.0,
        Some(NodeKind::Widget { .. } | NodeKind::Media { .. }) => 12.0,
        Some(NodeKind::Card { style, .. }) if style.chrome == CardChrome::Card => 12.0,
        _ => (2.0 / zoom) as f32,
    }
}
