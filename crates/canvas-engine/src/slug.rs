//! Slug GPU quadratic Bézier outline extractor & H/V acceleration band packer.
//!
//! Extracts outlines in canonical **Y-up, `1.0`-em normalized space** from `skrifa::FontRef`
//! (`Size::unscaled()`) and `RaTeX` `DisplayItem::Path` commands (`y` negated), subdivides
//! cubics to quadratics within `<= 0.25` font-unit (`2.5e-4` em) tolerance, normalizes outer
//! contour winding to CCW, packs `1..=16` H/V acceleration bands, and appends incrementally
//! into `FrameScratch::slug_curves` / `FrameScratch::slug_bands` without bumping `slug_epoch`.

use crate::frame::{FrameScratch, SLUG_FLOATS_PER_CURVE, SlugBand, SlugCurve};
use ratex_types::path_command::PathCommand;
use skrifa::instance::{LocationRef, NormalizedCoord, Size};
use skrifa::outline::{DrawSettings, OutlinePen};
use skrifa::{FontRef, GlyphId, MetadataProvider};
use std::collections::BTreeMap;

const MAX_CUBIC_SUBDIV_DEPTH: usize = 10;
const MAX_BANDS: usize = 16;
const MAX_U23_BAND_OFFSET: usize = 0x007f_ffff;
const FLAT_AXIS_EPS: f32 = 1e-7;
const DEGENERATE_LEN_SQ: f32 = 1e-12;
const DEGENERATE_AREA2: f32 = 1e-10;
const RATEX_CUBIC_TOL_EM: f32 = 2.5e-4;
const BAND_OVERLAP_EPS: f32 = 1e-5;

/// Cache key identifying a unique quadratic outline in [`SlugGlyphCache`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SlugGlyphKey {
    FontGlyph {
        font_blob_id: u64,
        font_index: u32,
        coords_hash: u64,
        glyph_id: u32,
    },
    MathPath {
        path_hash: u64,
    },
}

/// Cached GPU metadata for one extracted glyph or `RaTeX` path in `FrameScratch` Slug buffers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CachedSlugGlyph {
    pub em_min_x: f32,
    pub em_min_y: f32,
    pub em_max_x: f32,
    pub em_max_y: f32,
    pub band_offset: u32,
    pub h_bands: u8,
    pub v_bands: u8,
    pub flags: u8,
    pub curve_count: u32,
}

impl CachedSlugGlyph {
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            em_min_x: 0.0,
            em_min_y: 0.0,
            em_max_x: 0.0,
            em_max_y: 0.0,
            band_offset: 0,
            h_bands: 0,
            v_bands: 0,
            flags: 0,
            curve_count: 0,
        }
    }

    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.curve_count == 0
    }
}

