use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::shapes::{destructive_oklch, foreground_oklch, muted_foreground_oklch, muted_oklch};
use super::text_emit::{InlineDraw, wrap_inline_lines};
use crate::frame::{
    RectOpSpec, push_rect_op, push_rect_op_with_mode, safe_linear_srgb, surface_oklch,
};
use crate::geometry::node_local_to_world;
use crate::pack_media::{is_safe_raster_snapshot_url, pack_widget_html, pack_widget_snapshot};
use crate::state::ToolState;
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{Node, TextFont};
use canvas_sync::TextCrdt;

pub(super) struct WidgetPayload<'a> {
    pub(super) bundle_id: &'a str,
    pub(super) html: Option<&'a str>,
    pub(super) state_json: &'a str,
    pub(super) title: Option<&'a str>,
    pub(super) snapshot_data_url: Option<&'a str>,
    pub(super) summary: Option<&'a str>,
    pub(super) error_message: Option<&'a str>,
}

impl<T: TextCrdt> ViewportPacker<'_, T> {
    #[expect(clippy::cast_possible_truncation, reason = "GPU widget f32")]
    pub(super) fn pack_widget_node(
        &mut self,
        node: &Node,
        pose: (Rect, f64),
        w: &WidgetPayload<'_>,
    ) {
        const LIVE_WIDGET_MIN_ZOOM: f64 = 0.45;
        const LIVE_WIDGET_MIN_SCREEN_W: f64 = 140.0;
        const LIVE_WIDGET_MIN_SCREEN_H: f64 = 100.0;
        let (bounds, rot) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        push_rect_op(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            bounds,
            rot,
            surface_oklch(self.env.is_dark),
            12.0,
            1.0,
            self.env.camera,
        );
        let is_interacting = matches!(
            self.env.tool,
            ToolState::InteractingWidget { node_id } if node_id == &node.id
        );
        let has_error = w
            .error_message
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
        let has_html = w.html.map(str::trim).is_some_and(|h| !h.is_empty());
        let is_live_dom_eligible = w.bundle_id != "app.frame"
            && !has_error
            && (is_interacting
                || (has_html
                    && zoom >= LIVE_WIDGET_MIN_ZOOM
                    && bounds.width * zoom >= LIVE_WIDGET_MIN_SCREEN_W
                    && bounds.height * zoom >= LIVE_WIDGET_MIN_SCREEN_H));
        if w.bundle_id != "app.frame" && is_interacting {
            // Keep resting quad beneath the live iframe for zero-flash fade-in, then emit a
            // non-coalescing split boundary so all higher-z ops (ink, critiques, peers) render
            // on the transparent foreground WebGPU canvas above the live iframe.
            let _ = self.pack_widget_resting_quad(node, pose, w);
            self.emit_overlay_split_boundary();
            return;
        }
        let pad = 12.0 / zoom;
        let inner_w = (bounds.width - pad * 2.0).max(0.0);
        let title_str = w
            .title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(w.bundle_id);

        if let Some(err) = w.error_message.map(str::trim).filter(|s| !s.is_empty()) {
            let dest = destructive_oklch(self.env.is_dark);
            let err_border = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.40));
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds,
                    rotation_rad: rot,
                    color: err_border,
                    corner_radius: 12.0,
                    stroke_width: (1.0 / zoom) as f32,
                    stroke_mode: 1.0,
                },
                self.env.camera,
            );
            if bounds.width * zoom >= 24.0 && bounds.height * zoom >= 20.0 {
                self.pack_widget_error_chrome((bounds, rot, pad, inner_w), title_str, err);
            }
        } else if self.pack_widget_resting_quad(node, pose, w) {
        } else if bounds.width * zoom >= 24.0 && bounds.height * zoom >= 20.0 {
            self.pack_widget_preview_chrome(
                (bounds, rot, pad, inner_w),
                title_str,
                w.summary,
                w.state_json,
            );
        }
        if is_live_dom_eligible {
            self.emit_overlay_split_boundary();
        }
    }

    fn emit_overlay_split_boundary(&mut self) {
        self.bufs
            .draw_ops
            .extend_from_slice(&[-1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        self.bufs.overlay_draw_op_start = Some(self.bufs.draw_ops.len());
    }

    fn pack_widget_resting_quad(
        &mut self,
        node: &Node,
        pose: (Rect, f64),
        w: &WidgetPayload<'_>,
    ) -> bool {
        let alpha = if self.env.scene.is_dimmed(&node.id) {
            0.24_f32
        } else {
            1.0_f32
        };
        if self.env.html_in_canvas_enabled
            && (w.html.map(str::trim).is_some_and(|h| !h.is_empty()) || w.bundle_id == "app.frame")
        {
            let fallback = w
                .snapshot_data_url
                .filter(|u| is_safe_raster_snapshot_url(u));
            pack_widget_html(
                pose,
                (&node.id.0, fallback),
                alpha,
                (self.env.camera, self.env.dpr),
                self.bufs,
            );
            return true;
        }
        if let Some(url) = w
            .snapshot_data_url
            .filter(|u| is_safe_raster_snapshot_url(u))
        {
            pack_widget_snapshot(pose, url, alpha, (self.env.camera, self.env.dpr), self.bufs);
            return true;
        }
        false
    }

    #[expect(clippy::cast_precision_loss, reason = "line index to f64 y-offset")]
    fn pack_widget_error_chrome(&mut self, geom: (Rect, f64, f64, f64), title: &str, err: &str) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let icon_sz = 16.0 / zoom;
        self.emit_warning_icon((bounds, rot), (Vec2::new(pad, pad), icon_sz, dest_lin));

        let title_font_w = 12.0 / zoom;
        let title_x = pad + icon_sz + 8.0 / zoom;
        let title_w = (bounds.width - pad - title_x).max(0.0);
        let title_base_y =
            pad + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_font_w);
        self.emit_inline_text(&InlineDraw {
            text: title,
            role: InlineRole::SansMedium,
            origin: node_local_to_world(Vec2::new(title_x, title_base_y), bounds, rot),
            rot,
            font_world: title_font_w,
            max_width_world: Some(title_w),
            center_x: false,
            color: dest_lin,
        });

        let lines = wrap_inline_lines(
            err,
            (inner_w / title_font_w, 3),
            (
                InlineRole::SansRegular,
                self.env.fonts,
                &mut self.bufs.inline_cache,
            ),
        );
        let line_step = title_font_w * 1.35;
        let mut y =
            pad + (bounds.height - pad * 2.0) * 0.5 - (lines.len() as f64 * line_step) * 0.5;
        let body_base_off =
            baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_font_w);
        for line in &lines {
            self.emit_inline_text(&InlineDraw {
                text: line,
                role: InlineRole::SansRegular,
                origin: node_local_to_world(Vec2::new(pad, y + body_base_off), bounds, rot),
                rot,
                font_world: title_font_w,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
            y += line_step;
        }

        let foot_px = 11.0 / zoom;
        let foot_y = (bounds.height - pad - foot_px).max(pad + title_font_w);
        let foot_base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, foot_px);
        self.emit_inline_text(&InlineDraw {
            text: "Widget unavailable",
            role: InlineRole::SansRegular,
            origin: node_local_to_world(Vec2::new(pad, foot_y + foot_base), bounds, rot),
            rot,
            font_world: foot_px,
            max_width_world: Some(inner_w),
            center_x: false,
            color: muted_fg_lin,
        });
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU chrome f32")]
    fn pack_widget_preview_chrome(
        &mut self,
        geom: (Rect, f64, f64, f64),
        title: &str,
        summary: Option<&str>,
        state_json: &str,
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg_lin = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let muted_lin = safe_linear_srgb(muted_oklch(self.env.is_dark));

        let badge_font_px = 10.0 / zoom;
        let badge_pad_x = 6.0 / zoom;
        let badge_h = 16.0 / zoom;
        let badge_text_w = self
            .bufs
            .inline_cache
            .get_or_shape("Widget", InlineRole::SansMedium, self.env.fonts)
            .map_or(badge_font_px * 3.4, |l| l.width_per_px * badge_font_px);
        let badge_w = badge_text_w + badge_pad_x * 2.0;
        let badge_local = Rect::new(bounds.width - pad - badge_w, pad, badge_w, badge_h);
        self.emit_card_sub_rect(
            (bounds, rot),
            badge_local,
            (muted_lin, (4.0 / zoom) as f32, 0.0, 0.0),
        );
        let badge_base_y = badge_local.y
            + (badge_h - badge_font_px) * 0.5
            + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, badge_font_px);
        self.emit_inline_text(&InlineDraw {
            text: "Widget",
            role: InlineRole::SansMedium,
            origin: node_local_to_world(
                Vec2::new(badge_local.x + badge_pad_x, badge_base_y),
                bounds,
                rot,
            ),
            rot,
            font_world: badge_font_px,
            max_width_world: Some(badge_w),
            center_x: false,
            color: muted_fg_lin,
        });

        let icon_sz = 14.0 / zoom;
        self.emit_blocks_icon(
            bounds,
            rot,
            Vec2::new(pad, pad + 1.0 / zoom),
            (icon_sz, muted_fg_lin),
        );

        let title_font_w = 12.0 / zoom;
        let title_x = pad + icon_sz + 6.0 / zoom;
        let title_w = (badge_local.x - 8.0 / zoom - title_x).max(0.0);
        let title_base_y =
            pad + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_font_w);
        self.emit_inline_text(&InlineDraw {
            text: title,
            role: InlineRole::SansMedium,
            origin: node_local_to_world(Vec2::new(title_x, title_base_y), bounds, rot),
            rot,
            font_world: title_font_w,
            max_width_world: Some(title_w),
            center_x: false,
            color: fg_lin,
        });
        self.emit_widget_preview_body((bounds, rot, pad, inner_w), badge_h, summary, state_json);
    }

    #[expect(clippy::cast_precision_loss, reason = "line index to f64 y-offset")]
    fn emit_widget_preview_body(
        &mut self,
        geom: (Rect, f64, f64, f64),
        badge_h: f64,
        summary: Option<&str>,
        state_json: &str,
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let preview = summary
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| format_widget_state_preview(state_json), str::to_owned);
        let body_px = 11.0 / zoom;
        let (body_role, body_text) = if preview.is_empty() {
            (
                InlineRole::SansRegular,
                "Double-click to interact".to_owned(),
            )
        } else {
            (InlineRole::MonoRegular, preview)
        };
        let voice = if body_role == InlineRole::MonoRegular {
            TextFont::Mono
        } else {
            TextFont::Sans
        };
        let lines = wrap_inline_lines(
            &body_text,
            (inner_w / body_px, 3),
            (body_role, self.env.fonts, &mut self.bufs.inline_cache),
        );
        let line_step = body_px * 1.35;
        let mut y =
            (bounds.height - pad - lines.len() as f64 * line_step).max(pad + badge_h + 6.0 / zoom);
        let base_off = baseline_from_top_for_font(RunKind::Prose, voice, body_px);
        for line in &lines {
            self.emit_inline_text(&InlineDraw {
                text: line,
                role: body_role,
                origin: node_local_to_world(Vec2::new(pad, y + base_off), bounds, rot),
                rot,
                font_world: body_px,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
            y += line_step;
        }
    }
}

fn format_widget_state_preview(state_json: &str) -> String {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(state_json) else {
        return String::new();
    };
    match val {
        serde_json::Value::String(s) => s.trim().chars().take(80).collect(),
        serde_json::Value::Object(map) => {
            let mut pairs = Vec::with_capacity(3);
            for (k, v) in map.into_iter().take(3) {
                let scalar = match v {
                    serde_json::Value::String(s) => Some(s),
                    serde_json::Value::Number(n) => Some(n.to_string()),
                    serde_json::Value::Bool(b) => Some(b.to_string()),
                    _ => None,
                };
                if let Some(s) = scalar {
                    pairs.push(format!("{k}={s}"));
                } else {
                    pairs.push(k);
                }
            }
            pairs.join(", ").chars().take(80).collect()
        }
        _ => String::new(),
    }
}
