//! Rust-planned, complexity-driven Sparse Quadtree Tile Pyramid for `O(pixels)` 120 Hz scaling.
//!
//! When a dense viewport exceeds the vector primitive budget (e.g. 10k–1M+ ink strokes), Rust
//! partitions the static world into a power-of-2 quadtree of `512×512` physical-pixel GPU tiles
//! backed by a fixed-capacity LRU `texture_2d_array` pool. WebGPU and iPad Metal stay thin
//! executors: they bake at most `MAX_BAKE_TILES_PER_FRAME` dirty tiles per frame using the exact
//! existing SDF/Slug/`TranslucentStrokeAtlas` shaders, then composite the viewport in a single
//! instanced draw call while active wet ink, recently committed hot strokes (LSM-tree hot layer),
//! dragged nodes, selection chrome, and peers render live on top at 120 Hz.

pub(crate) mod engine_api;
pub(crate) mod planner;
mod pool;

use crate::frame::{GpuFrame, ImageAssetDescriptor};
use crate::pack_viewport::retained::StaticSceneKey;
use canvas_math::{Rect, Vec2};
use canvas_schema::NodeId;

/// Physical width & height in pixels of each layer in the host `texture_2d_array` tile pool.
pub const TILE_PX: u32 = 512;

/// Stride in `f32` elements for each 48-byte aligned GPU `TileQuad` instance (`3 × vec4<f32>`):
/// `[world_rel_x, world_rel_y, world_w, world_h, uv_min_x, uv_min_y, uv_max_x, uv_max_y, layer, opacity, 0, 0]`.
pub const TILE_QUAD_FLOATS: usize = 12;

/// Maximum dirty tiles baked into the GPU pool per frame to guarantee sub-millisecond bake budgets.
pub const MAX_BAKE_TILES_PER_FRAME: usize = 2;

/// Hysteresis thresholds (static primitives = ink segments + rects + glyphs) for complexity-driven activation.
pub(crate) const TILE_ENTER_PRIMITIVES: usize = 4_000;
pub(crate) const TILE_EXIT_PRIMITIVES: usize = 2_500;

/// Maximum newly committed top-z-order strokes kept in the LSM hot vector layer before compacting into tiles.
pub(crate) const MAX_HOT_UNCOMPACTED_INKS: usize = 128;

/// Idle duration after committing hot strokes before compacting them into their touched tiles.
pub(crate) const HOT_COMPACT_SETTLE_SECS: f64 = 0.35;

pub(crate) const MIN_TILE_LEVEL: i8 = -4;
pub(crate) const MAX_TILE_LEVEL: i8 = 10;

/// Non-document, zoom-independent signature whose change invalidates all cached tile pixels.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct TileEnvSig {
    board_id: String,
    text_rev: u64,
    font_gen: u64,
    slug_epoch: u64,
    dpr_bits: u64,
    is_dark: bool,
    html_in_canvas_enabled: bool,
    editing_id: Option<NodeId>,
    interacting_widget: Option<NodeId>,
    selection_hash: u64,
    paused_widgets_hash: u64,
    favicons_epoch: u64,
    dimmed_hash: u64,
}

impl TileEnvSig {
    pub(crate) fn from_static_key(k: &StaticSceneKey) -> Self {
        Self {
            board_id: k.board_id.clone(),
            text_rev: k.text_rev,
            font_gen: k.font_gen,
            slug_epoch: k.slug_epoch,
            dpr_bits: k.dpr_bits,
            is_dark: k.is_dark,
            html_in_canvas_enabled: k.html_in_canvas_enabled,
            editing_id: k.editing_id.clone(),
            interacting_widget: k.interacting_widget.clone(),
            selection_hash: k.selection_hash,
            paused_widgets_hash: k.paused_widgets_hash,
            favicons_epoch: k.favicons_epoch,
            dimmed_hash: k.dimmed_hash,
        }
    }
}

/// Unique world-space quadtree tile identifier `(level, tx, ty)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TileKey {
    pub level: i8,
    pub tx: i32,
    pub ty: i32,
}

/// Strategy for producing one `512×512` tile layer in the GPU pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TileBakeSource {
    /// Pack and rasterize static vector/image geometry intersecting `world_rect`.
    Vector,
    /// 2×2 GPU-downsample up to 4 already-cached child layers `(0,0), (1,0), (0,1), (1,1)`.
    DownsampleChildren { layers: [Option<u16>; 4] },
}