/// Deterministic 64-bit FNV-1a hash of normalized variable-font axis coordinates (`F2Dot14` bits).
#[must_use]
pub fn coords_hash(coords: &[i16]) -> u64 {
    if coords.is_empty() {
        return 0;
    }
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for &c in coords {
        let v = u64::from(c.cast_unsigned());
        hash ^= v;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Append-only CPU index mirroring `FrameScratch::slug_curves` & `FrameScratch::slug_bands`.
#[derive(Debug, Default)]
pub struct SlugGlyphCache {
    entries: BTreeMap<SlugGlyphKey, CachedSlugGlyph>,
}

impl SlugGlyphCache {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    #[must_use]
    pub fn get(&self, key: &SlugGlyphKey) -> Option<CachedSlugGlyph> {
        self.entries.get(key).copied()
    }

    /// Look up or extract + pack a font glyph from `font_bytes` into `scratch` without bumping `slug_epoch`.
    #[expect(clippy::too_many_arguments, reason = "flat glyph cache key")]
    pub fn get_or_insert_font_glyph(
        &mut self,
        scratch: &mut FrameScratch,
        font_bytes: &[u8],
        font_blob_id: u64,
        font_index: u32,
        normalized_coords: &[i16],
        glyph_id: u32,
    ) -> Option<CachedSlugGlyph> {
        let key = SlugGlyphKey::FontGlyph {
            font_blob_id,
            font_index,
            coords_hash: coords_hash(normalized_coords),
            glyph_id,
        };
        if let Some(hit) = self.entries.get(&key).copied() {
            return Some(hit);
        }
        let curves =
            extract_font_glyph_curves(font_bytes, font_index, normalized_coords, glyph_id)?;
        let cached = pack_curves_into_scratch(scratch, &curves)?;
        self.entries.insert(key, cached);
        Some(cached)
    }

    /// Look up or extract + pack a filled `RaTeX` `PathCommand` contour into `scratch`.
    pub fn get_or_insert_path(
        &mut self,
        scratch: &mut FrameScratch,
        path_hash: u64,
        commands: &[PathCommand],
    ) -> Option<CachedSlugGlyph> {
        let key = SlugGlyphKey::MathPath { path_hash };
        if let Some(hit) = self.entries.get(&key).copied() {
            return Some(hit);
        }
        let curves = extract_ratex_path_curves(commands);
        let cached = pack_curves_into_scratch(scratch, &curves)?;
        self.entries.insert(key, cached);
        Some(cached)
    }
}

/// Extract canonical Y-up `1.0`-em quadratic curves for `glyph_id` using `skrifa`.
#[must_use]
pub fn extract_font_glyph_curves(
    font_bytes: &[u8],
    font_index: u32,
    normalized_coords: &[i16],
    glyph_id: u32,
) -> Option<Vec<SlugCurve>> {
    let font = FontRef::from_index(font_bytes, font_index).ok()?;
    let upem = font
        .metrics(Size::unscaled(), LocationRef::default())
        .units_per_em;
    if upem == 0 {
        return None;
    }
    let inv_upem = 1.0 / f32::from(upem);
    let tol = 0.25 * inv_upem;
    let glyph = font.outline_glyphs().get(GlyphId::new(glyph_id))?;
    let sk_coords: Vec<NormalizedCoord> = normalized_coords
        .iter()
        .copied()
        .map(NormalizedCoord::from_bits)
        .collect();
    let settings = DrawSettings::unhinted(Size::unscaled(), LocationRef::new(&sk_coords));
    let mut pen = SlugOutlinePen::new(inv_upem, tol);
    if glyph.draw(settings, &mut pen).is_err() {
        return None;
    }
    Some(pen.finish())
}

/// Extract canonical Y-up `1.0`-em quadratic curves from Y-down `RaTeX` `PathCommand`s.
#[must_use]
#[expect(clippy::cast_possible_truncation, reason = "Slug curve coords are f32")]
pub fn extract_ratex_path_curves(commands: &[PathCommand]) -> Vec<SlugCurve> {
    let mut builder = ContourBuilder::new(RATEX_CUBIC_TOL_EM);
    for cmd in commands {
        match *cmd {
            PathCommand::MoveTo { x, y } => builder.move_to(x as f32, -(y as f32)),
            PathCommand::LineTo { x, y } => builder.line_to(x as f32, -(y as f32)),
            PathCommand::QuadTo { x1, y1, x, y } => {
                builder.quad_to(x1 as f32, -(y1 as f32), x as f32, -(y as f32));
            }
            PathCommand::CubicTo {
                x1,
                y1,
                x2,
                y2,
                x,
                y,
            } => {
                builder.curve_to(
                    [x1 as f32, -(y1 as f32)],
                    [x2 as f32, -(y2 as f32)],
                    [x as f32, -(y as f32)],
                );
            }
            PathCommand::Close => builder.close(),
        }
    }
    builder.finish()
}

struct SlugOutlinePen {
    inv_upem: f32,
    builder: ContourBuilder,
}

impl SlugOutlinePen {
    fn new(inv_upem: f32, cubic_tol: f32) -> Self {
        Self {
            inv_upem,
            builder: ContourBuilder::new(cubic_tol),
        }
    }

    fn finish(self) -> Vec<SlugCurve> {
        self.builder.finish()
    }
}

impl OutlinePen for SlugOutlinePen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.builder.move_to(x * self.inv_upem, y * self.inv_upem);
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.builder.line_to(x * self.inv_upem, y * self.inv_upem);
    }

    fn quad_to(&mut self, ctrl_x: f32, ctrl_y: f32, x: f32, y: f32) {
        self.builder.quad_to(
            ctrl_x * self.inv_upem,
            ctrl_y * self.inv_upem,
            x * self.inv_upem,
            y * self.inv_upem,
        );
    }

    fn curve_to(&mut self, c0_x: f32, c0_y: f32, c1_x: f32, c1_y: f32, x: f32, y: f32) {
        self.builder.curve_to(
            [c0_x * self.inv_upem, c0_y * self.inv_upem],
            [c1_x * self.inv_upem, c1_y * self.inv_upem],
            [x * self.inv_upem, y * self.inv_upem],
        );
    }

    fn close(&mut self) {
        self.builder.close();
    }
}

