use super::inline_cache::{CanonicalGlyph, InlineRole, InlineTextCache};
use super::text_lod::{greeked_bar_for_span, scale_linear_alpha, text_lod_weights};
use super::{FrameBuffers, PackEnv, ViewportPacker};
use crate::frame::{
    DRAW_OP_GLYPH, GLYPH_FLOATS_PER_INSTANCE, GlyphInstance, RectOpSpec, SlugBuffers, push_draw_op,
    push_rect_op_with_mode,
};
use crate::geometry::LayoutHook;
use crate::slug::{CachedSlugGlyph, SlugGlyphCache, SlugGlyphKey, coords_hash};
use canvas_layout::FontBlobMap;
use canvas_math::{LinearRgb, Rect, Vec2};
use canvas_sync::TextCrdt;

pub(crate) struct InlineLabelSpec<'a> {
    pub text: &'a str,
    pub origin: Vec2,
    pub rot: f64,
    pub font_world: f64,
    pub max_width_world: Option<f64>,
    pub color: LinearRgb,
}

pub(crate) fn emit_centered_inline_label<T: TextCrdt>(
    env: &PackEnv<'_, T>,
    slug: &mut SlugBuffers,
    slug_cache: &mut SlugGlyphCache,
    bufs: &mut FrameBuffers,
    spec: &InlineLabelSpec<'_>,
) {
    let mut packer = ViewportPacker {
        env,
        slug,
        slug_cache,
        bufs,
        isolated_passes: 0,
    };
    packer.emit_inline_text(&InlineDraw {
        text: spec.text,
        role: InlineRole::SansMedium,
        origin: spec.origin,
        rot: spec.rot,
        font_world: spec.font_world,
        max_width_world: spec.max_width_world,
        center_x: true,
        color: spec.color,
    });
}

pub(super) struct InlineDraw<'a> {
    pub(super) text: &'a str,
    pub(super) role: InlineRole,
    pub(super) origin: Vec2,
    pub(super) rot: f64,
    pub(super) font_world: f64,
    pub(super) max_width_world: Option<f64>,
    pub(super) center_x: bool,
    pub(super) color: LinearRgb,
}

