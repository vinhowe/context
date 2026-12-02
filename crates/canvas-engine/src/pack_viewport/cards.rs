use super::ViewportPacker;
use super::inline_cache::fnv1a_bytes;
use super::shapes::{destructive_oklch, foreground_oklch, muted_oklch, srgb_to_linear_rgba};
use crate::frame::{
    INK_FLOATS_PER_SEGMENT, emit_capsule, project_screen_bounds, push_ink_op, push_rect_op,
    safe_linear_srgb, surface_oklch,
};
use crate::geometry::node_local_to_world;
use canvas_layout::{CardLayout, RunKind};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, CardStyle};
use canvas_sync::TextCrdt;
use ratex_font::FontId;

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn pack_card_node(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        style: CardStyle,
    ) {
        self.bufs.needed_fallback_scripts |= layout.needed_fallback_scripts;
        let (eff, rot) = pose;
        if style.chrome == CardChrome::Card {
            push_rect_op(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                eff,
                rot,
                surface_oklch(self.env.is_dark),
                12.0,
                1.0,
                self.env.camera,
            );
        }
        self.pack_card_decorations(eff, rot, layout);
        self.pack_card_glyphs(eff, rot, style, layout);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU deco f32")]
    fn pack_card_decorations(&mut self, eff: Rect, rot: f64, layout: &CardLayout) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let fg_lin = safe_linear_srgb(fg);
        let muted = muted_oklch(self.env.is_dark);
        let muted_pill = safe_linear_srgb(Oklch::new(muted.l, muted.c, muted.h, 0.90));
        let dest = destructive_oklch(self.env.is_dark);
        let err_fill = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.10));
        let err_border = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.40));
        let bw = (1.0 / zoom) as f32;

        for pill in &layout.pills {
            if pill.is_error {
                self.emit_card_sub_rect((eff, rot), pill.rect, (err_fill, 4.0, 0.0, 0.0));
                self.emit_card_sub_rect((eff, rot), pill.rect, (err_border, 4.0, bw, 1.0));
            } else {
                self.emit_card_sub_rect((eff, rot), pill.rect, (muted_pill, 4.0, 0.0, 0.0));
            }
        }
        for mr in &layout.math_rects {
            let color = mr.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let local = Rect::new(mr.x, mr.y, mr.width, mr.height);
            self.emit_card_sub_rect((eff, rot), local, (color, 0.0, 0.0, 0.0));
        }
        let rule_col = safe_linear_srgb(Oklch::new(fg.l, 0.0, 0.0, 0.80));
        let min_rule_h = 1.0 / zoom;
        for rule in &layout.rules {
            let local = Rect::new(rule.x, rule.y, rule.width, rule.thickness.max(min_rule_h));
            self.emit_card_sub_rect((eff, rot), local, (rule_col, 0.0, 0.0, 0.0));
        }
        self.pack_math_strokes(eff, rot, layout, fg_lin);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU stroke f32")]
    fn pack_math_strokes(&mut self, eff: Rect, rot: f64, layout: &CardLayout, fg_lin: LinearRgb) {
        if layout.math_strokes.is_empty() {
            return;
        }
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let start_seg = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let min_r = (0.5 / zoom) as f32;
        for st in &layout.math_strokes {
            let color = st.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p0 = node_local_to_world(Vec2::new(st.x0, st.y0), eff, rot);
            let p1 = node_local_to_world(Vec2::new(st.x1, st.y1), eff, rot);
            emit_capsule(
                (p0, p1),
                color,
                (st.stroke_width * 0.5).max(min_r),
                self.env.camera,
                &mut self.bufs.ink_floats,
            );
        }
        let seg_count = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = project_screen_bounds(eff, self.env.camera, self.env.viewport, 4.0);
        push_ink_op(
            &mut self.bufs.draw_ops,
            (start_seg, seg_count),
            1.0,
            bounds,
            &mut self.isolated_passes,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU glyph f32")]
    fn pack_card_glyphs(&mut self, eff: Rect, rot: f64, style: CardStyle, layout: &CardLayout) {
        let fg_lin = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let text_lin = style.text_color.map_or(fg_lin, safe_linear_srgb);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let is_axis_aligned = rot.abs() < 1e-6;
        let (s_rot, c_rot) = if is_axis_aligned {
            (0.0_f32, 1.0_f32)
        } else {
            (rot as f32).sin_cos()
        };

        for sg in &layout.shaped_glyphs {
            let Some(cached) = self.resolve_font_glyph(
                (sg.blob_id, sg.font_index, sg.glyph_id),
                &sg.normalized_coords,
                Some(&layout.glyph_blobs),
            ) else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let color = if sg.kind == RunKind::MathFallback {
                dest_lin
            } else {
                text_lin
            };
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (sg.x, sg.y));
            self.emit_slug_glyph((p_world, sg.font_size, (c_rot, s_rot)), color, cached);
        }

        self.pack_card_math_glyphs((eff, rot), layout, (c_rot, s_rot), fg_lin);
        self.pack_card_math_paths((eff, rot), layout, (c_rot, s_rot), fg_lin);
    }

    fn pack_card_math_glyphs(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot) = pose;
        let is_axis_aligned = rot.abs() < 1e-6;
        let font_gen = self.env.fonts.generation();
        for mg in &layout.math_glyphs {
            let stripped = mg.font_name.strip_prefix("KaTeX_").unwrap_or(&mg.font_name);
            let mkey = (fnv1a_bytes(stripped.as_bytes()), mg.mapped_char);
            let cached = if let Some(&hit) = self.bufs.fast_glyph_cache.math_glyphs.get(&mkey) {
                hit
            } else {
                let Some(fid) = FontId::parse(stripped) else {
                    continue;
                };
                let Some(blob) = self.env.fonts.math_font(fid) else {
                    continue;
                };
                let Some(gid) = self
                    .bufs
                    .charmap_cache
                    .resolve(blob, mg.mapped_char, font_gen)
                else {
                    continue;
                };
                let Some(inserted) = self.slug_cache.get_or_insert_font_glyph(
                    self.scratch,
                    blob.data(),
                    blob.id(),
                    0,
                    &[],
                    gid,
                ) else {
                    continue;
                };
                self.bufs
                    .fast_glyph_cache
                    .math_glyphs
                    .insert(mkey, inserted);
                inserted
            };
            if cached.is_empty() {
                continue;
            }
            let color = mg.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mg.x, mg.y));
            self.emit_slug_glyph((p_world, mg.font_size, trig), color, cached);
        }
    }

    fn pack_card_math_paths(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot) = pose;
        let is_axis_aligned = rot.abs() < 1e-6;
        for mp in &layout.math_paths {
            let cached = if let Some(&hit) =
                self.bufs.fast_glyph_cache.math_paths.get(&mp.path_hash)
            {
                hit
            } else {
                let Some(inserted) =
                    self.slug_cache
                        .get_or_insert_path(self.scratch, mp.path_hash, &mp.commands)
                else {
                    continue;
                };
                self.bufs
                    .fast_glyph_cache
                    .math_paths
                    .insert(mp.path_hash, inserted);
                inserted
            };
            if cached.is_empty() {
                continue;
            }
            let color = mp.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mp.x, mp.y));
            self.emit_slug_glyph((p_world, mp.scale_px, trig), color, cached);
        }
    }
}

fn fast_local_to_world(eff: Rect, rot: f64, is_axis_aligned: bool, pt: (f64, f64)) -> Vec2 {
    if is_axis_aligned {
        Vec2::new(eff.x + pt.0, eff.y + pt.1)
    } else {
        node_local_to_world(Vec2::new(pt.0, pt.1), eff, rot)
    }
}