struct ContourBuilder {
    cubic_tol: f32,
    contours: Vec<(Vec<SlugCurve>, f32)>,
    current_contour: Vec<SlugCurve>,
    start: Option<[f32; 2]>,
    current: [f32; 2],
}

impl ContourBuilder {
    const fn new(cubic_tol: f32) -> Self {
        Self {
            cubic_tol,
            contours: Vec::new(),
            current_contour: Vec::new(),
            start: None,
            current: [0.0, 0.0],
        }
    }

    fn move_to(&mut self, x: f32, y: f32) {
        if !(x.is_finite() && y.is_finite()) {
            return;
        }
        self.close();
        self.start = Some([x, y]);
        self.current = [x, y];
    }

    fn line_to(&mut self, x: f32, y: f32) {
        if !(x.is_finite() && y.is_finite()) {
            return;
        }
        let p0 = self.current;
        let p2 = [x, y];
        if dist_sq(p0, p2) <= DEGENERATE_LEN_SQ {
            return;
        }
        let p1 = [(p0[0] + p2[0]) * 0.5, (p0[1] + p2[1]) * 0.5];
        self.current_contour.push(SlugCurve::new(p0, p1, p2));
        self.current = p2;
    }

    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        if !(cx.is_finite() && cy.is_finite() && x.is_finite() && y.is_finite()) {
            return;
        }
        let p0 = self.current;
        let p1 = [cx, cy];
        let p2 = [x, y];
        if dist_sq(p0, p2) <= DEGENERATE_LEN_SQ && dist_sq(p0, p1) <= DEGENERATE_LEN_SQ {
            return;
        }
        self.current_contour.push(SlugCurve::new(p0, p1, p2));
        self.current = p2;
    }

    fn curve_to(&mut self, p1: [f32; 2], p2: [f32; 2], p3: [f32; 2]) {
        if !(p1[0].is_finite()
            && p1[1].is_finite()
            && p2[0].is_finite()
            && p2[1].is_finite()
            && p3[0].is_finite()
            && p3[1].is_finite())
        {
            return;
        }
        let p0 = self.current;
        subdivide_cubic(
            [p0, p1, p2, p3],
            self.cubic_tol,
            0,
            &mut self.current_contour,
            &mut self.current,
        );
    }

    fn close(&mut self) {
        let Some(start) = self.start.take() else {
            self.current_contour.clear();
            return;
        };
        if !self.current_contour.is_empty() {
            if dist_sq(self.current, start) > DEGENERATE_LEN_SQ {
                let p0 = self.current;
                let p1 = [(p0[0] + start[0]) * 0.5, (p0[1] + start[1]) * 0.5];
                self.current_contour.push(SlugCurve::new(p0, p1, start));
            } else if let Some(last) = self.current_contour.last_mut() {
                last.p2_x = start[0];
                last.p2_y = start[1];
            }
            let contour = core::mem::take(&mut self.current_contour);
            let area2 = contour_signed_area2(&contour);
            if contour.len() >= 2 && area2.abs() >= DEGENERATE_AREA2 {
                self.contours.push((contour, area2));
            }
        }
        self.current_contour.clear();
        self.current = start;
    }

    fn finish(mut self) -> Vec<SlugCurve> {
        self.close();
        if self.contours.is_empty() {
            return Vec::new();
        }
        let total_area2: f32 = self.contours.iter().map(|(_, a)| *a).sum();
        let flip_winding = total_area2 < 0.0;
        let total_curves: usize = self.contours.iter().map(|(c, _)| c.len()).sum();
        let mut out = Vec::with_capacity(total_curves);
        for (mut contour, _) in self.contours {
            if flip_winding {
                contour.reverse();
                for c in &mut contour {
                    core::mem::swap(&mut c.p0_x, &mut c.p2_x);
                    core::mem::swap(&mut c.p0_y, &mut c.p2_y);
                }
            }
            out.extend(contour);
        }
        out
    }
}

