//! LaTeX `$...$` / `$$...$$` segmentation and math layout emission into `ShapedOutput`.

use crate::markdown::{LayoutPill, LayoutRule, LayoutRun, RunKind, SourceGlyphBox};
use crate::math::MathLayout;
use crate::metrics::{FontSpec, baseline_from_top_for_font};
use crate::parley_shaper::{ParleyShaper, ShapedOutput};
use crate::source_lines::TextFrag;
use canvas_math::Rect;
use canvas_schema::TextFont;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SegmentKind {
    Text,
    InlineMath,
    DisplayMath,
}

pub(crate) struct TextSegment<'a> {
    pub(crate) kind: SegmentKind,
    pub(crate) content: &'a str,
    pub(crate) rel_start: usize,
    pub(crate) rel_end: usize,
}

fn is_escaped_dollar(frags: &[TextFrag], source: &str, buf_idx: usize) -> bool {
    let idx = frags.partition_point(|f| f.buf_end <= buf_idx);
    let Some(f) = frags.get(idx) else {
        return false;
    };
    if buf_idx < f.buf_start || buf_idx >= f.buf_end {
        return false;
    }
    if !f.is_one_to_one() {
        return source.get(f.orig_start..f.orig_end) == Some("\\$");
    }
    let orig_idx = f.orig_start.saturating_add(buf_idx - f.buf_start);
    let backslashes = source.as_bytes().get(..orig_idx).map_or(0, |prefix| {
        prefix.iter().rev().take_while(|&&b| b == b'\\').count()
    });
    backslashes % 2 == 1
}

pub(crate) fn split_math_segments<'a>(
    input: &'a str,
    frags: &[TextFrag],
    source: &str,
) -> Vec<TextSegment<'a>> {
    let mut out = Vec::new();
    let bytes = input.as_bytes();
    let mut i = 0_usize;
    let mut text_start = 0_usize;

    while let Some(&b) = bytes.get(i) {
        if b == b'$' && !is_escaped_dollar(frags, source, i) {
            let is_display =
                bytes.get(i + 1) == Some(&b'$') && !is_escaped_dollar(frags, source, i + 1);
            let delim_len = if is_display { 2 } else { 1 };
            if let Some(close_rel) =
                find_closing_dollar(bytes, i + delim_len, is_display, frags, source)
            {
                if i > text_start
                    && let Some(slice) = input.get(text_start..i)
                {
                    out.push(TextSegment {
                        kind: SegmentKind::Text,
                        content: slice,
                        rel_start: text_start,
                        rel_end: i,
                    });
                }
                let content_start = i + delim_len;
                let content_end = content_start + close_rel;
                if let Some(math_slice) = input.get(content_start..content_end) {
                    out.push(TextSegment {
                        kind: if is_display {
                            SegmentKind::DisplayMath
                        } else {
                            SegmentKind::InlineMath
                        },
                        content: math_slice,
                        rel_start: i,
                        rel_end: content_end + delim_len,
                    });
                }
                i = content_end + delim_len;
                text_start = i;
                continue;
            }
            // Unclosed `$`: render half-typed LaTeX fragments as a fallback pill, while keeping
            // plain currency like `$5` as ordinary prose.
            if let Some(rest) = input.get(i..)
                && (rest.starts_with("$$") || rest.contains('\\') || rest.contains('{'))
            {
                if i > text_start
                    && let Some(slice) = input.get(text_start..i)
                {
                    out.push(TextSegment {
                        kind: SegmentKind::Text,
                        content: slice,
                        rel_start: text_start,
                        rel_end: i,
                    });
                }
                out.push(TextSegment {
                    kind: SegmentKind::InlineMath,
                    content: rest,
                    rel_start: i,
                    rel_end: input.len(),
                });
                return out;
            }
        }
        i += 1;
    }

    if text_start < input.len()
        && let Some(tail) = input.get(text_start..)
    {
        out.push(TextSegment {
            kind: SegmentKind::Text,
            content: tail,
            rel_start: text_start,
            rel_end: input.len(),
        });
    }
    out
}