impl<T: TextCrdt> ViewportPacker<'_, T> {
    fn emit_inline_greek_bar(&mut self, draw: &InlineDraw<'_>, width_world: f64, bar_alpha: f32) {
        let zoom = canvas_math::Camera::clamped_zoom(self.env.camera.zoom);
        let vis_w = draw
            .max_width_world
            .map_or(width_world, |mw| width_world.min(mw));
        if vis_w <= 0.0 {
            return;
        }
        let start_x = if draw.center_x { -vis_w * 0.5 } else { 0.0 };
        let local_span = Rect::new(start_x, -0.82 * draw.font_world, vis_w, draw.font_world);
        let emphasized = draw.role == InlineRole::SansMedium;
        let Some(bar) = greeked_bar_for_span(local_span, zoom, emphasized, bar_alpha) else {
            return;
        };
        let local_center = Vec2::new(
            bar.rect.x + bar.rect.width * 0.5,
            bar.rect.y + bar.rect.height * 0.5,
        );
        let (sin_r, cos_r) = draw.rot.sin_cos();
        let world_center = Vec2::new(
            draw.origin.x + local_center.x * cos_r - local_center.y * sin_r,
            draw.origin.y + local_center.x * sin_r + local_center.y * cos_r,
        );
        let bounds = Rect::new(
            world_center.x - bar.rect.width * 0.5,
            world_center.y - bar.rect.height * 0.5,
            bar.rect.width,
            bar.rect.height,
        );
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad: draw.rot,
                color: scale_linear_alpha(draw.color, bar.alpha_scale),
                corner_radius: bar.corner_radius,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU glyph f32")]
    pub(super) fn emit_inline_text(&mut self, draw: &InlineDraw<'_>) {
        let zoom = canvas_math::Camera::clamped_zoom(self.env.camera.zoom);
        let lod = text_lod_weights(draw.font_world * zoom);
        if lod.glyph_alpha <= 1e-4 {
            let trimmed = draw.text.trim();
            if !trimmed.is_empty() {
                let char_count =
                    f64::from(u32::try_from(trimmed.chars().count()).unwrap_or(u32::MAX));
                let est_w = char_count * 0.54 * draw.font_world;
                self.emit_inline_greek_bar(draw, est_w, lod.bar_alpha);
            }
            return;
        }
        let Some(line) =
            self.bufs
                .inline_cache
                .get_or_shape(draw.text, draw.role, self.env.scene.layout)
        else {
            return;
        };
        self.bufs.needed_fallback_scripts |= line.needed_scripts;
        let total_w = line.width_per_px * draw.font_world;
        if lod.bar_alpha > 1e-4 {
            self.emit_inline_greek_bar(draw, total_w, lod.bar_alpha);
        }
        let glyph_color = scale_linear_alpha(draw.color, lod.glyph_alpha);
        let overflow = draw.max_width_world.is_some_and(|mw| total_w > mw + 1e-4);
        let (s_rot, c_rot) = (draw.rot as f32).sin_cos();

        if !overflow {
            let start_x = if draw.center_x { -total_w * 0.5 } else { 0.0 };
            self.emit_canonical_slice(
                &line.glyphs,
                Some(&line.blobs),
                (draw.origin, start_x, draw.rot, draw.font_world),
                ((c_rot, s_rot), glyph_color),
            );
            return;
        }

        let max_w = draw.max_width_world.unwrap_or(total_w);
        let ellipsis = self
            .bufs
            .inline_cache
            .ellipsis(draw.role, self.env.scene.layout);
        let ell_w = ellipsis
            .as_ref()
            .map_or(0.0, |e| e.width_per_px * draw.font_world);
        let budget = (max_w - ell_w).max(0.0);
        let mut keep = 0_usize;
        let mut drawn_w = 0.0_f64;
        for g in &line.glyphs {
            let right = f64::from(g.x_per_px + g.advance_per_px) * draw.font_world;
            if right <= budget {
                keep += 1;
                drawn_w = right;
            } else {
                break;
            }
        }
        let prefix = line.glyphs.get(..keep).unwrap_or(&[]);
        let start_x = if draw.center_x {
            -(drawn_w + ell_w) * 0.5
        } else {
            0.0
        };
        self.emit_canonical_slice(
            prefix,
            Some(&line.blobs),
            (draw.origin, start_x, draw.rot, draw.font_world),
            ((c_rot, s_rot), glyph_color),
        );
        if let Some(ell) = ellipsis {
            self.emit_canonical_slice(
                &ell.glyphs,
                Some(&ell.blobs),
                (draw.origin, start_x + drawn_w, draw.rot, draw.font_world),
                ((c_rot, s_rot), glyph_color),
            );
        }
    }

    pub(super) fn resolve_font_glyph(
        &mut self,
        font_spec: (u64, u32, u32),
        normalized_coords: &[i16],
        fallback_blobs: Option<&FontBlobMap>,
    ) -> Option<CachedSlugGlyph> {
        let (blob_id, font_index, glyph_id) = font_spec;
        let key = SlugGlyphKey::FontGlyph {
            font_blob_id: blob_id,
            font_index,
            coords_hash: coords_hash(normalized_coords),
            glyph_id,
        };
        if let Some(hit) = self.slug_cache.get(&key) {
            return Some(hit);
        }
        let blob = self
            .env
            .fonts
            .blob_by_id(blob_id)
            .or_else(|| fallback_blobs.and_then(|m| m.get(blob_id)))?;
        self.slug_cache.get_or_insert_font_glyph(
            self.slug,
            blob.data(),
            blob_id,
            font_index,
            normalized_coords,
            glyph_id,
        )
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU glyph f32")]
    fn emit_canonical_slice(
        &mut self,
        glyphs: &[CanonicalGlyph],
        fallback_blobs: Option<&FontBlobMap>,
        placement: (Vec2, f64, f64, f64),
        style: ((f32, f32), LinearRgb),
    ) {
        let (origin, x_offset, rot, font_world) = placement;
        let (trig, color) = style;
        let (s_rot, c_rot) = (rot.sin(), rot.cos());
        for cg in glyphs {
            let Some(cached) = self.resolve_font_glyph(
                (cg.blob_id, cg.font_index, cg.glyph_id),
                &cg.normalized_coords,
                fallback_blobs,
            ) else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let lx = x_offset + f64::from(cg.x_per_px) * font_world;
            let ly = f64::from(cg.y_offset_per_px) * font_world;
            let p_world = Vec2::new(
                origin.x + lx * c_rot - ly * s_rot,
                origin.y + lx * s_rot + ly * c_rot,
            );
            let scale_px = cg.font_size_per_px * font_world as f32;
            self.emit_slug_glyph((p_world, scale_px, trig), color, cached);
        }
    }

    #[inline]
    pub(super) fn push_slug_glyph_instance(
        &mut self,
        pose: (Vec2, f32, (f32, f32)),
        color: LinearRgb,
        cached: CachedSlugGlyph,
    ) {
        let (p_world, scale_px, (c, s)) = pose;
        let origin_rel = self.env.camera.world_to_camera_f32(p_world);
        GlyphInstance {
            origin_rel_x: origin_rel.x,
            origin_rel_y: origin_rel.y,
            m00: scale_px * c,
            m01: scale_px * s,
            m10: scale_px * s,
            m11: -scale_px * c,
            color_r: color.r,
            color_g: color.g,
            color_b: color.b,
            color_a: color.a,
            em_min_x: cached.em_min_x,
            em_min_y: cached.em_min_y,
            em_max_x: cached.em_max_x,
            em_max_y: cached.em_max_y,
            band_offset_bits: GlyphInstance::pack_band_offset(cached.band_offset),
            band_meta_bits: GlyphInstance::pack_band_meta(
                cached.h_bands,
                cached.v_bands,
                cached.flags,
            ),
        }
        .push_to(&mut self.bufs.glyph_floats);
    }

    pub(super) fn emit_slug_glyph(
        &mut self,
        pose: (Vec2, f32, (f32, f32)),
        color: LinearRgb,
        cached: CachedSlugGlyph,
    ) {
        let start_idx = self.bufs.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE;
        self.push_slug_glyph_instance(pose, color, cached);
        push_draw_op(&mut self.bufs.draw_ops, DRAW_OP_GLYPH, start_idx);
    }
}

#[expect(clippy::cast_precision_loss, reason = "glyph count to f64")]
pub(super) fn wrap_inline_lines(
    text: &str,
    limits: (f64, usize),
    shaper: (InlineRole, Option<LayoutHook<'_>>, &mut InlineTextCache),
) -> std::sync::Arc<Vec<String>> {
    let (max_em, max_lines) = limits;
    let (role, layout, cache) = shaper;
    let trimmed = text.trim();
    if trimmed.is_empty() || max_lines == 0 {
        return std::sync::Arc::new(Vec::new());
    }
    cache.get_or_wrap(trimmed, limits, (role, layout), |cache| {
        let full_w = cache
            .get_or_shape(trimmed, role, layout)
            .map_or(trimmed.chars().count() as f64 * 0.55, |l| l.width_per_px);
        if full_w <= max_em || max_em <= 1.0 {
            return vec![trimmed.to_owned()];
        }
        let space_w = cache.space_width_em(role, layout);
        let mut lines: Vec<String> = Vec::with_capacity(max_lines);
        let mut current = String::new();
        let mut current_w = 0.0_f64;
        for word in trimmed.split_whitespace() {
            let ww = cache.measure_word_em(word, role, layout);
            if current.is_empty() {
                current.push_str(word);
                current_w = ww;
            } else if current_w + space_w + ww <= max_em {
                current.push(' ');
                current.push_str(word);
                current_w += space_w + ww;
            } else {
                lines.push(core::mem::take(&mut current));
                current.push_str(word);
                current_w = ww;
                if lines.len() == max_lines {
                    if let Some(last) = lines.last_mut()
                        && !last.ends_with("...")
                    {
                        last.push_str("...");
                    }
                    return lines;
                }
            }
        }
        if !current.is_empty() && lines.len() < max_lines {
            lines.push(current);
        }
        lines
    })
}
