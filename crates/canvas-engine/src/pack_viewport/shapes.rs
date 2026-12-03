use super::ViewportPacker;
use crate::canvas_icons::{CanvasIcon, ICON_VIEWBOX, canvas_icon_data};
use crate::frame::{
    INK_FLOATS_PER_SEGMENT, RectOpSpec, ScreenRect, emit_capsule, push_ink_op,
    push_rect_op_with_mode, safe_linear_srgb, surface_oklch,
};
use crate::geometry::node_local_to_world;
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_sync::TextCrdt;

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn emit_filled_bordered_rect(
        &mut self,
        bounds: Rect,
        rotation_rad: f64,
        colors: (LinearRgb, LinearRgb),
        radii_stroke: (f32, f32),
    ) {
        let (fill, border) = colors;
        let (corner_radius, stroke_w) = radii_stroke;
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad,
                color: fill,
                corner_radius,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad,
                color: border,
                corner_radius,
                stroke_width: stroke_w,
                stroke_mode: 1.0,
            },
            self.env.camera,
        );
    }

    pub(super) fn emit_card_sub_rect(
        &mut self,
        card: (Rect, f64),
        local_rect: Rect,
        style: (LinearRgb, f32, f32, f32),
    ) {
        let (eff_bounds, rot) = card;
        let (color, corner_radius, stroke_width, stroke_mode) = style;
        let world_rect = if rot.abs() < 1e-6 {
            Rect::new(
                eff_bounds.x + local_rect.x,
                eff_bounds.y + local_rect.y,
                local_rect.width,
                local_rect.height,
            )
        } else {
            let c_local = Vec2::new(
                local_rect.x + local_rect.width * 0.5,
                local_rect.y + local_rect.height * 0.5,
            );
            let c_world = node_local_to_world(c_local, eff_bounds, rot);
            Rect::new(
                c_world.x - local_rect.width * 0.5,
                c_world.y - local_rect.height * 0.5,
                local_rect.width,
                local_rect.height,
            )
        };
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: world_rect,
                rotation_rad: rot,
                color,
                corner_radius,
                stroke_width,
                stroke_mode,
            },
            self.env.camera,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU icon f32")]
    pub(super) fn emit_warning_icon(&mut self, pose: (Rect, f64), icon: (Vec2, f64, LinearRgb)) {
        let (bounds, rot) = pose;
        let (pos, size, color) = icon;
        let data = canvas_icon_data(CanvasIcon::AlertTriangle);
        let scale = size / ICON_VIEWBOX;
        let pt = |x: f32, y: f32| {
            node_local_to_world(
                Vec2::new(pos.x + f64::from(x) * scale, pos.y + f64::from(y) * scale),
                bounds,
                rot,
            )
        };
        let mut segs: Vec<(Vec2, Vec2)> = data
            .segments
            .iter()
            .map(|&[x0, y0, x1, y1]| (pt(x0, y0), pt(x1, y1)))
            .collect();
        for &[cx, cy, _] in data.dots {
            let p = pt(cx, cy);
            segs.push((p, Vec2::new(p.x + 0.01, p.y)));
        }
        let r = (0.65 / Camera::clamped_zoom(self.env.camera.zoom)) as f32;
        self.emit_solid_ink_segments(&segs, r, color);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU icon f32")]
    pub(super) fn emit_blocks_icon(
        &mut self,
        bounds: Rect,
        rot: f64,
        pos: Vec2,
        style: (f64, LinearRgb),
    ) {
        let (size, color) = style;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let cell = size * 0.36;
        let gap = size * 0.54;
        let r = (1.0 / zoom) as f32;
        let bw = (1.1 / zoom) as f32;
        for (ox, oy) in [(0.0, 0.0), (gap, 0.0), (0.0, gap), (gap, gap)] {
            self.emit_card_sub_rect(
                (bounds, rot),
                Rect::new(pos.x + ox, pos.y + oy, cell, cell),
                (color, r, bw, 1.0),
            );
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU icon f32")]
    pub(super) fn emit_rotate_cw_icon(&mut self, center: Vec2, zoom: f64, color: LinearRgb) {
        let scale = 14.0 / (24.0 * zoom);
        let mut segs = Vec::with_capacity(15);
        let steps = 12_u16;
        let mut prev = Vec2::new(center.x + 9.0 * scale, center.y);
        for i in 1..=steps {
            let rad = (325.0 * (f64::from(i) / f64::from(steps))).to_radians();
            let next = Vec2::new(
                center.x + rad.cos() * 9.0 * scale,
                center.y + rad.sin() * 9.0 * scale,
            );
            segs.push((prev, next));
            prev = next;
        }
        let head_pt = Vec2::new(center.x + 9.0 * scale, center.y - 4.0 * scale);
        let upper_pt = Vec2::new(center.x + 9.0 * scale, center.y - 9.0 * scale);
        let wing_pt = Vec2::new(center.x + 4.0 * scale, center.y - 4.0 * scale);
        segs.push((prev, head_pt));
        segs.push((upper_pt, head_pt));
        segs.push((head_pt, wing_pt));
        self.emit_solid_ink_segments(&segs, (0.58 / zoom) as f32, color);
    }

    pub(super) fn emit_peer_dart_outline(
        &mut self,
        tip: Vec2,
        size_w: f64,
        radius: f32,
        color: LinearRgb,
    ) {
        let pt = |x: f64, y: f64| Vec2::new(tip.x + x * size_w, tip.y + y * size_w);
        let p0 = pt(0.0, 0.0);
        let p1 = pt(1.0, 0.39);
        let p2 = pt(0.58, 0.49);
        let p3 = pt(0.49, 0.53);
        let p4 = pt(0.49, 0.58);
        let p5 = pt(0.39, 1.0);
        let segs = [(p0, p1), (p1, p2), (p2, p3), (p3, p4), (p4, p5), (p5, p0)];
        self.emit_solid_ink_segments(&segs, radius, color);
    }

    pub(super) fn emit_solid_ink_segments(
        &mut self,
        segs: &[(Vec2, Vec2)],
        radius: f32,
        mut color: LinearRgb,
    ) {
        if segs.is_empty() {
            return;
        }
        let opacity = color.a;
        if opacity < 0.999 {
            color.a = 1.0;
        }
        let start_seg = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        for &(a, b) in segs {
            emit_capsule(
                (a, b),
                color,
                radius,
                self.env.camera,
                &mut self.bufs.ink_floats,
            );
        }
        let seg_count = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = full_viewport_bounds(self.env.viewport);
        push_ink_op(
            &mut self.bufs.draw_ops,
            (start_seg, seg_count),
            opacity,
            bounds,
            &mut self.isolated_passes,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU dash f32")]
    pub(super) fn emit_dashed_rect(&mut self, r: Rect, dash_px: (f64, f64), stroke: (f64, Oklch)) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let corners = [
            Vec2::new(r.x, r.y),
            Vec2::new(r.x + r.width, r.y),
            Vec2::new(r.x + r.width, r.y + r.height),
            Vec2::new(r.x, r.y + r.height),
        ];
        self.emit_dashed_closed_polyline(
            &corners,
            (dash_px.0 / zoom, dash_px.1 / zoom),
            (stroke.0 * 0.5 / zoom) as f32,
            safe_linear_srgb(stroke.1),
        );
    }

    pub(super) fn emit_dashed_closed_polyline(
        &mut self,
        pts: &[Vec2],
        dash_world: (f64, f64),
        radius: f32,
        color: LinearRgb,
    ) {
        if pts.len() < 2 {
            return;
        }
        let mut segs = Vec::new();
        for i in 0..pts.len() {
            let Some(&a) = pts.get(i) else { continue };
            let Some(&b) = pts.get((i + 1) % pts.len()) else {
                continue;
            };
            collect_dashed_segments((a, b), dash_world, &mut segs);
        }
        self.emit_solid_ink_segments(&segs, radius, color);
    }

    pub(super) fn emit_dashed_segment(
        &mut self,
        seg: (Vec2, Vec2),
        dash_world: (f64, f64),
        radius: f32,
        color: LinearRgb,
    ) {
        let mut segs = Vec::new();
        collect_dashed_segments(seg, dash_world, &mut segs);
        self.emit_solid_ink_segments(&segs, radius, color);
    }
}

pub(super) fn section_pill_colors(
    fill: Oklch,
    is_dark: bool,
    selected: bool,
) -> (LinearRgb, LinearRgb) {
    let is_neutral = fill.c < 0.01;
    let tint_opaque = Oklch::new(fill.l, fill.c, fill.h, 1.0);
    let surf = surface_oklch(is_dark);
    let border_base = border_oklch(is_dark);
    let pill_fill = if is_neutral {
        surf
    } else {
        oklch_mix(surf, tint_opaque, 0.18)
    };
    let pill_border = if selected {
        foreground_oklch(is_dark)
    } else if is_neutral {
        border_base
    } else {
        oklch_mix(border_base, tint_opaque, 0.55)
    };
    (safe_linear_srgb(pill_fill), safe_linear_srgb(pill_border))
}

fn collect_dashed_segments(seg: (Vec2, Vec2), dash_world: (f64, f64), out: &mut Vec<(Vec2, Vec2)>) {
    let (a, b) = seg;
    let delta = b - a;
    let len = delta.length_sq().sqrt();
    if len <= 1e-6 {
        return;
    }
    let (dash, gap) = (dash_world.0.max(1e-4), dash_world.1.max(1e-4));
    let step = dash + gap;
    let dir = delta.scale(1.0 / len);
    let mut pos = 0.0;
    while pos < len && out.len() < 512 {
        let end = (pos + dash).min(len);
        out.push((a + dir.scale(pos), a + dir.scale(end)));
        pos += step;
    }
}

#[expect(clippy::cast_possible_truncation, reason = "clamped to f32::MAX")]
pub(super) fn full_viewport_bounds(viewport: Vec2) -> ScreenRect {
    let max_vp = f64::from(f32::MAX);
    ScreenRect {
        min_x: 0.0,
        min_y: 0.0,
        max_x: if viewport.x.is_finite() {
            viewport.x.clamp(0.0, max_vp) as f32
        } else {
            0.0
        },
        max_y: if viewport.y.is_finite() {
            viewport.y.clamp(0.0, max_vp) as f32
        } else {
            0.0
        },
    }
}

/// Convert gamma-encoded sRGB `[0..1]` + straight alpha into linear RGB + straight alpha.
#[must_use]
pub(super) fn srgb_to_linear_rgba(rgba: [f32; 4]) -> LinearRgb {
    let [r, g, b, alpha] = rgba;
    let chan = |c: f32| -> f32 {
        if !c.is_finite() {
            return 0.0;
        }
        let v = c.clamp(0.0, 1.0);
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    LinearRgb {
        r: chan(r),
        g: chan(g),
        b: chan(b),
        a: if alpha.is_finite() {
            alpha.clamp(0.0, 1.0)
        } else {
            1.0
        },
    }
}

pub(super) fn oklch_mix(color_a: Oklch, color_b: Oklch, t_b: f32) -> Oklch {
    let weight_b = t_b.clamp(0.0, 1.0);
    let weight_a = 1.0 - weight_b;
    let hue = if color_a.c < 1e-4 {
        color_b.h
    } else if color_b.c < 1e-4 {
        color_a.h
    } else {
        let diff = ((color_b.h - color_a.h + 180.0).rem_euclid(360.0)) - 180.0;
        (color_a.h + diff * weight_b).rem_euclid(360.0)
    };
    Oklch::new(
        color_a.l * weight_a + color_b.l * weight_b,
        color_a.c * weight_a + color_b.c * weight_b,
        hue,
        color_a.a * weight_a + color_b.a * weight_b,
    )
}

pub(super) const fn foreground_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.945, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.18, 0.0, 0.0, 1.0)
    }
}

pub(super) const fn muted_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.255, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.95, 0.0, 0.0, 1.0)
    }
}

pub(super) const fn muted_foreground_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.66, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.48, 0.0, 0.0, 1.0)
    }
}

pub(super) const fn border_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.295, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.89, 0.0, 0.0, 1.0)
    }
}

pub(super) const fn destructive_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.65, 0.19, 25.0, 1.0)
    } else {
        Oklch::new(0.55, 0.20, 25.0, 1.0)
    }
}
