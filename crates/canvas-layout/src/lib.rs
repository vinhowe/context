//! Portable Markdown + LaTeX layout boundary (`pulldown-cmark` + `parley` + `RaTeX` in Slice 2).
//! Preserves an exact source byte-offset <-> glyph-box map for Focus-Swap caret landing.

use canvas_math::Rect;
use serde::{Deserialize, Serialize};

/// Exact mapping from UTF-8 byte range in Markdown/LaTeX source to rendered local box.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourceGlyphBox {
    pub byte_start: usize,
    pub byte_end: usize,
    pub rect: Rect,
}

/// Output of laying out one math expression (or monospace fallback pill if malformed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MathLayout {
    pub width: f64,
    pub height: f64,
    pub baseline: f64,
    pub spoken_label: String,
    pub is_fallback: bool,
}

/// Pluggable math layouter trait (`RaTeX` backend plugs in here).
pub trait MathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout;
}

/// Portable laid-out card metrics + source offset map.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardLayout {
    pub size_width: f64,
    pub size_height: f64,
    pub glyph_boxes: Vec<SourceGlyphBox>,
    pub spoken_text: String,
}

/// Minimal fallback math layouter used before `RaTeX` integration in Slice 2.
#[derive(Debug, Default, Clone, Copy)]
pub struct FallbackMathLayouter;

impl MathLayouter for FallbackMathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout {
        let char_count = f64::from(u32::try_from(latex.chars().count()).unwrap_or(u32::MAX));
        let height = if display_mode { 36.0 } else { 20.0 };
        MathLayout {
            width: (char_count * 9.0).max(24.0),
            height,
            baseline: height * 0.75,
            spoken_label: latex.to_owned(),
            is_fallback: true,
        }
    }
}

/// Deterministic placeholder card layout that preserves per-line byte offset boxes.
#[must_use]
pub fn layout_card_plain(markdown: &str, max_width: f64) -> CardLayout {
    let mut boxes = Vec::new();
    let mut offset = 0_usize;
    let mut y = 0.0_f64;
    let line_height = 22.0_f64;
    let mut max_line_w = 0.0_f64;

    for line in markdown.split('\n') {
        let byte_len = line.len();
        let char_count = f64::from(u32::try_from(line.chars().count()).unwrap_or(u32::MAX));
        let w = (char_count * 8.5).min(max_width.max(40.0));
        max_line_w = max_line_w.max(w);
        boxes.push(SourceGlyphBox {
            byte_start: offset,
            byte_end: offset.saturating_add(byte_len),
            rect: Rect::new(0.0, y, w, line_height),
        });
        offset = offset.saturating_add(byte_len).saturating_add(1);
        y += line_height;
    }

    CardLayout {
        size_width: max_line_w.max(40.0),
        size_height: y.max(line_height),
        glyph_boxes: boxes,
        spoken_text: markdown.to_owned(),
    }
}
