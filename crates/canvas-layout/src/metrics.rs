//! Exact OpenType glyph advance widths & baseline metrics for portable card layout.
//!
//! Tables are extracted from the bundled `Source Serif Pro` (`@fontsource/source-serif-pro`,
//! UPM = 1000, `hhea` ascender = 918, descender = -335, `xHeight` = 475) and matched to
//! `@context/ui-theme`'s `@utility font-prose { font-size-adjust: 0.517; }`.

use crate::markdown::RunKind;
use canvas_schema::TextFont;

/// CSS `font-size-adjust: 0.517` scale factor for Source Serif Pro (`xHeight / UPM = 0.475`).
const PROSE_SIZE_ADJUST: f64 = 0.517 / 0.475;

/// DM Sans Semibold uses `tracking-tight` (`-0.025em`) in `CardLayer.svelte`.
const HEADING_TRACKING_EM: f64 = -0.025;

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

/// Geometric sans-serif (DM Sans Semibold) ASCII `0x20..=0x7E` advances per 1000 UPM.
const SANS_SEMIBOLD: [u16; 95] = [
    260, 290, 410, 640, 580, 860, 710, 230, 360, 360, 450, 580, 270, 410, 270, 420, 640, 420, 570,
    590, 610, 590, 600, 530, 610, 600, 280, 280, 560, 580, 560, 520, 920, 700, 650, 730, 720, 580,
    550, 760, 720, 270, 540, 650, 550, 880, 740, 800, 620, 800, 650, 620, 590, 720, 690, 980, 660,
    650, 590, 340, 420, 340, 540, 520, 360, 580, 630, 570, 630, 590, 360, 620, 590, 260, 260, 550,
    260, 890, 590, 610, 630, 630, 390, 510, 390, 590, 540, 810, 540, 550, 500, 370, 280, 370, 580,
];

/// Distance from the CSS `top` of a `leading-none` (`line-height: 1`) span to its typographic baseline.
#[must_use]
pub fn baseline_from_top(kind: RunKind, font_size: f64) -> f64 {
    match kind {
        RunKind::Prose | RunKind::Math => {
            // CSS half-leading for line-height: 1 with Source Serif Pro (asc=0.918, desc=0.335)
            // scaled by `font-size-adjust: 0.517` (`PROSE_SIZE_ADJUST`).
            let effective = font_size * PROSE_SIZE_ADJUST;
            0.5 * font_size + 0.5 * (0.918 - 0.335) * effective
        }
        RunKind::Heading => 0.5 * font_size + 0.5 * (0.92 - 0.26) * font_size,
        RunKind::Code | RunKind::MathFallback => 0.5 * font_size + 0.5 * (0.90 - 0.25) * font_size,
    }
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
    let FontSpec {
        kind,
        font,
        font_size,
        bold,
        italic,
    } = spec;
    match kind {
        RunKind::Code | RunKind::MathFallback => measure_mono(text, font_size),
        RunKind::Math => measure_serif(text, font_size, false, italic),
        RunKind::Heading => match font {
            TextFont::Mono => measure_mono(text, font_size),
            TextFont::Rounded => measure_sans(text, font_size, 1.03, -0.01),
            TextFont::Sketch => measure_sans(text, font_size, 1.06, 0.0),
            TextFont::Serif | TextFont::Sans => {
                measure_sans(text, font_size, 1.0, HEADING_TRACKING_EM)
            }
        },
        RunKind::Prose => match font {
            TextFont::Serif => measure_serif(text, font_size, bold, italic),
            TextFont::Sans => measure_sans(text, font_size, if bold { 1.01 } else { 0.96 }, 0.0),
            TextFont::Rounded => measure_sans(text, font_size, if bold { 1.04 } else { 1.0 }, 0.0),
            TextFont::Sketch => measure_sans(text, font_size, if bold { 1.08 } else { 1.04 }, 0.0),
            TextFont::Mono => measure_mono(text, font_size),
        },
    }
}

fn measure_mono(text: &str, font_size: f64) -> f64 {
    // IBM Plex Mono has an exact 600/1000 UPM advance width across regular, italic, and semibold.
    let count = f64::from(u32::try_from(text.chars().count()).unwrap_or(u32::MAX));
    count * font_size * 0.60
}

fn measure_serif(text: &str, font_size: f64, bold: bool, italic: bool) -> f64 {
    let effective = font_size * PROSE_SIZE_ADJUST;
    let table = serif_table(bold, italic);
    text.chars().map(|ch| serif_char_em(ch, table)).sum::<f64>() * effective
}

fn measure_sans(text: &str, font_size: f64, scale: f64, tracking_em: f64) -> f64 {
    let mut sum = 0.0_f64;
    let mut n = 0_u32;
    for ch in text.chars() {
        sum += sans_char_em(ch);
        n = n.saturating_add(1);
    }
    let tracking = f64::from(n.saturating_sub(1)) * tracking_em;
    (sum * scale + tracking).max(0.0) * font_size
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
    em * font_size * PROSE_SIZE_ADJUST
}

fn serif_table(bold: bool, italic: bool) -> &'static [u16; 95] {
    match (bold, italic) {
        (false, false) => &SERIF_REG,
        (false, true) => &SERIF_ITALIC,
        (true, false) => &SERIF_BOLD,
        (true, true) => &SERIF_BOLD_ITALIC,
    }
}

fn serif_char_em(ch: char, table: &[u16; 95]) -> f64 {
    let code = u32::from(ch);
    if (0x20..=0x7E).contains(&code)
        && let Some(&adv) = table.get((code - 0x20) as usize)
    {
        return f64::from(adv) / 1000.0;
    }
    non_ascii_em(ch)
}

fn sans_char_em(ch: char) -> f64 {
    let code = u32::from(ch);
    if (0x20..=0x7E).contains(&code)
        && let Some(&adv) = SANS_SEMIBOLD.get((code - 0x20) as usize)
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
