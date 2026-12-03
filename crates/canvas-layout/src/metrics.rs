//! Exact OpenType glyph advance widths & baseline metrics for portable card layout.
//!
//! Tables are extracted from the bundled fonts (`Source Serif Pro`, `DM Sans`, `Allo Friendly`,
//! `Comic Relief`, `IBM Plex Mono`) and perceptually normalized to `TARGET_X_HEIGHT = 0.52`,
//! matching `@context/ui-theme`'s `font-size-adjust: 0.52` and iPad `CanvasFonts`.

use crate::markdown::RunKind;
use canvas_schema::TextFont;
use serde::Serialize;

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
    #[serde(skip)]
    pub bold_advance_scale: f64,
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
    bold_advance_scale: 1.04,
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
    bold_advance_scale: 1.0,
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
    bold_advance_scale: 1.0,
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
    bold_advance_scale: 1.07,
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
    bold_advance_scale: 1.04,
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

/// Source Serif Pro 400 Normal ASCII `0x20..=0x7E` advances per 1000 UPM.
const SERIF_REG: [u16; 95] = [
    233, 289, 356, 526, 500, 861, 720, 183, 339, 339, 439, 531, 300, 312, 300, 330, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 300, 300, 531, 531, 531, 416, 835, 664, 629, 631, 710, 603,
    579, 682, 789, 371, 374, 667, 596, 902, 735, 707, 589, 707, 651, 512, 604, 727, 674, 962, 648,
    633, 551, 320, 330, 320, 531, 512, 400, 509, 577, 488, 567, 510, 354, 518, 601, 298, 277, 547,
    298, 901, 606, 549, 583, 557, 423, 434, 325, 583, 505, 764, 526, 512, 456, 344, 251, 344, 531,
];

/// Source Serif Pro 400 Italic ASCII `0x20..=0x7E` advances per 1000 UPM.
const SERIF_ITALIC: [u16; 95] = [
    234, 290, 423, 555, 511, 870, 694, 258, 375, 375, 480, 530, 300, 311, 300, 329, 511, 511, 511,
    511, 511, 511, 511, 511, 511, 511, 301, 301, 530, 530, 530, 444, 872, 676, 624, 593, 701, 587,
    550, 655, 764, 358, 404, 663, 568, 927, 727, 660, 563, 660, 646, 494, 569, 712, 605, 872, 661,
    554, 537, 325, 313, 325, 530, 511, 400, 522, 494, 407, 524, 407, 294, 486, 544, 305, 250, 472,
    279, 818, 563, 488, 512, 488, 400, 360, 329, 572, 478, 729, 519, 476, 462, 379, 251, 379, 530,
];

/// Source Serif Pro 600 Semibold ASCII `0x20..=0x7E` advances per 1000 UPM.
const SERIF_BOLD: [u16; 95] = [
    224, 317, 399, 546, 520, 867, 720, 208, 358, 358, 435, 537, 300, 325, 300, 357, 520, 520, 520,
    520, 520, 520, 520, 520, 520, 520, 300, 300, 537, 537, 537, 432, 862, 669, 640, 627, 707, 599,
    579, 678, 778, 379, 384, 681, 589, 899, 731, 704, 600, 704, 666, 526, 618, 729, 668, 971, 651,
    629, 557, 333, 357, 333, 537, 525, 400, 520, 593, 500, 580, 515, 358, 530, 609, 307, 292, 572,
    310, 904, 611, 557, 596, 569, 443, 444, 341, 595, 516, 776, 538, 523, 460, 340, 261, 340, 537,
];

/// Source Serif Pro 600 Semibold Italic ASCII `0x20..=0x7E` advances per 1000 UPM.
const SERIF_BOLD_ITALIC: [u16; 95] = [
    225, 296, 450, 572, 528, 870, 715, 268, 383, 383, 475, 537, 305, 328, 305, 357, 528, 528, 528,
    528, 528, 528, 528, 528, 528, 528, 314, 314, 537, 537, 537, 451, 866, 682, 630, 597, 695, 587,
    554, 658, 758, 367, 406, 672, 567, 917, 714, 664, 579, 664, 656, 497, 588, 700, 604, 880, 655,
    564, 541, 338, 346, 338, 537, 528, 400, 546, 517, 437, 548, 438, 318, 509, 561, 312, 269, 500,
    293, 840, 577, 510, 532, 521, 428, 390, 337, 582, 500, 762, 548, 505, 479, 363, 261, 363, 537,
];