fn subdivide_cubic(
    pts: [[f32; 2]; 4],
    tol: f32,
    depth: usize,
    out: &mut Vec<SlugCurve>,
    current: &mut [f32; 2],
) {
    let [p0, p1, p2, p3] = pts;
    // Exact third-difference error bound for quadratic approximation Q1 = (3(P1+P2) - (P0+P3))/4:
    // max_{t in [0,1]} ||B(t) - Q(t)|| = ||Delta^3 P|| / (12 * sqrt(3)).
    let delta_x = p3[0] - 3.0 * p2[0] + 3.0 * p1[0] - p0[0];
    let delta_y = p3[1] - 3.0 * p2[1] + 3.0 * p1[1] - p0[1];
    let err = delta_x.hypot(delta_y) / (12.0 * 3.0_f32.sqrt());

    if err <= tol || depth >= MAX_CUBIC_SUBDIV_DEPTH {
        let q1 = [
            (3.0 * (p1[0] + p2[0]) - (p0[0] + p3[0])) * 0.25,
            (3.0 * (p1[1] + p2[1]) - (p0[1] + p3[1])) * 0.25,
        ];
        let start = *current;
        if dist_sq(start, p3) > DEGENERATE_LEN_SQ || dist_sq(start, q1) > DEGENERATE_LEN_SQ {
            out.push(SlugCurve::new(start, q1, p3));
            *current = p3;
        }
        return;
    }

    let left_01 = mid2(p0, p1);
    let inner_12 = mid2(p1, p2);
    let right_23 = mid2(p2, p3);
    let left_half = mid2(left_01, inner_12);
    let right_half = mid2(inner_12, right_23);
    let split = mid2(left_half, right_half);

    subdivide_cubic(
        [p0, left_01, left_half, split],
        tol,
        depth + 1,
        out,
        current,
    );
    subdivide_cubic(
        [split, right_half, right_23, p3],
        tol,
        depth + 1,
        out,
        current,
    );
}

#[inline]
fn mid2(a: [f32; 2], b: [f32; 2]) -> [f32; 2] {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}

#[inline]
fn dist_sq(a: [f32; 2], b: [f32; 2]) -> f32 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    dx * dx + dy * dy
}

#[inline]
fn cross2(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    ax * by - ay * bx
}

fn contour_signed_area2(contour: &[SlugCurve]) -> f32 {
    let mut sum = 0.0_f32;
    for c in contour {
        let c01 = cross2(c.p0_x, c.p0_y, c.p1_x, c.p1_y);
        let c12 = cross2(c.p1_x, c.p1_y, c.p2_x, c.p2_y);
        let c02 = cross2(c.p0_x, c.p0_y, c.p2_x, c.p2_y);
        sum += (2.0 / 3.0) * (c01 + c12) + (1.0 / 3.0) * c02;
    }
    sum
}

#[derive(Clone, Copy)]
struct CurveBound {
    global_idx: u32,
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
}

#[expect(clippy::cast_possible_truncation, reason = "Slug offsets fit u32")]
fn pack_curves_into_scratch(
    scratch: &mut FrameScratch,
    curves: &[SlugCurve],
) -> Option<CachedSlugGlyph> {
    if curves.is_empty() {
        return Some(CachedSlugGlyph::empty());
    }
    let (slug_curves, slug_bands) = scratch.slug_buffers_mut();
    let base_curve_idx = slug_curves.len() / SLUG_FLOATS_PER_CURVE;
    let band_offset = slug_bands.len();
    if band_offset > MAX_U23_BAND_OFFSET {
        return None;
    }

    let (bounds, em_min, em_max) = collect_curve_bounds(curves, base_curve_idx)?;
    for c in curves {
        c.push_to(slug_curves);
    }

    let band_count = curves.len().div_ceil(2).clamp(1, MAX_BANDS);
    let list_base = band_offset.saturating_add((band_count + band_count) * 2);
    let (mut h_lists, mut v_lists) = build_band_buckets(&bounds, em_min, em_max, band_count);

    let mut flat_indices = Vec::new();
    emit_band_headers(&mut h_lists, true, list_base, &mut flat_indices, slug_bands)?;
    emit_band_headers(
        &mut v_lists,
        false,
        list_base,
        &mut flat_indices,
        slug_bands,
    )?;
    slug_bands.extend_from_slice(&flat_indices);

    Some(CachedSlugGlyph {
        em_min_x: em_min[0],
        em_min_y: em_min[1],
        em_max_x: em_max[0],
        em_max_y: em_max[1],
        band_offset: u32::try_from(band_offset).ok()?,
        h_bands: band_count as u8,
        v_bands: band_count as u8,
        flags: 0,
        curve_count: u32::try_from(curves.len()).ok()?,
    })
}

