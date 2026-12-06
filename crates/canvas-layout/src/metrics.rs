//! Canonical typography descriptors & vertical baseline metrics for portable card layout.
//!
//! All 5 typography voices (`DM Sans`, `Source Serif Pro`, `IBM Plex Mono`, `Comic Relief`, `Allo`)
//! are perceptually normalized to `TARGET_X_HEIGHT = 0.52`, matching `@context/ui-theme`'s
//! `font-size-adjust: 0.52` and iPad `CanvasFonts`.

use crate::markdown::RunKind;
use canvas_schema::{CardChrome, CardShape, CardStyle, TextFont, TextSizing, TextVerticalAlign};
use serde::Serialize;

/// Canonical shape padding presets exported from Rust to Web/iPad via `STYLE_SCHEMA`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct CardShapePaddingSpec {
    pub rect: [f64; 2],
    pub ellipse: [f64; 2],
    pub diamond: [f64; 2],
    pub loose: [f64; 2],
    pub narrow_pad_x_ratio: f64,
}

/// Single source of truth for card/shape horizontal and vertical inner padding across Rust, Web, and iPad.
pub const CARD_SHAPE_PADDING: CardShapePaddingSpec = CardShapePaddingSpec {
    rect: [16.0, 14.0],
    ellipse: [28.0, 22.0],
    diamond: [36.0, 28.0],
    loose: [2.0, 0.0],
    narrow_pad_x_ratio: 0.22,
};

/// Shape-aware inner padding `(pad_x, pad_y)` for framed cards and loose canvas text.
#[must_use]
pub const fn card_padding(style: &CardStyle) -> (f64, f64) {
    let [x, y] = match style.chrome {
        CardChrome::Card => match style.shape {
            CardShape::Rect => CARD_SHAPE_PADDING.rect,
            CardShape::Ellipse => CARD_SHAPE_PADDING.ellipse,
            CardShape::Diamond => CARD_SHAPE_PADDING.diamond,
        },
        CardChrome::Loose => CARD_SHAPE_PADDING.loose,
    };
    (x, y)
}

/// Width-clamped shape padding so narrow fixed shapes keep symmetric horizontal margins around `width / 2`.
#[must_use]
pub fn card_padding_for_width(style: &CardStyle, width: f64) -> (f64, f64) {
    let (base_x, base_y) = card_padding(style);
    if style.chrome == CardChrome::Loose || !width.is_finite() || width <= 0.0 {
        return (base_x, base_y);
    }
    let pad_x = base_x.min((width * CARD_SHAPE_PADDING.narrow_pad_x_ratio).max(4.0));
    (pad_x, base_y)
}

/// Resolve `(effective_max_w, inner_w, pad_x, pad_y)` for card layout, honoring narrow fixed shapes.
#[must_use]
pub fn card_layout_dims(style: &CardStyle, max_width: f64) -> (f64, f64, f64, f64) {
    let min_w = match (style.chrome, style.sizing) {
        (CardChrome::Loose, _) => 16.0,
        (CardChrome::Card, TextSizing::Fixed) => 24.0,
        (CardChrome::Card, _) => 120.0,
    };
    let effective_max_w = if max_width.is_finite() {
        max_width.max(min_w)
    } else {
        min_w
    };
    let (pad_x, pad_y) = card_padding_for_width(style, effective_max_w);
    let inner_w = if style.sizing == TextSizing::AutoWidth {
        10_000.0
    } else {
        (effective_max_w - pad_x * 2.0).max(16.0)
    };
    (effective_max_w, inner_w, pad_x, pad_y)
}

/// Additional card-local Y offset `dy` applied to laid-out card text and decorations to honor
/// `style.vertical_align` within `card_height` (0.0 for `Top` and loose text).
#[must_use]
pub fn card_vertical_offset(style: &CardStyle, card_height: f64, content_height: f64) -> f64 {
    if style.chrome == CardChrome::Loose
        || style.vertical_align == TextVerticalAlign::Top
        || !card_height.is_finite()
        || !content_height.is_finite()
    {
        return 0.0;
    }
    let (_, pad_y) = card_padding(style);
    let inner_h = content_height.max(0.0);
    let target_top = match style.vertical_align {
        TextVerticalAlign::Top => pad_y,
        TextVerticalAlign::Middle => ((card_height - inner_h) * 0.5).max(0.0),
        TextVerticalAlign::Bottom => (card_height - inner_h - pad_y).max(0.0),
    };
    target_top - pad_y
}