/// Host bake instruction describing one `512×512` tile layer to render into the tile pool.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TileBakeSpec {
    pub layer: u16,
    pub key: TileKey,
    pub world_rect: Rect,
    pub tile_px: u32,
    pub tile_logical_px: f64,
    pub tile_zoom: f64,
    pub dpr: f64,
    pub is_dark: bool,
    pub source: TileBakeSource,
}

/// One visible composited tile quad emitted for the host's single instanced `TileComposite` draw call.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TileCompositeQuad {
    pub(crate) world_rect: Rect,
    pub(crate) uv: [f32; 4],
    pub(crate) layer: u16,
    pub(crate) opacity: f32,
}

/// Borrowed GPU staging buffers for baking one `512×512` tile layer into the host `TileAtlasPool`.
#[derive(Debug)]
pub struct TileBakeFrame<'a> {
    pub layer: u16,
    pub tile_px: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub zoom: f32,
    pub dpr: f32,
    pub is_dark: bool,
    pub rect_floats: &'a [f32],
    pub ink_floats: &'a [f32],
    pub draw_ops: &'a [f32],
    pub glyph_floats: &'a [f32],
    pub slug_curves: &'a [f32],
    pub slug_bands: &'a [u32],
    pub slug_epoch: u64,
    pub image_quad_floats: &'a [f32],
    pub image_assets: &'a [ImageAssetDescriptor],
    pub image_assets_epoch: u64,
    /// Non-empty when baking via 2×2 GPU downsample of cached child tile layers (`12` floats/quad).
    pub tile_composite_floats: &'a [f32],
}

impl<'a> TileBakeFrame<'a> {
    /// View this tile bake frame as a standard `GpuFrame` (e.g. for CPU raster parity testing).
    #[must_use]
    pub fn as_gpu_frame(&self) -> GpuFrame<'a> {
        GpuFrame {
            zoom: self.zoom,
            anchor_offset_rel: [0.0, 0.0],
            static_epoch: 0,
            static_rect_floats: 0,
            static_ink_floats: 0,
            static_glyph_floats: 0,
            static_image_quad_floats: 0,
            rect_floats: self.rect_floats,
            ink_floats: self.ink_floats,
            draw_ops: self.draw_ops,
            overlay_draw_op_start: self.draw_ops.len(),
            glyph_floats: self.glyph_floats,
            slug_curves: self.slug_curves,
            slug_bands: self.slug_bands,
            slug_epoch: self.slug_epoch,
            image_quad_floats: self.image_quad_floats,
            image_assets: self.image_assets,
            image_assets_epoch: self.image_assets_epoch,
            tile_composite_floats: self.tile_composite_floats,
        }
    }
}

/// Return the 4 direct child tile keys `(0,0), (1,0), (0,1), (1,1)` one level finer than `key`.
#[must_use]
pub(crate) fn child_tile_keys(key: TileKey) -> Option<[TileKey; 4]> {
    if key.level <= MIN_TILE_LEVEL {
        return None;
    }
    let child_level = key.level.checked_sub(1)?;
    let bx = key.tx.checked_mul(2)?;
    let by = key.ty.checked_mul(2)?;
    Some([
        TileKey {
            level: child_level,
            tx: bx,
            ty: by,
        },
        TileKey {
            level: child_level,
            tx: bx.checked_add(1)?,
            ty: by,
        },
        TileKey {
            level: child_level,
            tx: bx,
            ty: by.checked_add(1)?,
        },
        TileKey {
            level: child_level,
            tx: bx.checked_add(1)?,
            ty: by.checked_add(1)?,
        },
    ])
}

/// World-space width and height covered by one tile at `level` (`512 * 2^level`).
#[must_use]
pub fn tile_world_size(level: i8) -> f64 {
    f64::from(TILE_PX) * 2.0_f64.powi(i32::from(level))
}

/// Exact world-space rectangle covered by `key`.
#[must_use]
pub fn tile_world_rect(key: TileKey) -> Rect {
    let s = tile_world_size(key.level);
    Rect::new(f64::from(key.tx) * s, f64::from(key.ty) * s, s, s)
}

/// Choose the finest power-of-2 quadtree level whose texel density is >= `zoom * dpr`.
#[expect(clippy::cast_possible_truncation, reason = "clamped tile level i8")]
#[must_use]
pub fn target_tile_level(zoom: f64, dpr: f64) -> i8 {
    let eff = (zoom * dpr).clamp(1e-4, 64.0);
    let raw = (-eff.log2()).floor();
    raw.clamp(f64::from(MIN_TILE_LEVEL), f64::from(MAX_TILE_LEVEL)) as i8
}

