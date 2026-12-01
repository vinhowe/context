//! `RaTeX` LaTeX math engine adapter (`ratex-parser` + `ratex-layout` + `ratex-font`).
//!
//! Wraps `RaTeX` execution in `std::panic::catch_unwind`, preserves `BuiltInMathLayouter`'s
//! `spoken_label` / `math_ml` and malformed-LaTeX fallback pill, and converts
//! `DisplayItem::{GlyphPath, Line, Rect, Path}` into portable metrics + vector items for Slug/GPU.

use crate::markdown::RunKind;
use crate::math::{
    BuiltInMathLayouter, MathGlyphItem, MathLayout, MathLayouter, MathPathItem, MathRectItem,
    MathRule, MathRun, MathStrokeSegment, fallback_layout,
};
use crate::metrics::{baseline_from_top, measure_text};
use ratex_font::{
    FontId, font_and_metric_for_mathematical_alphanumeric, get_char_metrics, katex_ttf_glyph_char,
};
use ratex_layout::{LayoutOptions, layout, to_display_list, validate_layout};
use ratex_parser::parse;
use ratex_types::color::Color;
use ratex_types::display_item::{DisplayItem, DisplayList};
use ratex_types::math_style::MathStyle;
use ratex_types::path_command::PathCommand;
use std::panic::{AssertUnwindSafe, catch_unwind};

const INLINE_BASE_PX: f64 = 15.0;
const DISPLAY_BASE_PX: f64 = 18.0;
const DASH_LEN_EM: f64 = 0.24;
const DASH_GAP_EM: f64 = 0.16;
const OPEN_PATH_STROKE_EM: f64 = 0.045;
const CURVE_FLATTEN_STEPS: u32 = 16;

/// Pure-Rust `RaTeX` math layouter implementing [`MathLayouter`].
#[derive(Debug, Default, Clone, Copy)]
pub struct RatexMathLayouter;

impl MathLayouter for RatexMathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout {
        self.layout_math_sized(latex, display_mode, 14.0)
    }

    fn layout_math_sized(
        &self,
        latex: &str,
        display_mode: bool,
        body_font_size: f64,
    ) -> MathLayout {
        let trimmed = latex.trim();
        let safe_body = if body_font_size.is_finite() {
            body_font_size
        } else {
            14.0
        };
        let scale_ratio = (safe_body / 14.0).clamp(0.5, 9.0);
        let fallback_base_px = if display_mode { 18.0 } else { 14.5 } * scale_ratio;
        let base_em = if display_mode {
            DISPLAY_BASE_PX
        } else {
            INLINE_BASE_PX
        } * scale_ratio;

        if trimmed.is_empty() {
            return fallback_layout(latex, fallback_base_px);
        }

        let dl_res = run_ratex_pipeline(trimmed, display_mode);
        let Ok(dl) = dl_res else {
            return fallback_layout(trimmed, fallback_base_px);
        };

        if !dl.width.is_finite()
            || !dl.height.is_finite()
            || !dl.depth.is_finite()
            || (dl.items.is_empty() && dl.width <= 0.0)
        {
            return fallback_layout(trimmed, fallback_base_px);
        }

        convert_display_list(trimmed, display_mode, base_em, dl)
    }
}

fn run_ratex_pipeline(latex: &str, display_mode: bool) -> Result<DisplayList, ()> {
    let style = if display_mode {
        MathStyle::Display
    } else {
        MathStyle::Text
    };
    let opts = LayoutOptions {
        style,
        ..LayoutOptions::default()
    };
    let input = latex.to_owned();
    let caught = catch_unwind(AssertUnwindSafe(move || {
        let ast = parse(&input).map_err(|_| ())?;
        if ast.is_empty() {
            return Err(());
        }
        let lbox = layout(&ast, &opts);
        validate_layout(&lbox).map_err(|_| ())?;
        Ok(to_display_list(&lbox))
    }));
    match caught {
        Ok(inner) => inner,
        Err(_) => Err(()),
    }
}

