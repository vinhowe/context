//! Frozen GPU instance & draw-buffer view types shared across `frame`, `pack_viewport`,
//! `pack_media`, `card_links`, and the headless `raster` engine.

use crate::frame::tile_pyramid::TILE_QUAD_FLOATS;
use crate::frame::{
    DRAW_OP_FLOATS, GLYPH_FLOATS_PER_INSTANCE, IMAGE_FLOATS_PER_QUAD, INK_FLOATS_PER_SEGMENT,
    RECT_FLOATS_PER_INSTANCE, SLUG_FLOATS_PER_CURVE,
};
use crate::pack_media::ImageAssetDescriptor;

/// Pack a 23-bit unsigned integer into an `f32` keeping exponent bits `0` (never NaN/Inf).
#[must_use]
pub const fn pack_u23_bits(value: u32) -> f32 {
    f32::from_bits(value & 0x007f_ffff)
}

/// Frozen 64-byte (`16 x f32`) GPU instance for `DRAW_OP_GLYPH` (Slug quadratic Bézier winding shader).
///
/// Shader transform convention (WGSL & MSL):
/// `world_rel = vec2(origin_rel_x, origin_rel_y) + vec2(m00 * em.x + m01 * em.y, m10 * em.x + m11 * em.y)`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlyphInstance {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub m00: f32,
    pub m01: f32,
    pub m10: f32,
    pub m11: f32,
    pub color_r: f32,
    pub color_g: f32,
    pub color_b: f32,
    pub color_a: f32,
    pub em_min_x: f32,
    pub em_min_y: f32,
    pub em_max_x: f32,
    pub em_max_y: f32,
    pub band_offset_bits: f32,
    pub band_meta_bits: f32,
}

impl GlyphInstance {
    /// Pack `(h_bands, v_bands, flags)` into `band_meta_bits` keeping exponent bits `< 0xFF` (never NaN).
    #[must_use]
    pub const fn pack_band_meta(h_bands: u8, v_bands: u8, flags: u8) -> f32 {
        let bits = (h_bands as u32) | ((v_bands as u32) << 8) | (((flags & 0x7f) as u32) << 16);
        f32::from_bits(bits)
    }

    /// Pack a 23-bit band header offset into `band_offset_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_band_offset(offset: u32) -> f32 {
        pack_u23_bits(offset)
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; GLYPH_FLOATS_PER_INSTANCE] {
        [
            self.origin_rel_x,
            self.origin_rel_y,
            self.m00,
            self.m01,
            self.m10,
            self.m11,
            self.color_r,
            self.color_g,
            self.color_b,
            self.color_a,
            self.em_min_x,
            self.em_min_y,
            self.em_max_x,
            self.em_max_y,
            self.band_offset_bits,
            self.band_meta_bits,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Frozen 32-byte (`8 x f32`, `2 x vec4<f32>`) quadratic Bézier curve in font em-space (`slug_curves`).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlugCurve {
    pub p0_x: f32,
    pub p0_y: f32,
    pub p1_x: f32,
    pub p1_y: f32,
    pub p2_x: f32,
    pub p2_y: f32,
    pub pad0: f32,
    pub pad1: f32,
}

impl SlugCurve {
    #[must_use]
    pub const fn new(p0: [f32; 2], p1: [f32; 2], p2: [f32; 2]) -> Self {
        Self {
            p0_x: p0[0],
            p0_y: p0[1],
            p1_x: p1[0],
            p1_y: p1[1],
            p2_x: p2[0],
            p2_y: p2[1],
            pad0: 0.0,
            pad1: 0.0,
        }
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; SLUG_FLOATS_PER_CURVE] {
        [
            self.p0_x, self.p0_y, self.p1_x, self.p1_y, self.p2_x, self.p2_y, self.pad0, self.pad1,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Frozen 8-byte (`2 x u32`) acceleration band header entry in `slug_bands`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlugBand {
    pub list_offset: u32,
    pub count: u32,
}

impl SlugBand {
    pub fn push_to(self, out: &mut Vec<u32>) {
        out.push(self.list_offset);
        out.push(self.count);
    }
}

/// Frozen 64-byte (`16 x f32`) GPU instance for `DRAW_OP_IMAGE` textured quads.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageQuadInstance {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub width: f32,
    pub height: f32,
    pub uv_min_x: f32,
    pub uv_min_y: f32,
    pub uv_max_x: f32,
    pub uv_max_y: f32,
    pub rotation_rad: f32,
    pub corner_radius: f32,
    pub flags_bits: f32,
    pub texture_id_bits: f32,
    pub tint_r: f32,
    pub tint_g: f32,
    pub tint_b: f32,
    pub tint_a: f32,
}

impl ImageQuadInstance {
    /// Pack 23-bit quad flags into `flags_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_flags(flags: u32) -> f32 {
        pack_u23_bits(flags)
    }

    /// Pack a 23-bit texture ID into `texture_id_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_texture_id(texture_id: u32) -> f32 {
        pack_u23_bits(texture_id)
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; IMAGE_FLOATS_PER_QUAD] {
        [
            self.origin_rel_x,
            self.origin_rel_y,
            self.width,
            self.height,
            self.uv_min_x,
            self.uv_min_y,
            self.uv_max_x,
            self.uv_max_y,
            self.rotation_rad,
            self.corner_radius,
            self.flags_bits,
            self.texture_id_bits,
            self.tint_r,
            self.tint_g,
            self.tint_b,
            self.tint_a,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Borrowed view over pre-allocated, aligned GPU instance & unified z-ordered draw-op buffers.
#[derive(Debug)]
pub struct GpuFrame<'a> {
    pub zoom: f32,
    pub anchor_offset_rel: [f32; 2],
    pub static_epoch: u64,
    pub static_rect_floats: usize,
    pub static_ink_floats: usize,
    pub static_glyph_floats: usize,
    pub static_image_quad_floats: usize,
    pub rect_floats: &'a [f32],
    pub ink_floats: &'a [f32],
    pub draw_ops: &'a [f32],
    pub overlay_draw_op_start: usize,
    pub glyph_floats: &'a [f32],
    pub slug_curves: &'a [f32],
    pub slug_bands: &'a [u32],
    pub slug_epoch: u64,
    pub image_quad_floats: &'a [f32],
    pub image_assets: &'a [ImageAssetDescriptor],
    pub image_assets_epoch: u64,
    pub tile_composite_floats: &'a [f32],
}

impl GpuFrame<'_> {
    #[must_use]
    pub fn rect_count(&self) -> usize {
        self.rect_floats.len() / RECT_FLOATS_PER_INSTANCE
    }

    #[must_use]
    pub fn ink_segment_count(&self) -> usize {
        self.ink_floats.len() / INK_FLOATS_PER_SEGMENT
    }

    #[must_use]
    pub fn draw_op_count(&self) -> usize {
        self.draw_ops.len() / DRAW_OP_FLOATS
    }

    #[must_use]
    pub fn glyph_count(&self) -> usize {
        self.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE
    }

    #[must_use]
    pub fn slug_curve_count(&self) -> usize {
        self.slug_curves.len() / SLUG_FLOATS_PER_CURVE
    }

    #[must_use]
    pub fn slug_band_u32_count(&self) -> usize {
        self.slug_bands.len()
    }

    #[must_use]
    pub fn image_quad_count(&self) -> usize {
        self.image_quad_floats.len() / IMAGE_FLOATS_PER_QUAD
    }

    #[must_use]
    pub fn tile_composite_quad_count(&self) -> usize {
        self.tile_composite_floats.len() / TILE_QUAD_FLOATS
    }
}
