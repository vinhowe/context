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

fn is_avif_brand(header: &[u8], offset: usize) -> bool {
    matches!(
        header.get(offset..offset + 4),
        Some([b'a', b'v', b'i', b'f' | b's'])
    )
}

fn is_avif_header(header: &[u8]) -> bool {
    let Some(size_bytes) = header.get(0..4) else {
        return false;
    };
    if header.get(4..8) != Some(b"ftyp") {
        return false;
    }
    let Ok(arr) = <[u8; 4]>::try_from(size_bytes) else {
        return false;
    };
    let box_size = u32::from_be_bytes(arr) as usize;
    if box_size < 12 {
        return false;
    }
    if is_avif_brand(header, 8) {
        return true;
    }
    let end = box_size.min(header.len());
    let mut off = 16;
    while off + 4 <= end {
        if is_avif_brand(header, off) {
            return true;
        }
        off += 4;
    }
    false
}

/// Detect canonical supported canvas media MIME type from leading magic bytes (first 64 bytes suffice).
#[must_use]
pub fn detect_media_mime(header: &[u8]) -> Option<&'static str> {
    if header.get(0..8) == Some(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if header.get(0..3) == Some(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if header.get(0..4) == Some(b"RIFF") && header.get(8..12) == Some(b"WEBP") {
        return Some("image/webp");
    }
    if header.get(0..5) == Some(b"%PDF-") {
        return Some("application/pdf");
    }
    if is_avif_header(header) {
        return Some("image/avif");
    }
    None
}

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

/// Parse PDF page range and serialize as JSON array of 0-based indices, or `"null"`.
#[must_use]
pub fn parse_pdf_page_range_json(raw: &str, max_pages: u32) -> String {
    match parse_pdf_page_range(raw, max_pages) {
        Some(pages) => serde_json::to_string(&pages).unwrap_or_else(|_| "null".to_owned()),
        None => "null".to_owned(),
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

/// Clamp raster image natural dimensions and return JSON `{ "width": ..., "height": ... }`.
#[must_use]
pub fn clamp_media_world_size_json(natural_w: f64, natural_h: f64) -> String {
    serde_json::to_string(&clamp_media_world_size(natural_w, natural_h))
        .unwrap_or_else(|_| r#"{"width":320.0,"height":240.0}"#.to_owned())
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

/// Scale PDF point dimensions and return JSON `{ "width": ..., "height": ... }`.
#[must_use]
pub fn clamp_pdf_page_size_json(width_pt: f64, height_pt: f64) -> String {
    serde_json::to_string(&clamp_pdf_page_size(width_pt, height_pt))
        .unwrap_or_else(|_| r#"{"width":459.0,"height":594.0}"#.to_owned())
}