struct MathAccum {
    runs: Vec<MathRun>,
    rules: Vec<MathRule>,
    glyphs: Vec<MathGlyphItem>,
    paths: Vec<MathPathItem>,
    rects: Vec<MathRectItem>,
    strokes: Vec<MathStrokeSegment>,
}

fn convert_display_list(
    latex: &str,
    display_mode: bool,
    em_px: f64,
    dl: DisplayList,
) -> MathLayout {
    let (spoken_label, math_ml) = spoken_and_mathml(latex, display_mode);
    let mut acc = MathAccum {
        runs: Vec::new(),
        rules: Vec::new(),
        glyphs: Vec::new(),
        paths: Vec::new(),
        rects: Vec::new(),
        strokes: Vec::new(),
    };

    for item in dl.items {
        dispatch_display_item(item, em_px, &mut acc);
    }

    let width = (dl.width * em_px).max(em_px * 0.35);
    let baseline = dl.height * em_px;
    let height = ((dl.height + dl.depth) * em_px).max(baseline);

    MathLayout {
        width,
        height,
        baseline,
        runs: acc.runs,
        rules: acc.rules,
        spoken_label,
        math_ml,
        is_fallback: false,
        glyphs: acc.glyphs,
        paths: acc.paths,
        rects: acc.rects,
        strokes: acc.strokes,
    }
}

fn dispatch_display_item(item: DisplayItem, em_px: f64, acc: &mut MathAccum) {
    match item {
        DisplayItem::GlyphPath {
            x,
            y,
            scale,
            font,
            char_code,
            color,
        } => {
            push_glyph_item(
                GlyphItemInput {
                    x,
                    y,
                    scale,
                    font,
                    char_code,
                    color,
                    em_px,
                },
                &mut acc.runs,
                &mut acc.glyphs,
            );
        }
        DisplayItem::Line {
            x,
            y,
            width,
            thickness,
            color,
            dashed,
        } => {
            push_line_item(
                &LineItemInput {
                    x,
                    y,
                    width,
                    thickness,
                    color,
                    dashed,
                    em_px,
                },
                &mut acc.rules,
                &mut acc.rects,
            );
        }
        DisplayItem::Rect {
            x,
            y,
            width,
            height,
            color,
        } => {
            if width > 0.0 && height > 0.0 {
                acc.rects.push(MathRectItem {
                    x: x * em_px,
                    y: y * em_px,
                    width: width * em_px,
                    height: height * em_px,
                    color_rgba: explicit_color_rgba(color),
                });
            }
        }
        DisplayItem::Path {
            x,
            y,
            commands,
            fill,
            color,
        } => {
            if fill {
                push_filled_path((x, y, em_px), commands, color, &mut acc.paths);
            } else {
                push_stroked_path((x, y, em_px), &commands, color, &mut acc.strokes);
            }
        }
    }
}

struct GlyphItemInput {
    x: f64,
    y: f64,
    scale: f64,
    font: String,
    char_code: u32,
    color: Color,
    em_px: f64,
}

