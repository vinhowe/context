//! Inline Markdown decoration & hyperlink helpers (strikethrough rules, link underlines,
//! clickable hit boxes, and inline site-favicon slots).

use crate::markdown::{LayoutPill, LayoutRule, LayoutRun, RunKind, SourceGlyphBox};
use crate::parley_shaper::{InlineBoxRecord, ParleyShaper, ShapedOutput};
use canvas_math::Rect;
use canvas_schema::TextFont;
use serde::{Deserialize, Serialize};

/// Inline text styling flags carried from Markdown parsing through `ParleyShaper`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct InlineTextDecor {
    pub bold: bool,
    pub italic: bool,
    pub strikethrough: bool,
    pub link_url: Option<String>,
}

/// Positioned clickable hyperlink (and optional preceding inline site favicon box) inside a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LayoutLink {
    pub rect: Rect,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_rect: Option<Rect>,
}

/// Validate that `url` is an `http://` or `https://` URL with a safe ASCII hostname.
#[must_use]
pub fn extract_http_host(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host_raw = host_port.split(':').next().unwrap_or("");
    let host = host_raw.to_ascii_lowercase();
    if host.is_empty()
        || host.len() > 253
        || !host.contains('.')
        || host.starts_with('.')
        || host.ends_with('.')
        || host.contains("..")
    {
        return None;
    }
    let valid = host
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'));
    valid.then_some(host)
}

/// Return `true` when `url` is a valid `http(s)` web link safe to open on click.
#[must_use]
pub fn is_safe_http_url(url: &str) -> bool {
    extract_http_host(url).is_some()
}

/// Emit strikethrough / link-underline rules and clickable `LayoutLink` hit rect for one shaped run.
pub(crate) fn push_run_decorations(
    out: (&mut Vec<LayoutRule>, &mut Vec<LayoutLink>),
    rect: Rect,
    metrics: (f64, f64),
    decor: &InlineTextDecor,
) {
    let (rules, links) = out;
    let (baseline_y, font_size) = metrics;
    if rect.width <= 0.2 {
        return;
    }
    if decor.strikethrough {
        rules.push(LayoutRule {
            x: rect.x,
            y: baseline_y - font_size * 0.30,
            width: rect.width,
            thickness: (font_size * 0.065).max(1.0),
        });
    }
    if let Some(url) = decor.link_url.as_deref()
        && is_safe_http_url(url)
    {
        rules.push(LayoutRule {
            x: rect.x,
            y: baseline_y + font_size * 0.14,
            width: rect.width,
            thickness: (font_size * 0.055).max(1.0),
        });
        links.push(LayoutLink {
            rect,
            url: url.to_owned(),
            host: extract_http_host(url),
            icon_rect: None,
        });
    }
}

/// Emit one inline favicon box slot and clickable hit box immediately preceding an `http(s)` link.
pub(crate) fn emit_inline_favicon_box(
    links: &mut Vec<LayoutLink>,
    glyph_boxes: &mut Vec<SourceGlyphBox>,
    pose: (f64, f64, f64),
    bytes: (usize, usize),
    meta: (&str, &str),
) {
    let (bx, by, icon_size) = pose;
    let (byte_start, byte_end) = bytes;
    let (host, url) = meta;
    let icon_rect = Rect::new(bx, by, icon_size, icon_size);
    links.push(LayoutLink {
        rect: icon_rect,
        url: url.to_owned(),
        host: Some(host.to_owned()),
        icon_rect: Some(icon_rect),
    });
    glyph_boxes.push(SourceGlyphBox {
        byte_start,
        byte_end,
        rect: icon_rect,
        is_rtl: false,
    });
}

/// Emit one positioned inline box (inline code pill, inline math layout, or inline link favicon).
pub(crate) fn emit_inline_box_item(
    shaper: &mut ParleyShaper,
    rec: &mut InlineBoxRecord<'_>,
    pos: (f64, f64),
    font: TextFont,
    target: (&mut ShapedOutput<'_>, &mut Vec<(usize, String)>),
) {
    let (bx, by) = pos;
    let (out, spoken) = target;
    match rec {
        InlineBoxRecord::Code { .. } => emit_inline_code_box(rec, bx, by, (out, spoken)),
        InlineBoxRecord::Math {
            laid,
            byte_start,
            byte_end,
            ..
        } => crate::math_segments::emit_math_layout(
            shaper,
            laid,
            (bx + 1.5, by, font),
            (*byte_start, *byte_end),
            (out, Some(spoken)),
        ),
        InlineBoxRecord::Favicon {
            size,
            host,
            url,
            byte_start,
            byte_end,
            ..
        } => emit_inline_favicon_box(
            out.links,
            out.glyph_boxes,
            (bx, by, *size),
            (*byte_start, *byte_end),
            (host, url),
        ),
    }
}

fn emit_inline_code_box(
    rec: &mut InlineBoxRecord<'_>,
    box_x: f64,
    box_y: f64,
    target: (&mut ShapedOutput<'_>, &mut Vec<(usize, String)>),
) {
    let (out, spoken) = target;
    let InlineBoxRecord::Code {
        width,
        text_w,
        height,
        baseline_from_top,
        font_size,
        code,
        byte_start,
        byte_end,
        glyphs,
        blobs,
        ..
    } = rec
    else {
        return;
    };
    for g in glyphs.iter() {
        if let Some(blob) = blobs.get(g.blob_id) {
            out.glyph_blobs.insert(blob);
        }
    }
    let rect = Rect::new(box_x, box_y, *width, *height);
    out.pills.push(LayoutPill {
        rect,
        is_error: false,
    });
    let text_x = box_x + 5.0;
    let text_y = box_y + 2.0;
    let baseline_y = box_y + *baseline_from_top;
    out.runs.push(LayoutRun {
        x: text_x,
        y: text_y,
        width: *text_w,
        height: *font_size,
        font_size: *font_size,
        bold: false,
        italic: false,
        kind: RunKind::Code,
        text: (*code).to_owned(),
        byte_start: *byte_start,
        byte_end: *byte_end,
    });
    for mut shifted in core::mem::take(glyphs) {
        shifted.x += text_x;
        shifted.y += baseline_y;
        out.shaped_glyphs.push(shifted);
    }
    out.glyph_boxes.push(SourceGlyphBox {
        byte_start: *byte_start,
        byte_end: *byte_end,
        rect,
        is_rtl: false,
    });
    spoken.push((*byte_start, (*code).to_owned()));
}
