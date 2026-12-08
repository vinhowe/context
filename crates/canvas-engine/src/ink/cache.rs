//! Dense rank-indexed GPU ink segment arena keyed by `(InkLodTier, SpatialIndex rank)`.
//!
//! Stores pre-packed 12-float (`[x0, y0, x1, y1, r, g, b, a, r0, r1, cx, cy]`) capsule records
//! relative to `packed_anchor` in one contiguous `Vec<f32>` arena, invalidated strictly via
//! `BoardDoc` deltas and `SpatialIndex::layout_epoch` — eliminating per-stroke `String` `HashMap`
//! probes, fingerprinting, OKLCH conversions, and per-segment `f64 -> f32` casts on warm rebuilds.

use super::InkLodTier;
use super::tessellate::tessellate_packed_segments;
use crate::frame::{DIMMED_ERASE_OPACITY, INK_FLOATS_PER_SEGMENT, safe_themed_linear_srgb};
use crate::pack_viewport::cache::FastMap;
use crate::spatial::SpatialIndex;
use canvas_math::{Camera, LinearRgb, Oklch, Vec2};
use canvas_schema::{BoardId, InkStroke};
use canvas_sync::BoardDoc;

const MISS_LEN: u32 = u32::MAX;
const MAX_CACHED_INK_FLOATS: usize = 1_500_000 * INK_FLOATS_PER_SEGMENT;

#[derive(Debug, Clone, Copy)]
struct PackedSpan {
    start: u32,
    len: u32,
    raw_alpha: f32,
    base_width: f32,
}

impl PackedSpan {
    const MISS: Self = Self {
        start: 0,
        len: MISS_LEN,
        raw_alpha: 1.0,
        base_width: 0.0,
    };

    const fn is_hit(self) -> bool {
        self.len != MISS_LEN
    }
}

/// Dense rank-indexed pre-packed GPU ink arena partitioned by `InkLodTier`.
#[derive(Debug, Default)]
pub(crate) struct InkTessCache {
    synced_board: Option<BoardId>,
    synced_layout_epoch: u64,
    synced_rev: u64,
    synced_len: usize,
    synced_is_dark: bool,
    has_anchor: bool,
    packed_anchor: Vec2,
    arena: Vec<f32>,
    tiers: [Vec<PackedSpan>; 5],
    color_cache: FastMap<[u32; 4], LinearRgb>,
}

impl InkTessCache {
    /// Synchronize active canvas polarity, invalidating cached vertex colors when theme flips.
    pub(crate) fn sync_theme(&mut self, is_dark: bool) {
        if self.synced_is_dark != is_dark {
            self.synced_is_dark = is_dark;
            self.clear_all();
            self.color_cache.clear();
        }
    }

    /// Cached theme-adapted `Oklch -> Display P3 LinearRgb` conversion for ink & connector colors.
    pub(crate) fn resolve_color(&mut self, color: Oklch) -> LinearRgb {
        let key = [
            color.l.to_bits(),
            color.c.to_bits(),
            color.h.to_bits(),
            color.a.to_bits(),
        ];
        if let Some(&hit) = self.color_cache.get(&key) {
            return hit;
        }
        let lin = safe_themed_linear_srgb(color, self.synced_is_dark);
        if self.color_cache.len() >= 256 {
            self.color_cache.clear();
        }
        self.color_cache.insert(key, lin);
        lin
    }