#[expect(clippy::cast_possible_truncation, reason = "layout f64 to glyph f32")]
fn push_glyph_item(
    input: GlyphItemInput,
    runs: &mut Vec<MathRun>,
    glyphs: &mut Vec<MathGlyphItem>,
) {
    let GlyphItemInput {
        x,
        y,
        scale,
        font,
        char_code,
        color,
        em_px,
    } = input;
    let (font, mapped_char) = resolve_katex_font_and_char(font, char_code);
    let font_id = FontId::parse(&font);
    let glyph_px = (scale * em_px).max(1.0);
    let is_italic = font.contains("Italic");
    let is_mono = font.contains("Typewriter");

    let (adv_em, _, _) = font_id
        .and_then(|fid| get_char_metrics(fid, u32::from(mapped_char)))
        .map_or_else(
            || {
                let s = mapped_char.to_string();
                let w = measure_text(&s, RunKind::Math, glyph_px, false, is_italic) / glyph_px;
                (w.max(0.25), 0.72, 0.22)
            },
            |m| (m.width.max(0.20), m.height.max(0.45), m.depth.max(0.15)),
        );

    let px_x = x * em_px;
    let px_baseline_y = y * em_px;
    let color_rgba = explicit_color_rgba(color);

    glyphs.push(MathGlyphItem {
        x: px_x,
        y: px_baseline_y,
        font_size: glyph_px as f32,
        font_name: font,
        char_code,
        mapped_char,
        color_rgba,
    });

    let run_base_from_top = baseline_from_top(RunKind::Math, glyph_px);
    runs.push(MathRun {
        x: px_x,
        y: px_baseline_y - run_base_from_top,
        width: adv_em * glyph_px,
        height: glyph_px,
        font_size: glyph_px,
        text: char::from_u32(char_code).unwrap_or(mapped_char).to_string(),
        italic: is_italic,
        is_mono,
    });
}

fn resolve_katex_font_and_char(font: String, char_code: u32) -> (String, char) {
    let mapped_char = FontId::parse(&font).map_or_else(
        || char::from_u32(char_code).unwrap_or('\u{fffd}'),
        |fid| katex_ttf_glyph_char(fid, char_code),
    );
    if (0x1D400..=0x1D7FF).contains(&char_code)
        && u32::from(mapped_char) >= 0x1D400
        && let Some((fallback_font, fallback_char)) = map_smp_math_alphanumeric(char_code)
    {
        return (fallback_font.to_owned(), fallback_char);
    }
    (font, mapped_char)
}

fn ascii_upper(idx: u32) -> Option<char> {
    (idx < 26).then(|| char::from_u32(0x41 + idx)).flatten()
}

fn ascii_lower(idx: u32) -> Option<char> {
    (idx < 26).then(|| char::from_u32(0x61 + idx)).flatten()
}

fn ascii_letter52(idx: u32) -> Option<char> {
    if idx < 26 {
        ascii_upper(idx)
    } else {
        ascii_lower(idx - 26)
    }
}

fn ascii_digit(idx: u32) -> Option<char> {
    (idx < 10).then(|| char::from_u32(0x30 + idx)).flatten()
}

fn map_smp_math_alphanumeric(cp: u32) -> Option<(&'static str, char)> {
    if let Some((fid, metric)) = font_and_metric_for_mathematical_alphanumeric(cp) {
        return Some((fid.as_str(), char::from_u32(metric)?));
    }
    match cp {
        0x1D4B6..=0x1D4CF => Some(("Math-Italic", ascii_lower(cp - 0x1D4B6)?)),
        0x1D4D0..=0x1D4E9 => Some(("Caligraphic-Bold", ascii_upper(cp - 0x1D4D0)?)),
        0x1D4EA..=0x1D503 => Some(("Math-BoldItalic", ascii_lower(cp - 0x1D4EA)?)),
        0x1D552..=0x1D56B => Some(("Main-Bold", ascii_lower(cp - 0x1D552)?)),
        0x1D63C..=0x1D66F => Some(("SansSerif-Italic", ascii_letter52(cp - 0x1D63C)?)),
        0x1D6A4 => Some(("Main-Italic", '\u{0131}')),
        0x1D6A5 => Some(("Main-Italic", '\u{0237}')),
        0x1D6A8..=0x1D7C9 => map_smp_greek(cp),
        0x1D7CA => Some(("Main-Bold", 'F')),
        0x1D7CB => Some(("AMS-Regular", '\u{03DD}')),
        0x1D7D8..=0x1D7E1 => Some(("Main-Bold", ascii_digit(cp - 0x1D7D8)?)),
        _ => None,
    }
}

