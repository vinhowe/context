use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::shapes::{destructive_oklch, foreground_oklch, muted_foreground_oklch, muted_oklch};
use super::text_emit::{InlineDraw, wrap_inline_lines};
use crate::frame::{
    RectOpSpec, push_rect_op, push_rect_op_with_mode, safe_linear_srgb, surface_oklch,
};
use crate::geometry::node_local_to_world;
use crate::pack_media::{pack_widget_html, pack_widget_snapshot};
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
            let _ = self.pack_widget_resting_quad(node, pose, w, true);
            self.emit_overlay_split_boundary();
            return;
        }
        let pad = 14.0_f64.min(bounds.width * 0.12).min(bounds.height * 0.14);
        let inner_w = (bounds.width - pad * 2.0).max(0.0);
        let title_str = self.resolve_widget_title(node, w);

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
                self.pack_widget_error_chrome((bounds, rot, pad, inner_w), &title_str, err);
            }
        } else if self.pack_widget_resting_quad(node, pose, w, is_live_dom_eligible) {
        } else if bounds.width * zoom >= 24.0 && bounds.height * zoom >= 20.0 {
            self.pack_widget_preview_chrome(
                (bounds, rot, pad, inner_w),
                (&node.id.0, &title_str),
                w.summary,
                w.state_json,
            );
        }
        if is_live_dom_eligible || (w.bundle_id == "app.frame" && is_interacting) {
            self.emit_overlay_split_boundary();
        }
    }

    fn resolve_widget_title<'a>(
        &self,
        node: &Node,
        w: &WidgetPayload<'a>,
    ) -> std::borrow::Cow<'a, str> {
        let live_host = (w.bundle_id == "app.frame")
            .then(|| {
                if let Some((rt, _)) = self.env.scene.layout
                    && let Ok(mut guard) = rt.lock()
                {
                    guard.widget_meta.resolve_live_host(
                        self.env.scene.doc,
                        &node.id.0,
                        w.state_json,
                    )
                } else {
                    crate::widget_header::live_frame_host_from_state(w.state_json)
                }
            })
            .flatten();
        crate::widget_header::widget_header_display_title_with_host(w.title, w.bundle_id, live_host)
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
        is_live_dom_eligible: bool,
    ) -> bool {
        let alpha = if self.env.scene.is_dimmed(&node.id) {
            0.24_f32
        } else {
            1.0_f32
        };
        let wants_live_html =
            is_live_dom_eligible && w.html.map(str::trim).is_some_and(|h| !h.is_empty());
        if self.env.html_in_canvas_enabled
            && !node.is_untrusted_widget()
            && (wants_live_html || w.bundle_id == "app.frame")
        {
            pack_widget_html(
                pose,
                (&node.id.0, w.snapshot_data_url),
                alpha,
                self.env.camera,
                self.bufs,
            );
            return true;
        }
        pack_widget_snapshot(
            pose,
            (&node.id.0, w.snapshot_data_url),
            alpha,
            self.env.camera,
            self.bufs,
        )
    }

    fn pack_widget_error_chrome(&mut self, geom: (Rect, f64, f64, f64), title: &str, err: &str) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let screen_w = bounds.width * zoom;
        let screen_h = bounds.height * zoom;
        // At thumbnail zoom, render a single crisp centered warning icon instead of overlapping text.
        if screen_w < 96.0 || screen_h < 68.0 {
            let icon_sz = (bounds.width.min(bounds.height) * 0.38).min(24.0 / zoom);
            let origin = Vec2::new(
                (bounds.width - icon_sz) * 0.5,
                (bounds.height - icon_sz) * 0.5,
            );
            self.emit_warning_icon((bounds, rot), (origin, icon_sz, dest_lin));
            return;
        }

        let icon_sz = 16.0_f64;
        let title_font_w = 13.0_f64;
        let foot_font_w = 11.0_f64;
        let gap = 8.0_f64;
        let header_h = icon_sz.max(title_font_w * 1.25);

        self.emit_warning_icon((bounds, rot), (Vec2::new(pad, pad), icon_sz, dest_lin));
        let title_x = pad + icon_sz + 8.0;
        let title_w = (bounds.width - pad - title_x).max(0.0);
        if title_w >= title_font_w * 1.5 {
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
        }

        let foot_h = foot_font_w * 1.25;
        let has_footer = bounds.height - pad * 2.0 >= header_h + gap + foot_h;
        let foot_y = bounds.height - pad - foot_h;
        let body_top = pad + header_h + gap;
        let body_bottom = if has_footer {
            foot_y - gap
        } else {
            bounds.height - pad
        };
        self.emit_widget_error_body((bounds, rot, pad, inner_w), (body_top, body_bottom), err);

        if has_footer && inner_w >= foot_font_w * 3.0 {
            let foot_base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, foot_font_w);
            self.emit_inline_text(&InlineDraw {
                text: "Click to retry",
                role: InlineRole::SansRegular,
                origin: node_local_to_world(Vec2::new(pad, foot_y + foot_base), bounds, rot),
                rot,
                font_world: foot_font_w,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "clamped non-negative line count and line index to f64 y-offset"
    )]
    fn emit_widget_error_body(
        &mut self,
        geom: (Rect, f64, f64, f64),
        y_span: (f64, f64),
        err: &str,
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let (body_top, body_bottom) = y_span;
        let body_font_w = 12.0_f64;
        let avail_h = (body_bottom - body_top).max(0.0);
        let line_step = body_font_w * 1.4;
        let max_lines = (avail_h / line_step).floor().clamp(0.0, 3.0) as usize;
        if max_lines == 0 || inner_w < body_font_w * 3.0 {
            return;
        }
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let lines = wrap_inline_lines(
            err,
            (inner_w / body_font_w, max_lines),
            (
                InlineRole::SansRegular,
                self.env.scene.layout,
                &mut self.bufs.inline_cache,
            ),
        );
        let mut y = body_top + (avail_h - lines.len() as f64 * line_step) * 0.5;
        let body_base_off = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, body_font_w);
        for line in lines.iter() {
            self.emit_inline_text(&InlineDraw {
                text: line,
                role: InlineRole::SansRegular,
                origin: node_local_to_world(Vec2::new(pad, y + body_base_off), bounds, rot),
                rot,
                font_world: body_font_w,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
            y += line_step;
        }
    }

    fn pack_widget_preview_chrome(
        &mut self,
        geom: (Rect, f64, f64, f64),
        id_and_title: (&str, &str),
        summary: Option<&str>,
        state_json: &str,
    ) {
        let (node_id, title) = id_and_title;
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg_lin = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let muted_lin = safe_linear_srgb(muted_oklch(self.env.is_dark));
        if bounds.width * zoom < 96.0 || bounds.height * zoom < 68.0 {
            let icon_sz = (bounds.width.min(bounds.height) * 0.36).min(22.0 / zoom);
            let origin = Vec2::new(
                (bounds.width - icon_sz) * 0.5,
                (bounds.height - icon_sz) * 0.5,
            );
            self.emit_blocks_icon(bounds, rot, origin, (icon_sz, muted_fg_lin));
            return;
        }

        let badge_font_px = 10.0;
        let badge_pad_x = 6.0;
        let badge_h = 18.0;
        let badge_text_w = self
            .bufs
            .inline_cache
            .get_or_shape("Widget", InlineRole::SansMedium, self.env.scene.layout)
            .map_or(badge_font_px * 3.4, |l| l.width_per_px * badge_font_px);
        let badge_w = badge_text_w + badge_pad_x * 2.0;
        let icon_sz = 14.0;
        let show_badge = inner_w >= badge_w + icon_sz + 40.0;
        let title_right = if show_badge {
            let badge_local = Rect::new(bounds.width - pad - badge_w, pad, badge_w, badge_h);
            self.emit_card_sub_rect((bounds, rot), badge_local, (muted_lin, 4.0, 0.0, 0.0));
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
            badge_local.x - 8.0
        } else {
            bounds.width - pad
        };

        self.emit_blocks_icon(
            bounds,
            rot,
            Vec2::new(pad, pad + 2.0),
            (icon_sz, muted_fg_lin),
        );
        let title_font_w = 13.0;
        let title_x = pad + icon_sz + 6.0;
        let title_w = (title_right - title_x).max(0.0);
        if title_w >= title_font_w * 1.5 {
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
        }
        self.emit_widget_preview_body(
            (bounds, rot, pad, inner_w),
            badge_h,
            (node_id, summary, state_json),
        );
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "clamped non-negative line count and line index to f64 y-offset"
    )]
    fn emit_widget_preview_body(
        &mut self,
        geom: (Rect, f64, f64, f64),
        badge_h: f64,
        meta: (&str, Option<&str>, &str),
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let (node_id, summary, state_json) = meta;
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let preview = summary
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(
                || {
                    if let Some((rt, _)) = self.env.scene.layout
                        && let Ok(mut guard) = rt.lock()
                    {
                        guard
                            .widget_meta
                            .resolve_state_preview(self.env.scene.doc, node_id, state_json)
                            .unwrap_or_default()
                    } else {
                        crate::semantic::concise_state_preview(state_json).unwrap_or_default()
                    }
                },
                str::to_owned,
            );
        let body_px = 11.0;
        let line_step = body_px * 1.35;
        let body_top = pad + badge_h + 8.0;
        let avail_h = (bounds.height - pad - body_top).max(0.0);
        let max_lines = (avail_h / line_step).floor().clamp(0.0, 3.0) as usize;
        if max_lines == 0 || inner_w < body_px * 3.0 {
            return;
        }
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
            (inner_w / body_px, max_lines),
            (
                body_role,
                self.env.scene.layout,
                &mut self.bufs.inline_cache,
            ),
        );
        let mut y = (bounds.height - pad - lines.len() as f64 * line_step).max(body_top);
        let base_off = baseline_from_top_for_font(RunKind::Prose, voice, body_px);
        for line in lines.iter() {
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