    /// Synchronize the dense rank table with `doc` and `spatial` in `O(|deltas|)`.
    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc, spatial: &SpatialIndex) {
        let layout_epoch = spatial.layout_epoch();
        if self.synced_board.as_ref() != Some(&doc.id) || self.synced_layout_epoch != layout_epoch {
            self.clear_all();
            self.synced_board = Some(doc.id.clone());
            self.synced_layout_epoch = layout_epoch;
            self.synced_rev = doc.revision;
            self.synced_len = doc.nodes.len();
            return;
        }
        if self.synced_rev == doc.revision && self.synced_len == doc.nodes.len() {
            return;
        }
        let prev_rev = self.synced_rev;
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
        if self.arena.is_empty() {
            return;
        }
        if let Some(deltas) = doc.deltas_since(prev_rev) {
            for delta in deltas {
                for id in &delta.upserted {
                    if let Some(rank) = spatial.rank_of(id) {
                        self.invalidate_rank(rank);
                    }
                }
            }
            return;
        }
        self.clear_all();
    }

    /// Ensure `packed_anchor` stays within sub-millipixel `f32` precision of `pack_camera.origin`.
    pub(crate) fn ensure_anchor(&mut self, pack_camera: Camera) {
        if !self.has_anchor {
            self.packed_anchor = pack_camera.origin;
            self.has_anchor = true;
            return;
        }
        let max_shift =
            (16_384.0 / Camera::clamped_zoom(pack_camera.zoom)).clamp(16_384.0, 262_144.0);
        let dx = (pack_camera.origin.x - self.packed_anchor.x).abs();
        let dy = (pack_camera.origin.y - self.packed_anchor.y).abs();
        if !dx.is_finite() || !dy.is_finite() || dx > max_shift || dy > max_shift {
            self.clear_all();
            self.packed_anchor = pack_camera.origin;
            self.has_anchor = true;
        }
    }

    /// Fast O(1) probe indicating whether `rank` already has pre-packed floats at `lod`.
    #[must_use]
    pub(crate) fn has_cached(&self, rank: u32, lod: InkLodTier) -> bool {
        self.tiers
            .get(lod as usize)
            .and_then(|tier| tier.get(rank as usize))
            .is_some_and(|span| span.is_hit())
    }

    /// Emit a cached static stroke directly from the arena (`memcpy` when anchor matches).
    /// Returns `Some((raw_alpha, base_width))` on hit.
    pub(crate) fn emit_cached_hit(
        &self,
        rank: u32,
        lod: InkLodTier,
        camera: Camera,
        out: &mut Vec<f32>,
    ) -> Option<(f32, f32)> {
        let span = self
            .tiers
            .get(lod as usize)
            .and_then(|tier| tier.get(rank as usize))
            .copied()
            .filter(|s| s.is_hit())?;
        Some(emit_packed_span(
            &self.arena,
            self.packed_anchor,
            span,
            (camera, false),
            out,
        ))
    }

    /// Populate (on miss) and emit pre-packed GPU segments for `rank`, returning effective opacity.
    pub(crate) fn populate_and_emit(
        &mut self,
        rank: u32,
        stroke: &InkStroke,
        opts: (InkLodTier, Camera, bool),
        out: &mut Vec<f32>,
    ) -> f32 {
        let (lod, camera, is_dimmed) = opts;
        self.ensure_anchor(camera);
        let tier_idx = lod as usize;
        let rank_idx = rank as usize;
        let span = match self
            .tiers
            .get(tier_idx)
            .and_then(|tier| tier.get(rank_idx))
            .copied()
            .filter(|s| s.is_hit())
        {
            Some(hit) => hit,
            None => self.pack_into_arena(rank_idx, stroke, lod, camera),
        };
        emit_packed_span(
            &self.arena,
            self.packed_anchor,
            span,
            (camera, is_dimmed),
            out,
        )
        .0
    }

    fn pack_into_arena(
        &mut self,
        rank_idx: usize,
        stroke: &InkStroke,
        lod: InkLodTier,
        camera: Camera,
    ) -> PackedSpan {
        if self.arena.len() > MAX_CACHED_INK_FLOATS {
            self.clear_all();
            self.packed_anchor = camera.origin;
            self.has_anchor = true;
        }
        let mut color = self.resolve_color(stroke.color);
        let raw_alpha = color.a;
        if raw_alpha < 0.999 {
            color.a = 1.0;
        }
        let start = self.arena.len();
        tessellate_packed_segments(stroke, lod, color, self.packed_anchor, &mut self.arena);
        let len = self.arena.len().saturating_sub(start);
        let span = match (u32::try_from(start), u32::try_from(len)) {
            (Ok(start_u32), Ok(len_u32)) if len_u32 != MISS_LEN => PackedSpan {
                start: start_u32,
                len: len_u32,
                raw_alpha,
                base_width: stroke.base_width,
            },
            _ => PackedSpan::MISS,
        };
        if let Some(tier) = self.tiers.get_mut(lod as usize) {
            if tier.len() <= rank_idx {
                tier.resize(rank_idx.saturating_add(1), PackedSpan::MISS);
            }
            if let Some(slot) = tier.get_mut(rank_idx) {
                *slot = span;
            }
        }
        span
    }

    fn invalidate_rank(&mut self, rank: u32) {
        let idx = rank as usize;
        for tier in &mut self.tiers {
            if let Some(slot) = tier.get_mut(idx) {
                *slot = PackedSpan::MISS;
            }
        }
    }

    fn clear_all(&mut self) {
        self.arena.clear();
        for tier in &mut self.tiers {
            tier.clear();
        }
        self.has_anchor = false;
    }
}

#[expect(clippy::cast_possible_truncation, reason = "bounded anchor shift f32")]
fn emit_packed_span(
    arena: &[f32],
    packed_anchor: Vec2,
    span: PackedSpan,
    opts: (Camera, bool),
    out: &mut Vec<f32>,
) -> (f32, f32) {
    let (camera, is_dimmed) = opts;
    let start = span.start as usize;
    let end = start.saturating_add(span.len as usize);
    let opacity = if is_dimmed {
        span.raw_alpha * DIMMED_ERASE_OPACITY
    } else {
        span.raw_alpha
    };
    let Some(src) = arena.get(start..end) else {
        return (opacity, span.base_width);
    };
    let force_unit_alpha = opacity < 0.999 && span.raw_alpha >= 0.999 && span.raw_alpha < 1.0;
    let same_anchor = packed_anchor.x.to_bits() == camera.origin.x.to_bits()
        && packed_anchor.y.to_bits() == camera.origin.y.to_bits();
    if same_anchor && !force_unit_alpha {
        out.extend_from_slice(src);
    } else {
        let dx = (packed_anchor.x - camera.origin.x) as f32;
        let dy = (packed_anchor.y - camera.origin.y) as f32;
        copy_shifted_ink_floats(src, (dx, dy), force_unit_alpha, out);
    }
    (opacity, span.base_width)
}

fn copy_shifted_ink_floats(
    src: &[f32],
    shift: (f32, f32),
    force_unit_alpha: bool,
    out: &mut Vec<f32>,
) {
    let (dx, dy) = shift;
    out.reserve(src.len());
    for chunk in src.chunks_exact(INK_FLOATS_PER_SEGMENT) {
        if let [x0, y0, x1, y1, r, g, b, a, r0, r1, cx, cy] = *chunk {
            out.extend_from_slice(&[
                x0 + dx,
                y0 + dy,
                x1 + dx,
                y1 + dy,
                r,
                g,
                b,
                if force_unit_alpha { 1.0 } else { a },
                r0,
                r1,
                cx,
                cy,
            ]);
        }
    }
}