fn map_smp_greek(cp: u32) -> Option<(&'static str, char)> {
    const GREEK_UPPER: [char; 25] = [
        'A', 'B', '\u{0393}', '\u{0394}', 'E', 'Z', 'H', '\u{0398}', 'I', 'K', '\u{039B}', 'M',
        'N', '\u{039E}', 'O', '\u{03A0}', 'P', '\u{0398}', '\u{03A3}', 'T', '\u{03A5}', '\u{03A6}',
        'X', '\u{03A8}', '\u{03A9}',
    ];
    let rel = cp.checked_sub(0x1D6A8)?;
    let block = rel / 58;
    let off = rel % 58;
    let is_italic_only = block == 1;
    let upper_font = match block {
        0 => "Main-Bold",
        1 => "Math-Italic",
        2 => "Math-BoldItalic",
        3 => "SansSerif-Bold",
        _ => "SansSerif-Italic",
    };
    let lower_font = if is_italic_only {
        "Math-Italic"
    } else {
        "Math-BoldItalic"
    };
    let sym_font = if is_italic_only {
        "Main-Regular"
    } else {
        "Main-Bold"
    };
    match off {
        0..=24 => GREEK_UPPER
            .get(off as usize)
            .copied()
            .map(|ch| (upper_font, ch)),
        25 => Some((sym_font, '\u{2207}')),
        26..=50 => char::from_u32(0x03B1 + (off - 26)).map(|ch| (lower_font, ch)),
        51 => Some((sym_font, '\u{2202}')),
        52 => Some((lower_font, '\u{03F5}')),
        53 => Some((lower_font, '\u{03D1}')),
        54 => Some(("AMS-Regular", '\u{03F0}')),
        55 => Some((lower_font, '\u{03D5}')),
        56 => Some((lower_font, '\u{03F1}')),
        57 => Some((lower_font, '\u{03D6}')),
        _ => None,
    }
}

struct LineItemInput {
    x: f64,
    y: f64,
    width: f64,
    thickness: f64,
    color: Color,
    dashed: bool,
    em_px: f64,
}

fn push_line_item(input: &LineItemInput, rules: &mut Vec<MathRule>, rects: &mut Vec<MathRectItem>) {
    let LineItemInput {
        x,
        y,
        width,
        thickness,
        color,
        dashed,
        em_px,
    } = *input;
    if width <= 0.0 {
        return;
    }
    let rule_h = (thickness * em_px).max(0.75);
    let top_y = (y - thickness * 0.5) * em_px;
    let color_rgba = explicit_color_rgba(color);

    let emit_seg =
        |seg_x: f64, seg_w: f64, rules: &mut Vec<MathRule>, rects: &mut Vec<MathRectItem>| {
            if color_rgba.is_some() {
                rects.push(MathRectItem {
                    x: seg_x,
                    y: top_y,
                    width: seg_w,
                    height: rule_h,
                    color_rgba,
                });
            } else {
                rules.push(MathRule {
                    x: seg_x,
                    y: top_y,
                    width: seg_w,
                    thickness: rule_h,
                });
            }
        };

    if !dashed {
        emit_seg(x * em_px, width * em_px, rules, rects);
        return;
    }

    let mut cur = 0.0_f64;
    let dash_px = DASH_LEN_EM * em_px;
    let step_px = (DASH_LEN_EM + DASH_GAP_EM) * em_px;
    let total_px = width * em_px;
    while cur < total_px {
        let seg_w = (total_px - cur).min(dash_px);
        if seg_w > 0.25 {
            emit_seg(x * em_px + cur, seg_w, rules, rects);
        }
        cur += step_px;
    }
}

#[expect(clippy::cast_possible_truncation, reason = "layout f64 to path f32")]
fn push_filled_path(
    pos_scale: (f64, f64, f64),
    commands: Vec<PathCommand>,
    color: Color,
    paths: &mut Vec<MathPathItem>,
) {
    let (x, y, em_px) = pos_scale;
    if commands.is_empty() {
        return;
    }
    let path_hash = hash_path_commands(&commands);
    paths.push(MathPathItem {
        x: x * em_px,
        y: y * em_px,
        scale_px: em_px as f32,
        path_hash,
        commands,
        color_rgba: explicit_color_rgba(color),
    });
}

