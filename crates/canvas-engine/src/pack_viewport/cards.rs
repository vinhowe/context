use super::ViewportPacker;
use super::cache::fnv1a_bytes;
use super::shapes::{destructive_oklch, muted_oklch, srgb_to_linear_rgba};
use super::text_lod::{
    GREEK_FADE_END_PX, GREEK_FADE_START_PX, GreekTone, collect_card_greek_lines,
    greeked_bar_for_span, scale_linear_alpha, text_lod_weights,
};
use crate::card_links::try_pack_inline_favicon;
use crate::frame::{
    DRAW_OP_GLYPH, GLYPH_FLOATS_PER_INSTANCE, INK_FLOATS_PER_SEGMENT, RectOpSpec, emit_capsule,
    pack_anchor_bounds, push_draw_op_span, push_ink_op, push_rect_op_with_mode, safe_linear_srgb,
};
use crate::geometry::node_local_to_world;
use crate::selection_style::style_schema::{
    resolve_card_fill_oklch, resolve_card_stroke_oklch, resolve_card_text_oklch,
};
use crate::slug::CachedSlugGlyph;
use canvas_layout::{CardLayout, RunKind};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, CardShape, CardStyle};
use canvas_sync::TextCrdt;
use ratex_font::FontId;
use skrifa::{FontRef, MetadataProvider};

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn pack_card_node(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        fill: Oklch,
        style: CardStyle,
    ) {
        self.pack_card_surface_and_decorations(pose, layout, fill, style);
        self.pack_card_glyphs(pose, fill, style, layout);
    }

    pub(super) fn pack_card_surface_and_decorations(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        fill: Oklch,
        style: CardStyle,
    ) {
        self.bufs.needed_fallback_scripts |= layout.needed_fallback_scripts;
        let (eff, rot) = pose;
        let resolved_fill = if style.chrome == CardChrome::Card {
            resolve_card_fill_oklch(fill, self.env.is_dark)
        } else {
            None
        };
        if style.chrome == CardChrome::Card {
            let shape_base = style.shape.shader_code() * 2.0;
            let corner_radius = match style.shape {
                CardShape::Rect => 12.0,
                CardShape::Ellipse => 0.0,
                CardShape::Diamond => 8.0,
            };
            if let Some(surface) = resolved_fill {
                push_rect_op_with_mode(
                    &mut self.bufs.draw_ops,
                    &mut self.bufs.rect_floats,
                    RectOpSpec {
                        bounds: eff,
                        rotation_rad: rot,
                        color: safe_linear_srgb(surface),
                        corner_radius,
                        stroke_width: if style.stroke.is_some() { 0.0 } else { 1.0 },
                        stroke_mode: shape_base,
                    },
                    self.env.camera,
                );
            }
            if let Some(stroke) = style.stroke {
                let stroke_col = resolve_card_stroke_oklch(stroke.color, self.env.is_dark);
                push_rect_op_with_mode(
                    &mut self.bufs.draw_ops,
                    &mut self.bufs.rect_floats,
                    RectOpSpec {
                        bounds: eff,
                        rotation_rad: rot,
                        color: safe_linear_srgb(stroke_col),
                        corner_radius,
                        stroke_width: stroke.width,
                        stroke_mode: shape_base + 1.0,
                    },
                    self.env.camera,
                );
            }
        }
        let text_oklch = resolve_card_text_oklch(resolved_fill, style.text_color, self.env.is_dark);
        let dy = canvas_layout::card_vertical_offset(&style, eff.height, layout.content_height);
        self.pack_card_decorations((eff, rot, dy), layout, text_oklch);
        self.pack_card_greek_bars((eff, rot, dy), layout, style, text_oklch);
    }

    fn resolve_card_palette(
        &self,
        text_oklch: Oklch,
        has_links: bool,
    ) -> (LinearRgb, LinearRgb, LinearRgb) {
        let text_lin = safe_linear_srgb(text_oklch);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let link_lin = if has_links {
            let link_oklch = if text_oklch.l > 0.55 {
                Oklch::new(0.75, 0.14, 248.0, 1.0)
            } else {
                Oklch::new(0.46, 0.16, 252.0, 1.0)
            };
            safe_linear_srgb(link_oklch)
        } else {
            text_lin
        };
        (text_lin, link_lin, dest_lin)
    }

    fn pack_card_greek_bars(
        &mut self,
        pose: (Rect, f64, f64),
        layout: &CardLayout,
        style: CardStyle,
        text_oklch: Oklch,
    ) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        if layout.runs.is_empty() || style.base_font_size * zoom >= GREEK_FADE_START_PX * 1.35 {
            return;
        }
        let lines = collect_card_greek_lines(&layout.runs, zoom);
        if lines.is_empty() {
            return;
        }
        let (eff, rot, dy) = pose;
        let (text_lin, link_lin, dest_lin) =
            self.resolve_card_palette(text_oklch, !layout.links.is_empty());
        for line in lines {
            let lod = text_lod_weights(line.font_size * zoom);
            let shifted = Rect::new(
                line.span.x,
                line.span.y + dy,
                line.span.width,
                line.span.height,
            );
            let Some(bar) = greeked_bar_for_span(shifted, zoom, line.emphasized, lod.bar_alpha)
            else {
                continue;
            };
            let base = match line.tone {
                GreekTone::Body => text_lin,
                GreekTone::Link => link_lin,
                GreekTone::Error => dest_lin,
            };
            let col = scale_linear_alpha(base, bar.alpha_scale);
            self.emit_card_sub_rect((eff, rot), bar.rect, (col, bar.corner_radius, 0.0, 0.0));
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU deco f32")]
    fn pack_card_decorations(&mut self, pose: (Rect, f64, f64), layout: &CardLayout, fg: Oklch) {
        let (eff, rot, dy) = pose;
        let shift = |r: Rect| Rect::new(r.x, r.y + dy, r.width, r.height);
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg_lin = safe_linear_srgb(fg);
        let muted = muted_oklch(self.env.is_dark);
        let muted_pill = safe_linear_srgb(Oklch::new(muted.l, muted.c, muted.h, 0.90));
        let dest = destructive_oklch(self.env.is_dark);
        let err_fill = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.10));
        let err_border = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.40));
        let bw = (1.0 / zoom) as f32;

        for pill in &layout.pills {
            let rect = shift(pill.rect);
            if pill.is_error {
                self.emit_card_sub_rect((eff, rot), rect, (err_fill, 4.0, 0.0, 0.0));
                self.emit_card_sub_rect((eff, rot), rect, (err_border, 4.0, bw, 1.0));
            } else {
                self.emit_card_sub_rect((eff, rot), rect, (muted_pill, 4.0, 0.0, 0.0));
            }
        }
        for mr in &layout.math_rects {
            let color = mr.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let local = Rect::new(mr.x, mr.y + dy, mr.width, mr.height);
            self.emit_card_sub_rect((eff, rot), local, (color, 0.0, 0.0, 0.0));
        }
        let rule_col = safe_linear_srgb(Oklch::new(fg.l, 0.0, 0.0, 0.80));
        let min_rule_h = 1.0 / zoom;
        for rule in &layout.rules {
            let local = Rect::new(
                rule.x,
                rule.y + dy,
                rule.width,
                rule.thickness.max(min_rule_h),
            );
            self.emit_card_sub_rect((eff, rot), local, (rule_col, 0.0, 0.0, 0.0));
        }
        if !layout.links.is_empty() {
            let link_fallback = safe_linear_srgb(Oklch::new(fg.l, 0.0, 0.0, 0.20));
            for link in &layout.links {
                if let (Some(icon_rect), Some(host)) = (link.icon_rect, link.host.as_deref()) {
                    let shifted = shift(icon_rect);
                    if !try_pack_inline_favicon((eff, rot), shifted, host, self.env, self.bufs) {
                        let r = (shifted.width * 0.28) as f32;
                        self.emit_card_sub_rect((eff, rot), shifted, (link_fallback, r, 0.0, 0.0));
                    }
                }
            }
        }
        self.pack_math_strokes(pose, layout, fg_lin);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU stroke f32")]
    fn pack_math_strokes(
        &mut self,
        pose: (Rect, f64, f64),
        layout: &CardLayout,
        fg_lin: LinearRgb,
    ) {
        if layout.math_strokes.is_empty() {
            return;
        }
        let (eff, rot, dy) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let start_seg = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let min_r = (0.5 / zoom) as f32;
        for st in &layout.math_strokes {
            let color = st.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p0 = node_local_to_world(Vec2::new(st.x0, st.y0 + dy), eff, rot);
            let p1 = node_local_to_world(Vec2::new(st.x1, st.y1 + dy), eff, rot);
            emit_capsule(
                (p0, p1),
                color,
                (st.stroke_width * 0.5).max(min_r),
                self.env.camera,
                &mut self.bufs.ink_floats,
            );
        }
        let seg_count = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = pack_anchor_bounds(eff, self.env.camera, 4.0 / zoom);
        push_ink_op(
            &mut self.bufs.draw_ops,
            (start_seg, seg_count),
            1.0,
            bounds,
            &mut self.isolated_passes,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU glyph f32")]
    pub(super) fn pack_card_glyphs(
        &mut self,
        pose: (Rect, f64),
        fill: Oklch,
        style: CardStyle,
        layout: &CardLayout,
    ) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        if style.base_font_size * 2.5 * zoom <= GREEK_FADE_END_PX {
            return;
        }
        let (eff, rot) = pose;
        let resolved_fill = if style.chrome == CardChrome::Card {
            resolve_card_fill_oklch(fill, self.env.is_dark)
        } else {
            None
        };
        let text_oklch = resolve_card_text_oklch(resolved_fill, style.text_color, self.env.is_dark);
        let dy = canvas_layout::card_vertical_offset(&style, eff.height, layout.content_height);
        let (text_lin, link_lin, dest_lin) =
            self.resolve_card_palette(text_oklch, !layout.links.is_empty());
        let fg_lin = text_lin;
        let is_axis_aligned = rot.abs() < 1e-6;
        let (s_rot, c_rot) = if is_axis_aligned {
            (0.0_f32, 1.0_f32)
        } else {
            (rot as f32).sin_cos()
        };

        let start_idx = self.bufs.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE;
        for sg in &layout.shaped_glyphs {
            let lod = text_lod_weights(f64::from(sg.font_size) * zoom);
            if lod.glyph_alpha <= 1e-4 {
                continue;
            }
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
            let base = match sg.kind {
                RunKind::MathFallback => dest_lin,
                RunKind::Link => link_lin,
                _ => text_lin,
            };
            let color = scale_linear_alpha(base, lod.glyph_alpha);
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (sg.x, sg.y + dy));
            self.push_slug_glyph_instance((p_world, sg.font_size, (c_rot, s_rot)), color, cached);
        }

        self.pack_card_math_glyphs((eff, rot, dy), layout, (c_rot, s_rot), fg_lin);
        self.pack_card_math_paths((eff, rot, dy), layout, (c_rot, s_rot), fg_lin);
        let added = self.bufs.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE - start_idx;
        push_draw_op_span(&mut self.bufs.draw_ops, DRAW_OP_GLYPH, start_idx, added);
    }

    fn resolve_math_glyph(&mut self, font_name: &str, ch: char) -> Option<CachedSlugGlyph> {
        let stripped = font_name.strip_prefix("KaTeX_").unwrap_or(font_name);
        let mkey = (fnv1a_bytes(stripped.as_bytes()), ch);
        if let Some(&hit) = self.slug_cache.math_glyphs.get(&mkey) {
            return Some(hit);
        }
        let fid = FontId::parse(stripped)?;
        let blob = self.env.fonts.math_font(fid)?;
        let gid = FontRef::from_index(blob.data(), 0)
            .ok()?
            .charmap()
            .map(ch)?
            .to_u32();
        if gid == 0 {
            return None;
        }
        let cached = self.slug_cache.get_or_insert_font_glyph(
            self.slug,
            blob.data(),
            blob.id(),
            0,
            &[],
            gid,
        )?;
        self.slug_cache.math_glyphs.insert(mkey, cached);
        Some(cached)
    }

    fn pack_card_math_glyphs(
        &mut self,
        pose: (Rect, f64, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot, dy) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let is_axis_aligned = rot.abs() < 1e-6;
        for mg in &layout.math_glyphs {
            let lod = text_lod_weights(f64::from(mg.font_size) * zoom);
            if lod.glyph_alpha <= 1e-4 {
                continue;
            }
            let Some(cached) = self.resolve_math_glyph(&mg.font_name, mg.mapped_char) else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let color = scale_linear_alpha(
                mg.color_rgba.map_or(fg_lin, srgb_to_linear_rgba),
                lod.glyph_alpha,
            );
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mg.x, mg.y + dy));
            self.push_slug_glyph_instance((p_world, mg.font_size, trig), color, cached);
        }
    }

    fn pack_card_math_paths(
        &mut self,
        pose: (Rect, f64, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot, dy) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let is_axis_aligned = rot.abs() < 1e-6;
        for mp in &layout.math_paths {
            let lod = text_lod_weights(f64::from(mp.scale_px) * zoom);
            if lod.glyph_alpha <= 1e-4 {
                continue;
            }
            let Some(cached) =
                self.slug_cache
                    .get_or_insert_path(self.slug, mp.path_hash, &mp.commands)
            else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let color = scale_linear_alpha(
                mp.color_rgba.map_or(fg_lin, srgb_to_linear_rgba),
                lod.glyph_alpha,
            );
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mp.x, mp.y + dy));
            self.push_slug_glyph_instance((p_world, mp.scale_px, trig), color, cached);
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
