use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::shapes::{
    border_oklch, foreground_oklch, muted_foreground_oklch, muted_oklch, oklch_mix,
};
use super::text_emit::InlineDraw;
use crate::canvas_icons::{CanvasIcon, IconCmd, canvas_icon_commands};
use crate::frame::{RectOpSpec, push_rect_op_with_mode, safe_linear_srgb, surface_oklch};
use crate::geometry::node_local_to_world;
use crate::slug::SlugGlyphKey;
use crate::state::ToolState;
use crate::widget_header::{
    WIDGET_HEADER_TITLE_PX, WidgetHeaderLayout, WidgetHeaderVisibility, is_widget_header_visible,
    shaped_title_px, widget_header_display_title, widget_header_layout_measured,
};
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{Node, NodeKind, TextFont};
use canvas_sync::TextCrdt;
use ratex_types::path_command::PathCommand;

const PAUSE_ICON_PX: f64 = 12.0;
const WIDGET_CORNER_RADIUS: f64 = 12.0;
const ICON_SLUG_HASH_SALT: u64 = 0x4341_4e56_4943_4f4e;

impl<T: TextCrdt> ViewportPacker<'_, T> {
    #[expect(clippy::cast_possible_truncation, reason = "GPU Slug icon f32")]
    pub(super) fn emit_canvas_icon_pose(
        &mut self,
        icon: CanvasIcon,
        pose: (Vec2, f64, f64),
        color: LinearRgb,
    ) {
        let (origin, size_world, rot) = pose;
        let path_hash = ICON_SLUG_HASH_SALT ^ (icon as u64);
        let cached = if let Some(hit) = self.slug_cache.get(&SlugGlyphKey::MathPath { path_hash }) {
            hit
        } else {
            let cmds: Vec<PathCommand> = canvas_icon_commands(icon)
                .iter()
                .map(|cmd| match *cmd {
                    IconCmd::MoveTo(x, y) => PathCommand::MoveTo {
                        x: f64::from(x),
                        y: f64::from(y),
                    },
                    IconCmd::LineTo(x, y) => PathCommand::LineTo {
                        x: f64::from(x),
                        y: f64::from(y),
                    },
                    IconCmd::QuadTo(cx, cy, x, y) => PathCommand::QuadTo {
                        x1: f64::from(cx),
                        y1: f64::from(cy),
                        x: f64::from(x),
                        y: f64::from(y),
                    },
                    IconCmd::Close => PathCommand::Close,
                })
                .collect();
            let Some(inserted) = self
                .slug_cache
                .get_or_insert_path(self.slug, path_hash, &cmds)
            else {
                return;
            };
            inserted
        };
        if cached.is_empty() {
            return;
        }
        let trig = (rot.cos() as f32, rot.sin() as f32);
        self.emit_slug_glyph((origin, size_world as f32, trig), color, cached);
    }

    pub(super) fn emit_canvas_icon(&mut self, icon: CanvasIcon, rect: Rect, color: LinearRgb) {
        self.emit_canvas_icon_pose(icon, (Vec2::new(rect.x, rect.y), rect.width, 0.0), color);
    }

    pub(super) fn pack_widget_headers_and_paused_frames(
        &mut self,
        visible: &[super::VisibleNode<'_>],
    ) {
        for vn in visible {
            if matches!(vn.node.kind, NodeKind::Widget { .. }) {
                self.pack_widget_paused_border(vn.node);
                self.pack_widget_header_pill(vn.node);
            }
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU dashed border f32")]
    fn pack_widget_paused_border(&mut self, node: &Node) {
        if !self.env.paused_widgets.contains(&node.id) {
            return;
        }
        let bounds = self.env.scene.node_bounds_raw(node);
        let rot = self.env.scene.node_rotation(node);
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let r = WIDGET_CORNER_RADIUS
            .min(bounds.width * 0.5)
            .min(bounds.height * 0.5);
        let pts = rounded_rect_world_points(bounds, rot, r);
        let l = if self.env.is_dark { 0.62 } else { 0.45 };
        let color = safe_linear_srgb(Oklch::new(l, 0.0, 0.0, 0.78));
        self.emit_dashed_closed_polyline(
            &pts,
            (6.0 / zoom, 4.0 / zoom),
            (0.6 / zoom) as f32,
            color,
        );
    }

    fn measure_inline_title_px(&mut self, title: &str) -> Option<f64> {
        self.bufs
            .inline_cache
            .get_or_shape(title, InlineRole::SansMedium, self.env.scene.layout)
            .map(|l| shaped_title_px(l.width_per_px))
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU widget pill f32")]
    fn pack_widget_header_pill(&mut self, node: &Node) {
        let interacting_widget = match self.env.tool {
            ToolState::InteractingWidget { node_id } => Some(node_id),
            _ => None,
        };
        let vis = WidgetHeaderVisibility {
            selection: self.env.selection,
            paused: self.env.paused_widgets,
            hovered_node: self.env.hovered_node,
            interacting_widget,
            editing_widget: self.env.inline_edit.widget.as_ref(),
        };
        if self.env.inline_edit.widget.as_ref() == Some(&node.id)
            || !is_widget_header_visible(node, &vis)
        {
            return;
        }
        let NodeKind::Widget {
            bundle_id,
            title,
            state_json,
            ..
        } = &node.kind
        else {
            return;
        };
        let bounds = self.env.scene.node_bounds_raw(node);
        let rot = self.env.scene.node_rotation(node);
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let display_title = widget_header_display_title(title.as_deref(), bundle_id, state_json);
        let measured_px = self.measure_inline_title_px(&display_title);
        let Some(layout) = widget_header_layout_measured(node, (bounds, rot), zoom, measured_px)
        else {
            return;
        };
        let is_dark = self.env.is_dark;
        let is_paused = self.env.paused_widgets.contains(&node.id);
        let is_selected = self.env.selection.contains(&node.id);
        let hover_world = self
            .env
            .hover_screen
            .map(|s| self.env.view_camera.screen_to_world(s));
        let hover_pill = hover_world.is_some_and(|w| layout.pill.contains_point(w));
        let hover_pause = layout
            .pause_rect
            .is_some_and(|r| hover_world.is_some_and(|w| r.contains_point(w)));

        let pill_fill = safe_linear_srgb(Oklch::new(
            if is_dark { 0.21 } else { 0.985 },
            0.0,
            0.0,
            0.94,
        ));
        let border_base = border_oklch(is_dark);
        let border_active = oklch_mix(border_base, foreground_oklch(is_dark), 0.24);
        let pill_border = safe_linear_srgb(if is_selected || is_paused || hover_pill {
            border_active
        } else {
            border_base
        });
        self.emit_filled_bordered_rect(
            layout.pill,
            0.0,
            (pill_fill, pill_border),
            ((6.0 / zoom) as f32, (1.0 / zoom) as f32),
        );

        let fg = foreground_oklch(is_dark);
        let muted_fg = muted_foreground_oklch(is_dark);
        let grip_color = safe_linear_srgb(if hover_pill && !hover_pause {
            fg
        } else {
            muted_fg
        });
        self.emit_canvas_icon(CanvasIcon::GripHorizontal, layout.grip_rect, grip_color);

        self.emit_widget_header_label(
            layout,
            &display_title,
            zoom,
            is_selected || is_paused || hover_pill,
        );
        if let Some(pause_rect) = layout.pause_rect {
            self.emit_widget_pause_cap(pause_rect, zoom, is_paused, hover_pause);
        }
    }

    fn emit_widget_header_label(
        &mut self,
        layout: WidgetHeaderLayout,
        title: &str,
        zoom: f64,
        emphasized: bool,
    ) {
        if layout.label_max_w <= 4.0 / zoom {
            return;
        }
        let font_world = WIDGET_HEADER_TITLE_PX / zoom;
        let baseline_y = layout.pill.y
            + (layout.pill.height - font_world) * 0.5
            + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
        let fg = foreground_oklch(self.env.is_dark);
        let color = safe_linear_srgb(Oklch::new(
            fg.l,
            0.0,
            0.0,
            if emphasized { 0.96 } else { 0.82 },
        ));
        self.emit_inline_text(&InlineDraw {
            text: title,
            role: InlineRole::SansMedium,
            origin: Vec2::new(layout.label_x, baseline_y),
            rot: 0.0,
            font_world,
            max_width_world: Some(layout.label_max_w),
            center_x: false,
            color,
        });
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU pause cap f32")]
    fn emit_widget_pause_cap(
        &mut self,
        pause_rect: Rect,
        zoom: f64,
        is_paused: bool,
        is_hovered: bool,
    ) {
        let is_dark = self.env.is_dark;
        let px = 1.0 / zoom;
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: Rect::new(
                    pause_rect.x,
                    pause_rect.y + 3.0 * px,
                    px,
                    (pause_rect.height - 6.0 * px).max(px),
                ),
                rotation_rad: 0.0,
                color: safe_linear_srgb(border_oklch(is_dark)),
                corner_radius: 0.0,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );

        let inset = 2.0 * px;
        let cap_box = Rect::new(
            pause_rect.x + inset,
            pause_rect.y + inset,
            (pause_rect.width - 2.0 * inset).max(px),
            (pause_rect.height - 2.0 * inset).max(px),
        );
        if is_paused || is_hovered {
            let fill = if is_paused {
                foreground_oklch(is_dark)
            } else {
                muted_oklch(is_dark)
            };
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: cap_box,
                    rotation_rad: 0.0,
                    color: safe_linear_srgb(fill),
                    corner_radius: (4.0 * px) as f32,
                    stroke_width: 0.0,
                    stroke_mode: 0.0,
                },
                self.env.camera,
            );
        }

        let icon_sz = PAUSE_ICON_PX / zoom;
        let icon_rect = Rect::new(
            pause_rect.x + (pause_rect.width - icon_sz) * 0.5,
            pause_rect.y + (pause_rect.height - icon_sz) * 0.5,
            icon_sz,
            icon_sz,
        );
        let (icon, icon_color) = if is_paused {
            (CanvasIcon::Play, surface_oklch(is_dark))
        } else if is_hovered {
            (CanvasIcon::Pause, foreground_oklch(is_dark))
        } else {
            (CanvasIcon::Pause, muted_foreground_oklch(is_dark))
        };
        self.emit_canvas_icon(icon, icon_rect, safe_linear_srgb(icon_color));
    }
}

fn rounded_rect_world_points(bounds: Rect, rot: f64, r: f64) -> Vec<Vec2> {
    use core::f64::consts::{FRAC_PI_2, PI};
    let half_min = (bounds.width * 0.5).min(bounds.height * 0.5);
    let rc = r.min(half_min);
    let lead = (rc * 1.5).min(half_min);
    let blend = if rc > 1e-4 {
        ((lead / rc - 1.0) * 2.0).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let exp_p = 2.0 + (3.249_009_6 - 2.0) * blend;
    let inv_exp = 2.0 / exp_p;
    let centers = [
        (bounds.width - lead, lead, -FRAC_PI_2, 0.0),
        (bounds.width - lead, bounds.height - lead, 0.0, FRAC_PI_2),
        (lead, bounds.height - lead, FRAC_PI_2, PI),
        (lead, lead, PI, 1.5 * PI),
    ];
    let steps = 6_u8;
    let mut pts = Vec::with_capacity(28);
    for (cx, cy, a0, a1) in centers {
        for i in 0..=steps {
            let t = f64::from(i) / f64::from(steps);
            let a = a0 + (a1 - a0) * t;
            let ca = a.cos();
            let sa = a.sin();
            let local = Vec2::new(
                cx + lead * ca.signum() * ca.abs().powf(inv_exp),
                cy + lead * sa.signum() * sa.abs().powf(inv_exp),
            );
            pts.push(node_local_to_world(local, bounds, rot));
        }
    }
    pts
}