#[expect(clippy::cast_possible_truncation, reason = "layout f64 to stroke f32")]
fn push_stroked_path(
    pos_scale: (f64, f64, f64),
    commands: &[PathCommand],
    color: Color,
    strokes: &mut Vec<MathStrokeSegment>,
) {
    let (origin_x, origin_y, em_px) = pos_scale;
    let color_rgba = explicit_color_rgba(color);
    let stroke_width = (OPEN_PATH_STROKE_EM * em_px).max(0.75) as f32;
    let mut start = (0.0_f64, 0.0_f64);
    let mut cur = (0.0_f64, 0.0_f64);

    let to_px = |px: f64, py: f64| ((origin_x + px) * em_px, (origin_y + py) * em_px);

    for cmd in commands {
        match *cmd {
            PathCommand::MoveTo { x, y } => {
                start = (x, y);
                cur = (x, y);
            }
            PathCommand::LineTo { x, y } => {
                push_stroke_seg(
                    to_px(cur.0, cur.1),
                    to_px(x, y),
                    stroke_width,
                    color_rgba,
                    strokes,
                );
                cur = (x, y);
            }
            PathCommand::QuadTo { x1, y1, x, y } => {
                flatten_quad_stroke(
                    (cur, (x1, y1), (x, y)),
                    (origin_x, origin_y, em_px),
                    stroke_width,
                    color_rgba,
                    strokes,
                );
                cur = (x, y);
            }
            PathCommand::CubicTo {
                x1,
                y1,
                x2,
                y2,
                x,
                y,
            } => {
                flatten_cubic_stroke(
                    [cur, (x1, y1), (x2, y2), (x, y)],
                    (origin_x, origin_y, em_px),
                    stroke_width,
                    color_rgba,
                    strokes,
                );
                cur = (x, y);
            }
            PathCommand::Close => {
                push_stroke_seg(
                    to_px(cur.0, cur.1),
                    to_px(start.0, start.1),
                    stroke_width,
                    color_rgba,
                    strokes,
                );
                cur = start;
            }
        }
    }
}

fn push_stroke_seg(
    p0: (f64, f64),
    p1: (f64, f64),
    stroke_width: f32,
    color_rgba: Option<[f32; 4]>,
    strokes: &mut Vec<MathStrokeSegment>,
) {
    if (p1.0 - p0.0).hypot(p1.1 - p0.1) > 1e-4 {
        strokes.push(MathStrokeSegment {
            x0: p0.0,
            y0: p0.1,
            x1: p1.0,
            y1: p1.1,
            stroke_width,
            color_rgba,
        });
    }
}

type Pt2 = (f64, f64);

fn flatten_quad_stroke(
    pts: (Pt2, Pt2, Pt2),
    pos_scale: (f64, f64, f64),
    stroke_width: f32,
    color_rgba: Option<[f32; 4]>,
    strokes: &mut Vec<MathStrokeSegment>,
) {
    let (p0, p1, p2) = pts;
    let (origin_x, origin_y, em_px) = pos_scale;
    let mut prev = ((origin_x + p0.0) * em_px, (origin_y + p0.1) * em_px);
    for step in 1..=CURVE_FLATTEN_STEPS {
        let t = f64::from(step) / f64::from(CURVE_FLATTEN_STEPS);
        let mt = 1.0 - t;
        let qx = mt * mt * p0.0 + 2.0 * mt * t * p1.0 + t * t * p2.0;
        let qy = mt * mt * p0.1 + 2.0 * mt * t * p1.1 + t * t * p2.1;
        let next = ((origin_x + qx) * em_px, (origin_y + qy) * em_px);
        push_stroke_seg(prev, next, stroke_width, color_rgba, strokes);
        prev = next;
    }
}