/// DM Sans Regular (`dm-sans-latin-wght-normal.ttf`, UPM = 1000) ASCII `0x20..=0x7E` advances.
const DM_SANS_REG: [u16; 95] = [
    266, 250, 291, 804, 580, 786, 734, 159, 373, 373, 480, 550, 182, 541, 198, 392, 684, 312, 576,
    591, 607, 610, 628, 534, 608, 628, 202, 227, 550, 550, 550, 524, 1005, 664, 603, 717, 688, 565,
    535, 758, 681, 234, 501, 584, 527, 841, 691, 774, 580, 774, 594, 580, 561, 655, 669, 968, 603,
    580, 541, 314, 392, 314, 622, 660, 213, 544, 626, 572, 627, 568, 340, 558, 575, 240, 243, 504,
    223, 891, 574, 593, 626, 627, 370, 502, 392, 573, 527, 763, 496, 556, 458, 427, 234, 427, 550,
];

/// Allo Friendly (`AlloVariableFriendly.ttf`, normalized to 1000 UPM) ASCII `0x20..=0x7E` advances.
const ALLO_REG: [u16; 95] = [
    271, 277, 416, 669, 627, 927, 668, 289, 375, 375, 471, 641, 277, 447, 277, 375, 617, 395, 596,
    604, 631, 579, 597, 552, 604, 597, 277, 291, 641, 641, 641, 498, 970, 663, 646, 723, 714, 614,
    581, 745, 730, 258, 562, 643, 558, 886, 740, 759, 636, 759, 634, 627, 627, 729, 661, 964, 676,
    639, 617, 356, 375, 356, 547, 435, 299, 551, 608, 563, 608, 572, 361, 607, 581, 232, 232, 521,
    232, 855, 580, 593, 608, 608, 371, 515, 340, 581, 536, 792, 538, 536, 539, 329, 290, 329, 641,
];

/// Comic Relief Regular (`comic-relief-latin-400-normal.ttf`, normalized to 1000 UPM) ASCII advances.
const COMIC_REG: [u16; 95] = [
    299, 238, 424, 843, 693, 820, 654, 388, 366, 366, 530, 480, 277, 417, 249, 512, 610, 450, 610,
    610, 610, 610, 610, 610, 610, 610, 299, 299, 381, 510, 381, 524, 931, 731, 630, 603, 722, 625,
    607, 680, 768, 546, 665, 611, 551, 883, 797, 798, 521, 876, 628, 693, 680, 737, 650, 1040, 724,
    635, 693, 376, 550, 376, 581, 627, 556, 512, 593, 514, 587, 548, 508, 531, 578, 280, 403, 540,
    274, 777, 523, 526, 535, 520, 480, 487, 471, 520, 486, 684, 590, 521, 538, 366, 421, 366, 598,
];

