//! Canonical media MIME detection, PDF page-range parsing, and world-size clamping
//! shared by both `canvas-wasm` (Web) and `canvas-ffi` (iPad).

use serde::Serialize;
use std::collections::BTreeSet;

const MIN_IMAGE_SIDE: f64 = 24.0;
const MAX_IMAGE_SIDE: f64 = 640.0;
const DEFAULT_IMAGE_W: f64 = 320.0;
const DEFAULT_IMAGE_H: f64 = 240.0;

const PDF_PT_TO_WORLD: f64 = 0.75;
const PDF_MIN_WORLD_W: f64 = 160.0;
const PDF_MAX_WORLD_W: f64 = 560.0;
const PDF_MIN_WORLD_H: f64 = 24.0;
const DEFAULT_PDF_PT_W: f64 = 612.0;
const DEFAULT_PDF_PT_H: f64 = 792.0;

#[derive(Debug, Clone, Copy, Serialize)]
pub struct WorldSize {
    pub width: f64,
    pub height: f64,
}

pub use canvas_schema::detect_media_mime;

fn parse_u32_digits(raw: &str) -> Option<u32> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u32>().ok()
}

/// Parse 1-based page range string (`"all"`, `"1-3"`, `"2, 4-6"`) into sorted unique 0-based indices.
#[must_use]
pub fn parse_pdf_page_range(raw: &str, max_pages: u32) -> Option<Vec<u32>> {
    if max_pages < 1 {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("all") {
        return Some((0..max_pages).collect());
    }
    let mut pages = BTreeSet::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return None;
        }
        let (start, end) = if let Some((lo, hi)) = token.split_once('-') {
            (parse_u32_digits(lo.trim())?, parse_u32_digits(hi.trim())?)
        } else {
            let single = parse_u32_digits(token)?;
            (single, single)
        };
        if start < 1 || end < start || end > max_pages {
            return None;
        }
        for page_one_based in start..=end {
            pages.insert(page_one_based - 1);
        }
    }
    if pages.is_empty() {
        None
    } else {
        Some(pages.into_iter().collect())
    }
}

/// Clamp raster image natural dimensions to `[24..640]` world units while preserving aspect ratio.
#[must_use]
pub fn clamp_media_world_size(natural_w: f64, natural_h: f64) -> WorldSize {
    if !natural_w.is_finite() || !natural_h.is_finite() || natural_w <= 0.0 || natural_h <= 0.0 {
        return WorldSize {
            width: DEFAULT_IMAGE_W,
            height: DEFAULT_IMAGE_H,
        };
    }
    let mut width = natural_w;
    let mut height = natural_h;
    let max_side = width.max(height);
    if max_side > MAX_IMAGE_SIDE {
        let scale = MAX_IMAGE_SIDE / max_side;
        width *= scale;
        height *= scale;
    }
    let min_side = width.min(height);
    if min_side < MIN_IMAGE_SIDE {
        let scale = MIN_IMAGE_SIDE / min_side;
        width = (width * scale).min(MAX_IMAGE_SIDE);
        height = (height * scale).min(MAX_IMAGE_SIDE);
    }
    WorldSize { width, height }
}

/// Scale PDF point dimensions to bounded canvas world size (`[160..560]` width, `>= 24` height).
#[must_use]
pub fn clamp_pdf_page_size(width_pt: f64, height_pt: f64) -> WorldSize {
    let valid = width_pt.is_finite() && width_pt > 0.0 && height_pt.is_finite() && height_pt > 0.0;
    let safe_w = if valid { width_pt } else { DEFAULT_PDF_PT_W };
    let safe_h = if valid { height_pt } else { DEFAULT_PDF_PT_H };
    let width = (safe_w * PDF_PT_TO_WORLD).clamp(PDF_MIN_WORLD_W, PDF_MAX_WORLD_W);
    let height = (width * (safe_h / safe_w)).max(PDF_MIN_WORLD_H);
    WorldSize { width, height }
}