fn flatten_cubic_stroke(
    pts: [Pt2; 4],
    pos_scale: (f64, f64, f64),
    stroke_width: f32,
    color_rgba: Option<[f32; 4]>,
    strokes: &mut Vec<MathStrokeSegment>,
) {
    let [p0, p1, p2, p3] = pts;
    let (origin_x, origin_y, em_px) = pos_scale;
    let mut prev = ((origin_x + p0.0) * em_px, (origin_y + p0.1) * em_px);
    for step in 1..=CURVE_FLATTEN_STEPS {
        let t = f64::from(step) / f64::from(CURVE_FLATTEN_STEPS);
        let mt = 1.0 - t;
        let cx = mt * mt * mt * p0.0
            + 3.0 * mt * mt * t * p1.0
            + 3.0 * mt * t * t * p2.0
            + t * t * t * p3.0;
        let cy = mt * mt * mt * p0.1
            + 3.0 * mt * mt * t * p1.1
            + 3.0 * mt * t * t * p2.1
            + t * t * t * p3.1;
        let next = ((origin_x + cx) * em_px, (origin_y + cy) * em_px);
        push_stroke_seg(prev, next, stroke_width, color_rgba, strokes);
        prev = next;
    }
}

fn explicit_color_rgba(color: Color) -> Option<[f32; 4]> {
    let is_default_black =
        color.r == 0.0 && color.g == 0.0 && color.b == 0.0 && (color.a - 1.0).abs() < 1e-6;
    if is_default_black {
        None
    } else {
        Some([color.r, color.g, color.b, color.a])
    }
}

fn hash_path_commands(commands: &[PathCommand]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mix = |h: &mut u64, v: u64| {
        *h ^= v;
        *h = h.wrapping_mul(0x0100_0000_01b3);
    };
    for cmd in commands {
        match *cmd {
            PathCommand::MoveTo { x, y } => {
                mix(&mut hash, 1);
                mix(&mut hash, x.to_bits());
                mix(&mut hash, y.to_bits());
            }
            PathCommand::LineTo { x, y } => {
                mix(&mut hash, 2);
                mix(&mut hash, x.to_bits());
                mix(&mut hash, y.to_bits());
            }
            PathCommand::QuadTo { x1, y1, x, y } => {
                mix(&mut hash, 3);
                mix(&mut hash, x1.to_bits());
                mix(&mut hash, y1.to_bits());
                mix(&mut hash, x.to_bits());
                mix(&mut hash, y.to_bits());
            }
            PathCommand::CubicTo {
                x1,
                y1,
                x2,
                y2,
                x,
                y,
            } => {
                mix(&mut hash, 4);
                mix(&mut hash, x1.to_bits());
                mix(&mut hash, y1.to_bits());
                mix(&mut hash, x2.to_bits());
                mix(&mut hash, y2.to_bits());
                mix(&mut hash, x.to_bits());
                mix(&mut hash, y.to_bits());
            }
            PathCommand::Close => {
                mix(&mut hash, 5);
            }
        }
    }
    hash
}

fn spoken_and_mathml(latex: &str, display_mode: bool) -> (String, String) {
    let built_in = BuiltInMathLayouter.layout_math(latex, display_mode);
    if !built_in.is_fallback {
        return (built_in.spoken_label, built_in.math_ml);
    }
    let spoken = normalize_spoken_fallback(latex);
    let escaped = escape_xml_str(latex);
    let math_ml = format!(
        "<math display=\"{}\"><mtext>{}</mtext></math>",
        if display_mode { "block" } else { "inline" },
        escaped
    );
    (spoken, math_ml)
}

fn normalize_spoken_fallback(latex: &str) -> String {
    let mut out = String::with_capacity(latex.len());
    let mut prev_space = true;
    for ch in latex.chars() {
        match ch {
            '\\' | '{' | '}' => {
                if !prev_space {
                    out.push(' ');
                    prev_space = true;
                }
            }
            c if c.is_whitespace() => {
                if !prev_space {
                    out.push(' ');
                    prev_space = true;
                }
            }
            other => {
                out.push(other);
                prev_space = false;
            }
        }
    }
    out.trim().to_owned()
}

fn escape_xml_str(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