/// Resolved font voice actually rendered for a `(RunKind, TextFont)` pair across Web & iPad.
/// Prose and headings both honor the user's chosen `TextFont`; only semantic `Code` (`Mono`)
/// and `Math` (`Serif`) runs keep fixed voices.
#[must_use]
pub const fn resolve_run_voice(kind: RunKind, font: TextFont) -> TextFont {
    match kind {
        RunKind::Code | RunKind::MathFallback => TextFont::Mono,
        RunKind::Math => TextFont::Serif,
        RunKind::Heading | RunKind::Prose => font,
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

/// Styled font parameters for text width measurement.
#[derive(Debug, Clone, Copy)]
pub struct FontSpec {
    pub kind: RunKind,
    pub font: TextFont,
    pub font_size: f64,
    pub bold: bool,
    pub italic: bool,
}

/// Measure horizontal advance width of `text` in CSS pixels for the given run style (default serif prose).
#[must_use]
pub fn measure_text(text: &str, kind: RunKind, font_size: f64, bold: bool, italic: bool) -> f64 {
    measure_text_styled(
        text,
        FontSpec {
            kind,
            font: TextFont::Serif,
            font_size,
            bold,
            italic,
        },
    )
}

/// Measure horizontal advance width of `text` in CSS pixels honoring the curated 5-voice `TextFont`.
#[must_use]
pub fn measure_text_styled(text: &str, spec: FontSpec) -> f64 {
    let voice = resolve_run_voice(spec.kind, spec.font);
    let vs = voice_spec(voice);
    let is_heading = spec.kind == RunKind::Heading;
    let is_bold = is_heading || spec.bold;
    let tracking_em = if is_heading {
        vs.heading_tracking_em
    } else {
        0.0
    };
    match voice {
        TextFont::Mono => measure_mono(text, spec.font_size),
        TextFont::Serif => {
            let bold = spec.kind != RunKind::Math && is_bold;
            let italic = !is_heading && spec.italic;
            measure_serif(text, spec.font_size, (bold, italic), tracking_em)
        }
        TextFont::Sans | TextFont::Rounded | TextFont::Sketch => {
            let scale = if is_bold { vs.bold_advance_scale } else { 1.0 };
            measure_table(text, voice, spec.font_size, (scale, tracking_em))
        }
    }
}

fn measure_mono(text: &str, font_size: f64) -> f64 {
    // IBM Plex Mono has an exact 600/1000 UPM advance width across regular, italic, and semibold.
    let count = f64::from(u32::try_from(text.chars().count()).unwrap_or(u32::MAX));
    count * optical_font_size(TextFont::Mono, font_size) * 0.60
}

fn measure_serif(text: &str, font_size: f64, style: (bool, bool), tracking_em: f64) -> f64 {
    let effective = optical_font_size(TextFont::Serif, font_size);
    let table = serif_table(style.0, style.1);
    let mut sum = 0.0_f64;
    let mut n = 0_u32;
    for ch in text.chars() {
        sum += table_char_em(ch, table);
        n = n.saturating_add(1);
    }
    let advances = sum * effective;
    let tracking = f64::from(n.saturating_sub(1)) * tracking_em * font_size;
    (advances + tracking).max(0.0)
}

fn measure_table(text: &str, voice: TextFont, font_size: f64, adjust: (f64, f64)) -> f64 {
    let table = match voice {
        TextFont::Rounded => &ALLO_REG,
        TextFont::Sketch => &COMIC_REG,
        TextFont::Sans | TextFont::Serif | TextFont::Mono => &DM_SANS_REG,
    };
    let (scale, tracking_em) = adjust;
    let mut sum = 0.0_f64;
    let mut n = 0_u32;
    for ch in text.chars() {
        sum += table_char_em(ch, table);
        n = n.saturating_add(1);
    }
    let advances = sum * scale * optical_font_size(voice, font_size);
    let tracking = f64::from(n.saturating_sub(1)) * tracking_em * font_size;
    (advances + tracking).max(0.0)
}

/// Small right-side italic overhang correction (TeX italic correction) for slanted math glyphs.
#[must_use]
pub fn math_italic_correction(text: &str, font_size: f64, italic: bool) -> f64 {
    if !italic {
        return 0.0;
    }
    let last = text.chars().last().unwrap_or(' ');
    let em = match last {
        'f' | 'F' | 'T' | 'V' | 'W' | 'Y' => 0.14,
        'E' | 'P' | 'N' | 'M' | 'H' | 'K' | 'U' => 0.08,
        'c' | 'e' | 'r' | 's' | 'v' | 'w' | 'x' | 'y' | 'z' => 0.07,
        'm' | 'n' | 'a' | 'b' | 'd' | 'g' | 'h' | 'k' | 'o' | 'p' | 'q' | 'u' => 0.06,
        _ => 0.04,
    };
    em * optical_font_size(TextFont::Serif, font_size)
}

fn serif_table(bold: bool, italic: bool) -> &'static [u16; 95] {
    match (bold, italic) {
        (false, false) => &SERIF_REG,
        (false, true) => &SERIF_ITALIC,
        (true, false) => &SERIF_BOLD,
        (true, true) => &SERIF_BOLD_ITALIC,
    }
}

fn table_char_em(ch: char, table: &[u16; 95]) -> f64 {
    let code = u32::from(ch);
    if (0x20..=0x7E).contains(&code)
        && let Some(&adv) = table.get((code - 0x20) as usize)
    {
        return f64::from(adv) / 1000.0;
    }
    non_ascii_em(ch)
}

fn non_ascii_em(ch: char) -> f64 {
    match ch {
        '•' | '⋅' | '·' => 0.34,
        '‘' | '’' => 0.24,
        '“' | '”' => 0.42,
        '–' => 0.52,
        '—' => 0.92,
        '−' | '±' | '∓' | '×' | '÷' | '≤' | '≥' | '≠' | '≈' | '≡' => 0.58,
        '→' | '←' | '⇒' | '∞' => 0.82,
        '∑' | '∏' => 0.72,
        '∫' => 0.48,
        '√' => 0.64,
        '∈' | '∉' | '⊂' | '∪' | '∩' | '∀' | '∃' | '∂' | '∇' => 0.62,
        // Greek lowercase & uppercase
        'α'..='ω' => 0.56,
        'Α'..='Ω' => 0.70,
        // CJK wide ideographs
        '\u{3000}'..='\u{9FFF}' | '\u{AC00}'..='\u{D7AF}' => 1.0,
        _ => 0.60,
    }
}