/// Inclusive `(tx_min, tx_max, ty_min, ty_max)` tile index range intersecting `world_rect`.
#[expect(clippy::cast_possible_truncation, reason = "clamped tile index i32")]
#[must_use]
pub fn visible_tile_range(world_rect: Rect, level: i8) -> Option<(i32, i32, i32, i32)> {
    if ![
        world_rect.x,
        world_rect.y,
        world_rect.width,
        world_rect.height,
    ]
    .into_iter()
    .all(f64::is_finite)
        || world_rect.width <= 0.0
        || world_rect.height <= 0.0
    {
        return None;
    }
    let s = tile_world_size(level);
    let x0 = (world_rect.x / s).floor();
    let y0 = (world_rect.y / s).floor();
    let x1 = ((world_rect.x + world_rect.width - 1e-6).max(world_rect.x) / s).floor();
    let y1 = ((world_rect.y + world_rect.height - 1e-6).max(world_rect.y) / s).floor();
    let limit = f64::from(i32::MAX / 4);
    if [x0, y0, x1, y1].into_iter().any(|v| v.abs() > limit) {
        return None;
    }
    Some((x0 as i32, x1 as i32, y0 as i32, y1 as i32))
}

/// Number of tiles in an inclusive range `(tx0..=tx1, ty0..=ty1)`.
#[must_use]
pub fn tile_range_count(range: (i32, i32, i32, i32)) -> usize {
    let cols = (i64::from(range.1) - i64::from(range.0) + 1).max(0);
    let rows = (i64::from(range.3) - i64::from(range.2) + 1).max(0);
    usize::try_from(cols.saturating_mul(rows)).unwrap_or(usize::MAX)
}

/// Choose the finest tile level at or coarser than `target_tile_level` whose visible tile range fits within `2/3 * capacity`.
#[must_use]
pub(crate) fn choose_pool_fitting_level(
    view_world: Rect,
    zoom: f64,
    dpr: f64,
    capacity: u16,
) -> Option<(i8, (i32, i32, i32, i32))> {
    let max_visible = usize::from(capacity).saturating_mul(2) / 3;
    if max_visible == 0 {
        return None;
    }
    let mut level = target_tile_level(zoom, dpr);
    while level <= MAX_TILE_LEVEL {
        let range = visible_tile_range(view_world, level)?;
        if tile_range_count(range) <= max_visible {
            return Some((level, range));
        }
        level = level.saturating_add(1);
    }
    None
}

/// Compute the ancestor tile key `steps` levels coarser (`steps >= 1`) and the cropped sub-UV rect.
#[expect(clippy::cast_precision_loss, reason = "small power-of-2 UV scale")]
#[must_use]
pub fn ancestor_tile_uv(key: TileKey, steps: i8) -> Option<(TileKey, [f32; 4])> {
    if steps <= 0 || steps > 6 {
        return None;
    }
    let next_level = key.level.checked_add(steps)?;
    if next_level > MAX_TILE_LEVEL {
        return None;
    }
    let scale = 1_i32.checked_shl(u32::try_from(steps).ok()?)?;
    let ax = key.tx.div_euclid(scale);
    let ay = key.ty.div_euclid(scale);
    let rx = key.tx.rem_euclid(scale);
    let ry = key.ty.rem_euclid(scale);
    let inv = 1.0 / (scale as f32);
    let u0 = (rx as f32) * inv;
    let v0 = (ry as f32) * inv;
    Some((
        TileKey {
            level: next_level,
            tx: ax,
            ty: ay,
        },
        [u0, v0, u0 + inv, v0 + inv],
    ))
}

/// Pack visible `TileCompositeQuad`s into camera-relative 12-float (`48`-byte) GPU instances.
#[expect(
    clippy::cast_possible_truncation,
    reason = "camera-relative f32 tile quad"
)]
pub(crate) fn pack_tile_quad_floats(
    quads: &[TileCompositeQuad],
    camera_origin: Vec2,
    out: &mut Vec<f32>,
) {
    out.clear();
    out.reserve(quads.len().saturating_mul(TILE_QUAD_FLOATS));
    for q in quads {
        out.extend_from_slice(&[
            (q.world_rect.x - camera_origin.x) as f32,
            (q.world_rect.y - camera_origin.y) as f32,
            q.world_rect.width as f32,
            q.world_rect.height as f32,
            q.uv[0],
            q.uv[1],
            q.uv[2],
            q.uv[3],
            f32::from(q.layer),
            q.opacity,
            0.0,
            0.0,
        ]);
    }
}