fn find_closing_dollar(
    bytes: &[u8],
    start: usize,
    display: bool,
    frags: &[TextFrag],
    source: &str,
) -> Option<usize> {
    let mut idx = start;
    while let Some(&b) = bytes.get(idx) {
        if b == b'$' && !is_escaped_dollar(frags, source, idx) {
            if display {
                if bytes.get(idx + 1) == Some(&b'$') && !is_escaped_dollar(frags, source, idx + 1) {
                    return Some(idx - start);
                }
            } else {
                return Some(idx - start);
            }
        }
        idx += 1;
    }
    None
}

/// Emit a laid-out math expression (inline or display) into `out`, draining its owned vectors
/// with zero cloning and shaping any malformed-LaTeX fallback pill glyphs in place.
pub(crate) fn emit_math_layout(
    shaper: &mut ParleyShaper,
    laid: &mut MathLayout,
    origin_voice: (f64, f64, TextFont),
    bytes: (usize, usize),
    target: (&mut ShapedOutput<'_>, Option<&mut Vec<(usize, String)>>),
) {
    let (origin_x, top_y, voice) = origin_voice;
    let (byte_start, byte_end) = bytes;
    let (out, spoken_sink) = target;
    let rect = Rect::new(origin_x, top_y, laid.width, laid.height);
    if laid.is_fallback {
        emit_math_fallback_pill(shaper, laid, rect, (origin_x, top_y, voice), out);
    }
    let run_kind = if laid.is_fallback {
        RunKind::MathFallback
    } else {
        RunKind::Math
    };
    for run in core::mem::take(&mut laid.runs) {
        out.runs.push(LayoutRun {
            x: origin_x + run.x,
            y: top_y + run.y,
            width: run.width,
            height: run.height,
            font_size: run.font_size,
            bold: false,
            italic: run.italic,
            kind: run_kind,
            text: run.text,
            byte_start,
            byte_end,
        });
    }
    for rule in core::mem::take(&mut laid.rules) {
        out.rules.push(LayoutRule {
            x: origin_x + rule.x,
            y: top_y + rule.y,
            width: rule.width,
            thickness: rule.thickness,
        });
    }
    push_shifted(out.math_glyphs, &mut laid.glyphs, |g| {
        g.x += origin_x;
        g.y += top_y;
    });
    push_shifted(out.math_paths, &mut laid.paths, |p| {
        p.x += origin_x;
        p.y += top_y;
    });
    push_shifted(out.math_rects, &mut laid.rects, |r| {
        r.x += origin_x;
        r.y += top_y;
    });
    push_shifted(out.math_strokes, &mut laid.strokes, |s| {
        s.x0 += origin_x;
        s.y0 += top_y;
        s.x1 += origin_x;
        s.y1 += top_y;
    });
    out.glyph_boxes.push(SourceGlyphBox {
        byte_start,
        byte_end,
        rect,
        is_rtl: false,
    });
    let spoken = core::mem::take(&mut laid.spoken_label);
    match spoken_sink {
        Some(sink) => sink.push((byte_start, spoken)),
        None => out.spoken_parts.push(spoken),
    }
    out.math_mls.push(core::mem::take(&mut laid.math_ml));
}

fn emit_math_fallback_pill(
    shaper: &mut ParleyShaper,
    laid: &MathLayout,
    rect: Rect,
    origin_voice: (f64, f64, TextFont),
    out: &mut ShapedOutput<'_>,
) {
    let (origin_x, top_y, voice) = origin_voice;
    out.pills.push(LayoutPill {
        rect,
        is_error: true,
    });
    if let Some(first_run) = laid.runs.first() {
        let base = baseline_from_top_for_font(RunKind::MathFallback, voice, first_run.font_size);
        if let Some((_, glyphs)) = shaper.shape_inline_fragment_with_blobs(
            &first_run.text,
            FontSpec {
                kind: RunKind::MathFallback,
                font: TextFont::Mono,
                font_size: first_run.font_size,
                bold: false,
                italic: false,
            },
            (origin_x + first_run.x, top_y + first_run.y + base),
            out.glyph_blobs,
        ) {
            out.shaped_glyphs.extend(glyphs);
        }
    }
}

fn push_shifted<T>(dst: &mut Vec<T>, src: &mut Vec<T>, mut shift: impl FnMut(&mut T)) {
    dst.extend(core::mem::take(src).into_iter().map(|mut item| {
        shift(&mut item);
        item
    }));
}
