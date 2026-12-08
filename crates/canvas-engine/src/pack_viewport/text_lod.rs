//! Unified zoom-out text micro-LOD ("greeking") shared by cards, loose text, math, link unfurls,
//! and inline labels so content smoothly cross-fades from Slug Bézier glyphs into crisp,
//! energy-conserving per-line SDF pill bars instead of disappearing below a hard pixel cutoff.

use canvas_layout::{LayoutRun, RunKind};
use canvas_math::{LinearRgb, Rect};

/// Screen-space font height (CSS px) above which Slug glyphs render at full opacity (no greeking).
pub(crate) const GREEK_FADE_START_PX: f64 = 3.5;

/// Screen-space font height (CSS px) at or below which Slug glyphs are fully replaced by bars.
pub(crate) const GREEK_FADE_END_PX: f64 = 1.5;

/// Minimum screen thickness (CSS px) of a greeked text bar (energy-conserving alpha fades below).
const MIN_BAR_SCREEN_H_PX: f64 = 1.25;

/// Minimum screen width (CSS px) of a greeked text bar so short words remain visible landmarks.
const MIN_BAR_SCREEN_W_PX: f64 = 2.0;

/// Base optical ink density for prose vs. heading/bold greeked bars.
const PROSE_BAR_DENSITY: f32 = 0.44;
const HEADING_BAR_DENSITY: f32 = 0.58;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TextLodWeights {
    pub glyph_alpha: f32,
    pub bar_alpha: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct GreekedBar {
    pub rect: Rect,
    pub corner_radius: f32,
    pub alpha_scale: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GreekTone {
    Body,
    Link,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CoalescedGreekLine {
    pub span: Rect,
    pub font_size: f64,
    pub emphasized: bool,
    pub tone: GreekTone,
}

/// Compute smooth cross-fade weights between Slug glyphs and greeked line bars for a font size at `zoom`.
#[must_use]
#[expect(
    clippy::cast_possible_truncation,
    reason = "unit-interval LOD blend factor"
)]
pub(crate) fn text_lod_weights(font_screen_px: f64) -> TextLodWeights {
    if !font_screen_px.is_finite() || font_screen_px >= GREEK_FADE_START_PX {
        return TextLodWeights {
            glyph_alpha: 1.0,
            bar_alpha: 0.0,
        };
    }
    if font_screen_px <= GREEK_FADE_END_PX {
        return TextLodWeights {
            glyph_alpha: 0.0,
            bar_alpha: 1.0,
        };
    }
    let t = ((font_screen_px - GREEK_FADE_END_PX) / (GREEK_FADE_START_PX - GREEK_FADE_END_PX))
        .clamp(0.0, 1.0);
    let smooth = (t * t * (3.0 - 2.0 * t)) as f32;
    TextLodWeights {
        glyph_alpha: smooth,
        bar_alpha: 1.0 - smooth,
    }
}

/// Scale a `LinearRgb` color's alpha by `factor` (clamped to `0..=1`).
#[must_use]
pub(crate) fn scale_linear_alpha(color: LinearRgb, factor: f32) -> LinearRgb {
    LinearRgb {
        r: color.r,
        g: color.g,
        b: color.b,
        a: (color.a * factor.clamp(0.0, 1.0)).clamp(0.0, 1.0),
    }
}

/// Build an energy-conserving greeked pill bar inside `span` (world units) at `zoom`.
#[must_use]
#[expect(clippy::cast_possible_truncation, reason = "GPU SDF rect f32")]
pub(crate) fn greeked_bar_for_span(
    span: Rect,
    zoom: f64,
    emphasized: bool,
    bar_weight: f32,
) -> Option<GreekedBar> {
    if bar_weight <= 1e-4 || zoom <= 0.0 || span.width <= 0.0 || span.height <= 0.0 {
        return None;
    }
    let raw_h = span.height * if emphasized { 0.64 } else { 0.56 };
    let floor_h = MIN_BAR_SCREEN_H_PX / zoom;
    let bar_h = raw_h.max(floor_h);
    let h_energy = ((raw_h * zoom) / MIN_BAR_SCREEN_H_PX).clamp(0.24, 1.0) as f32;

    let floor_w = MIN_BAR_SCREEN_W_PX / zoom;
    let bar_w = span.width.max(floor_w);
    let w_energy = ((span.width * zoom) / MIN_BAR_SCREEN_W_PX).clamp(0.30, 1.0) as f32;

    let cy = span.y + span.height * 0.52;
    let rect = Rect::new(span.x, cy - bar_h * 0.5, bar_w, bar_h);
    let density = if emphasized {
        HEADING_BAR_DENSITY
    } else {
        PROSE_BAR_DENSITY
    };
    Some(GreekedBar {
        rect,
        corner_radius: (bar_h * 0.45) as f32,
        alpha_scale: (density * bar_weight * h_energy * w_energy).clamp(0.0, 1.0),
    })
}

fn tone_for_run(kind: RunKind) -> GreekTone {
    match kind {
        RunKind::Link => GreekTone::Link,
        RunKind::MathFallback => GreekTone::Error,
        _ => GreekTone::Body,
    }
}

fn can_merge_run_into_line(line: &CoalescedGreekLine, run: &LayoutRun, tone: GreekTone) -> bool {
    if line.tone != tone {
        return false;
    }
    let same_row = (run.y - line.span.y).abs() <= line.span.height.max(run.height) * 0.45;
    if !same_row {
        return false;
    }
    let line_right = line.span.x + line.span.width;
    let run_right = run.x + run.width;
    let gap = if run.x >= line_right {
        run.x - line_right
    } else if line.span.x >= run_right {
        line.span.x - run_right
    } else {
        0.0
    };
    gap <= line.font_size.max(run.font_size) * 1.4
}

/// Coalesce positioned `CardLayout` runs that need greeking at `zoom` into one bar per visual line.
#[must_use]
pub(crate) fn collect_card_greek_lines(runs: &[LayoutRun], zoom: f64) -> Vec<CoalescedGreekLine> {
    let mut lines: Vec<CoalescedGreekLine> = Vec::new();
    for run in runs {
        if run.width <= 0.0 || run.height <= 0.0 || run.text.trim().is_empty() {
            continue;
        }
        if run.font_size * zoom >= GREEK_FADE_START_PX {
            continue;
        }
        let tone = tone_for_run(run.kind);
        let emphasized = run.kind == RunKind::Heading || run.bold;
        if let Some(last) = lines.last_mut()
            && can_merge_run_into_line(last, run, tone)
        {
            let x0 = last.span.x.min(run.x);
            let y0 = last.span.y.min(run.y);
            let x1 = (last.span.x + last.span.width).max(run.x + run.width);
            let y1 = (last.span.y + last.span.height).max(run.y + run.height);
            last.span = Rect::new(x0, y0, x1 - x0, y1 - y0);
            last.font_size = last.font_size.max(run.font_size);
            last.emphasized |= emphasized;
            continue;
        }
        lines.push(CoalescedGreekLine {
            span: Rect::new(run.x, run.y, run.width, run.height),
            font_size: run.font_size,
            emphasized,
            tone,
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_run(x: f64, y: f64, w: f64, size: f64, kind: RunKind) -> LayoutRun {
        LayoutRun {
            x,
            y,
            width: w,
            height: size,
            font_size: size,
            bold: false,
            italic: false,
            kind,
            text: "word".into(),
            byte_start: 0,
            byte_end: 4,
        }
    }

    #[test]
    fn text_lod_weights_cross_fade_monotonically_without_pop() {
        let full = text_lod_weights(4.0);
        assert!((full.glyph_alpha - 1.0).abs() < 1e-6);
        assert!(full.bar_alpha.abs() < 1e-6);

        let mid = text_lod_weights(2.5);
        assert!((mid.glyph_alpha - 0.5).abs() < 1e-4);
        assert!((mid.bar_alpha - 0.5).abs() < 1e-4);

        let micro = text_lod_weights(1.0);
        assert!(micro.glyph_alpha.abs() < 1e-6);
        assert!((micro.bar_alpha - 1.0).abs() < 1e-6);
    }

    #[test]
    fn greeked_bar_preserves_minimum_screen_size_with_energy_attenuation() {
        let bar = greeked_bar_for_span(Rect::new(10.0, 20.0, 120.0, 14.0), 0.05, false, 1.0)
            .expect("micro zoom bar should be emitted");
        assert!(bar.rect.height * 0.05 >= MIN_BAR_SCREEN_H_PX - 1e-6);
        assert!(bar.alpha_scale > 0.08 && bar.alpha_scale < PROSE_BAR_DENSITY);
    }

    #[test]
    fn coalesces_adjacent_runs_on_same_line_and_splits_newlines_or_tones() {
        let runs = vec![
            sample_run(0.0, 0.0, 40.0, 14.0, RunKind::Prose),
            sample_run(44.0, 0.0, 50.0, 14.0, RunKind::Prose),
            sample_run(98.0, 0.0, 30.0, 14.0, RunKind::Link),
            sample_run(0.0, 20.0, 80.0, 14.0, RunKind::Prose),
        ];
        let lines = collect_card_greek_lines(&runs, 0.1);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].span, Rect::new(0.0, 0.0, 94.0, 14.0));
        assert_eq!(lines[1].tone, GreekTone::Link);
        assert_eq!(lines[2].span, Rect::new(0.0, 20.0, 80.0, 14.0));
    }
}