fn collect_curve_bounds(
    curves: &[SlugCurve],
    base_curve_idx: usize,
) -> Option<(Vec<CurveBound>, [f32; 2], [f32; 2])> {
    let mut em_min = [f32::INFINITY, f32::INFINITY];
    let mut em_max = [f32::NEG_INFINITY, f32::NEG_INFINITY];
    let mut bounds = Vec::with_capacity(curves.len());
    for (local_idx, c) in curves.iter().enumerate() {
        let min_x = c.p0_x.min(c.p1_x).min(c.p2_x);
        let min_y = c.p0_y.min(c.p1_y).min(c.p2_y);
        let max_x = c.p0_x.max(c.p1_x).max(c.p2_x);
        let max_y = c.p0_y.max(c.p1_y).max(c.p2_y);
        em_min[0] = em_min[0].min(min_x);
        em_min[1] = em_min[1].min(min_y);
        em_max[0] = em_max[0].max(max_x);
        em_max[1] = em_max[1].max(max_y);
        let global_idx = u32::try_from(base_curve_idx.saturating_add(local_idx)).ok()?;
        bounds.push(CurveBound {
            global_idx,
            min_x,
            min_y,
            max_x,
            max_y,
        });
    }
    Some((bounds, em_min, em_max))
}

fn build_band_buckets(
    bounds: &[CurveBound],
    em_min: [f32; 2],
    em_max: [f32; 2],
    band_count: usize,
) -> (Vec<Vec<CurveBound>>, Vec<Vec<CurveBound>>) {
    let em_w = (em_max[0] - em_min[0]).max(1e-6);
    let em_h = (em_max[1] - em_min[1]).max(1e-6);
    let mut h_lists: Vec<Vec<CurveBound>> = vec![Vec::new(); band_count];
    let mut v_lists: Vec<Vec<CurveBound>> = vec![Vec::new(); band_count];

    for cb in bounds {
        if (cb.max_y - cb.min_y) > FLAT_AXIS_EPS {
            let eps = em_h * BAND_OVERLAP_EPS;
            let b0 = band_index_for(cb.min_y - eps, em_min[1], em_h, band_count);
            let b1 = band_index_for(cb.max_y + eps, em_min[1], em_h, band_count);
            for bucket in h_lists.get_mut(b0..=b1).into_iter().flatten() {
                bucket.push(*cb);
            }
        }
        if (cb.max_x - cb.min_x) > FLAT_AXIS_EPS {
            let eps = em_w * BAND_OVERLAP_EPS;
            let b0 = band_index_for(cb.min_x - eps, em_min[0], em_w, band_count);
            let b1 = band_index_for(cb.max_x + eps, em_min[0], em_w, band_count);
            for bucket in v_lists.get_mut(b0..=b1).into_iter().flatten() {
                bucket.push(*cb);
            }
        }
    }
    (h_lists, v_lists)
}

fn emit_band_headers(
    lists: &mut [Vec<CurveBound>],
    horizontal: bool,
    list_base: usize,
    flat_indices: &mut Vec<u32>,
    slug_bands: &mut Vec<u32>,
) -> Option<()> {
    for bucket in lists {
        if horizontal {
            bucket.sort_by(|a, b| b.max_x.total_cmp(&a.max_x));
        } else {
            bucket.sort_by(|a, b| b.max_y.total_cmp(&a.max_y));
        }
        let list_offset = u32::try_from(list_base.saturating_add(flat_indices.len())).ok()?;
        let count = u32::try_from(bucket.len()).ok()?;
        SlugBand { list_offset, count }.push_to(slug_bands);
        flat_indices.extend(bucket.iter().map(|b| b.global_idx));
    }
    Some(())
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    reason = "finite norm clamped 0..1 for band index"
)]
fn band_index_for(val: f32, min_val: f32, extent: f32, band_count: usize) -> usize {
    let raw = (val - min_val) / extent;
    if !raw.is_finite() {
        return 0;
    }
    let norm = raw.clamp(0.0, 0.999_999);
    ((norm * band_count as f32).floor() as usize).min(band_count.saturating_sub(1))
}