/// Canonical target x-height ratio (`sxHeight / UPM`) normalizing all 5 typography voices
/// across Rust `canvas-layout` (including direct-on-canvas GPU text), Web CSS
/// (`font-size-adjust: 0.52`), and iPad (`CanvasFonts`).
pub const TARGET_X_HEIGHT: f64 = 0.52;

/// CSS `line-height: 1.4` shared across Rust layout, Web `CodeMirror`, and iPad `UITextView`
/// so every voice (including Comic Relief's 1.395em natural line height) gets non-negative
/// half-leading and identical baselines across edit and at-rest states.
pub const PROSE_LINE_HEIGHT_EM: f64 = 1.4;
pub(crate) const PROSE_HALF_LEAD_EM: f64 = (PROSE_LINE_HEIGHT_EM - 1.0) * 0.5;

/// Canonical heading font-size multipliers `[h1, h2, h3+]` relative to `CardStyle::base_font_size`.
pub const HEADING_SCALES: [f64; 3] = [1.5, 1.25, 1.08];

/// Heading font-size multiplier for Markdown heading level `1..=6`.
#[must_use]
pub const fn heading_scale(level: u8) -> f64 {
    let [h1, h2, h3] = HEADING_SCALES;
    match level {
        1 => h1,
        2 => h2,
        _ => h3,
    }
}

/// Canonical per-voice typography descriptor shared across Rust layout/shaping, Web, and iPad.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct VoiceSpec {
    pub id: &'static str,
    pub label: &'static str,
    #[serde(skip)]
    pub font: TextFont,
    #[serde(skip)]
    pub family: &'static str,
    pub x_height: f64,
    pub cap_height: f64,
    pub ascent: f64,
    pub descent: f64,
    pub bold_weight: u16,
    pub heading_tracking_em: f64,
}

const SANS_SPEC: VoiceSpec = VoiceSpec {
    id: "sans",
    label: "Sans",
    font: TextFont::Sans,
    family: "DM Sans",
    x_height: 504.0 / 1000.0,
    cap_height: 700.0 / 1000.0,
    ascent: 0.992,
    descent: 0.310,
    bold_weight: 600,
    heading_tracking_em: -0.025,
};

const SERIF_SPEC: VoiceSpec = VoiceSpec {
    id: "serif",
    label: "Serif",
    font: TextFont::Serif,
    family: "Source Serif Pro",
    x_height: 475.0 / 1000.0,
    cap_height: 670.0 / 1000.0,
    ascent: 0.918,
    descent: 0.335,
    bold_weight: 600,
    heading_tracking_em: -0.025,
};

const MONO_SPEC: VoiceSpec = VoiceSpec {
    id: "mono",
    label: "Mono",
    font: TextFont::Mono,
    family: "IBM Plex Mono",
    x_height: 516.0 / 1000.0,
    cap_height: 698.0 / 1000.0,
    ascent: 1.025,
    descent: 0.275,
    bold_weight: 600,
    heading_tracking_em: 0.0,
};

const SKETCH_SPEC: VoiceSpec = VoiceSpec {
    id: "sketch",
    label: "Comic",
    font: TextFont::Sketch,
    family: "Comic Relief",
    x_height: 1105.0 / 2048.0,
    cap_height: 1554.0 / 2048.0,
    ascent: 2160.0 / 2048.0,
    descent: 697.0 / 2048.0,
    bold_weight: 700,
    heading_tracking_em: 0.0,
};

const ROUNDED_SPEC: VoiceSpec = VoiceSpec {
    id: "rounded",
    label: "Rounded",
    font: TextFont::Rounded,
    family: "Allo",
    x_height: 1118.0 / 2048.0,
    cap_height: 1490.0 / 2048.0,
    ascent: 1984.0 / 2048.0,
    descent: 494.0 / 2048.0,
    bold_weight: 600,
    heading_tracking_em: -0.01,
};

/// Curated 5-voice typography selector order (most-used first), exported via `STYLE_SCHEMA`.
pub const VOICE_SPECS: &[VoiceSpec] =
    &[SANS_SPEC, SERIF_SPEC, MONO_SPEC, SKETCH_SPEC, ROUNDED_SPEC];

/// Canonical typography descriptor for `font`.
#[must_use]
pub const fn voice_spec(font: TextFont) -> &'static VoiceSpec {
    match font {
        TextFont::Sans => &SANS_SPEC,
        TextFont::Serif => &SERIF_SPEC,
        TextFont::Mono => &MONO_SPEC,
        TextFont::Sketch => &SKETCH_SPEC,
        TextFont::Rounded => &ROUNDED_SPEC,
    }
}

/// Resolved font voice actually rendered for a `(RunKind, TextFont)` pair across Web & iPad.
/// Prose and headings both honor the user's chosen `TextFont`; only semantic `Code` (`Mono`)
/// and `Math` (`Serif`) runs keep fixed voices.
#[must_use]
pub const fn resolve_run_voice(kind: RunKind, font: TextFont) -> TextFont {
    match kind {
        RunKind::Code | RunKind::MathFallback => TextFont::Mono,
        RunKind::Math => TextFont::Serif,
        RunKind::Heading | RunKind::Prose | RunKind::Link => font,
    }
}

/// Exact OpenType `OS/2` `sxHeight / unitsPerEm` measured from each bundled `.ttf` font.
#[must_use]
pub const fn voice_x_height(font: TextFont) -> f64 {
    voice_spec(font).x_height
}

/// Exact OpenType `OS/2` `sCapHeight / unitsPerEm` measured from each bundled `.ttf` font.
#[must_use]
pub const fn voice_cap_height(font: TextFont) -> f64 {
    voice_spec(font).cap_height
}

/// Perceptual font-size scale factor (`TARGET_X_HEIGHT / voice_x_height(font)`) matching CSS
/// `font-size-adjust: 0.52` so every voice renders with identical visual x-height.
#[must_use]
pub const fn voice_scale(font: TextFont) -> f64 {
    TARGET_X_HEIGHT / voice_x_height(font)
}

/// Effective optical font size in pixels for `font` at a nominal `nominal_px` size.
#[must_use]
pub const fn optical_font_size(font: TextFont, nominal_px: f64) -> f64 {
    nominal_px * voice_scale(font)
}

/// Exact OpenType `hhea` `(ascent_em, descent_em)` extracted from the bundled `.ttf` fonts.
#[must_use]
pub const fn voice_vertical_metrics(voice: TextFont) -> (f64, f64) {
    let spec = voice_spec(voice);
    (spec.ascent, spec.descent)
}

/// Distance from the CSS `top` of a `leading-none` (`line-height: 1`) span to its typographic
/// baseline, honoring the resolved `TextFont` voice and perceptual `TARGET_X_HEIGHT` scaling.
#[must_use]
pub fn baseline_from_top_for_font(kind: RunKind, font: TextFont, font_size: f64) -> f64 {
    let voice = resolve_run_voice(kind, font);
    let (asc, desc) = voice_vertical_metrics(voice);
    let effective = optical_font_size(voice, font_size);
    0.5 * font_size + 0.5 * (asc - desc) * effective
}

/// Distance from the CSS `top` of a `leading-none` (`line-height: 1`) span to its typographic
/// baseline for default serif prose (`Code`/`Math`/`MathFallback` always use their fixed voice).
#[must_use]
pub fn baseline_from_top(kind: RunKind, font_size: f64) -> f64 {
    baseline_from_top_for_font(kind, TextFont::Serif, font_size)
}

/// Styled font parameters for inline shaping.
#[derive(Debug, Clone, Copy)]
pub struct FontSpec {
    pub kind: RunKind,
    pub font: TextFont,
    pub font_size: f64,
    pub bold: bool,
    pub italic: bool,
}

/// Exact fixed monospace advance width for IBM Plex Mono (600/1000 UPM) fallback pills.
pub(crate) fn measure_mono(text: &str, font_size: f64) -> f64 {
    let count = f64::from(u32::try_from(text.chars().count()).unwrap_or(u32::MAX));
    count * optical_font_size(TextFont::Mono, font_size) * 0.60
}
