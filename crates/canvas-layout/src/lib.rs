//! Portable Markdown + LaTeX layout engine (`pulldown-cmark` + pure-Rust `BuiltInMathLayouter`).
//! Deterministic across Linux server, Web WASM, and iPad Swift/Metal — zero layout backflow.

mod markdown;
mod math;
mod metrics;

pub use markdown::{
    CardLayout, LayoutPill, LayoutRule, LayoutRun, RunKind, SourceGlyphBox, layout_card_markdown,
    layout_card_styled, layout_card_styled_with_math, layout_card_with_math,
};
pub use math::{BuiltInMathLayouter, MathLayout, MathLayouter, MathRule, MathRun};
pub use metrics::{
    TARGET_X_HEIGHT, baseline_from_top, baseline_from_top_for_font, optical_font_size,
    resolve_run_voice, voice_cap_height, voice_scale, voice_vertical_metrics, voice_x_height,
};

/// Convenience alias kept for callers expecting plain-text layout.
#[must_use]
pub fn layout_card_plain(markdown: &str, max_width: f64) -> CardLayout {
    layout_card_markdown(markdown, max_width)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lays_out_markdown_headings_lists_code_and_latex_with_spoken_math() {
        let md = "# Energy\n\nEinstein wrote $E = mc^2$ and:\n\n$$\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$\n\n- `fast`";
        let layout = layout_card_markdown(md, 320.0);

        assert_eq!(layout.heading_level, Some(1));
        assert!(
            layout
                .runs
                .iter()
                .any(|r| r.kind == RunKind::Heading && r.text == "Energy")
        );
        assert!(
            layout
                .runs
                .iter()
                .any(|r| r.kind == RunKind::Code && r.text == "fast")
        );
        assert!(layout.runs.iter().any(|r| r.kind == RunKind::Math));
        // Fraction bar + sqrt overbar must both emit vector rules.
        assert!(layout.rules.len() >= 2);
        assert!(layout.spoken_text.contains("c squared"));
        assert!(layout.spoken_text.contains("fraction"));
        assert!(layout.spoken_text.contains("square root"));
        assert!(
            layout
                .math_ml
                .as_deref()
                .is_some_and(|m| m.contains("<mfrac>"))
        );
    }

    #[test]
    fn malformed_and_half_typed_latex_degrades_to_fallback_pill_without_panicking() {
        let md = "Half typed $\\frac{x";
        let layout = layout_card_markdown(md, 260.0);
        assert!(layout.runs.iter().any(|r| r.kind == RunKind::MathFallback));
        assert!(layout.pills.iter().any(|p| p.is_error));
    }

    #[test]
    fn hit_test_maps_local_click_to_exact_utf16_offset() {
        let md = "Hello world";
        let layout = layout_card_markdown(md, 300.0);
        let world_box = layout
            .glyph_boxes
            .iter()
            .find(|b| md.get(b.byte_start..b.byte_end) == Some("world"))
            .unwrap();
        let caret = layout.hit_test_utf16(md, world_box.rect.x + 1.0, world_box.rect.y + 4.0);
        assert_eq!(caret, 6);
    }

    #[test]
    fn prose_and_inline_math_never_overlap_and_share_baseline() {
        let md = "# Card 17\n\nWrite Markdown or $E = mc^2$ !";
        let layout = layout_card_markdown(md, 360.0);

        let prose_run = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Prose && r.text.contains("Markdown"))
            .unwrap();
        let math_e = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Math && r.text == "E")
            .unwrap();
        let math_m = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Math && r.text == "m")
            .unwrap();
        let math_c = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Math && r.text == "c")
            .unwrap();
        let math_2 = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Math && r.text == "2")
            .unwrap();
        let bang = layout
            .runs
            .iter()
            .find(|r| r.kind == RunKind::Prose && r.text == "!")
            .unwrap();

        // Contiguous prose words coalesce on the line so words cannot collide.
        assert_eq!(prose_run.text, "Write Markdown or");
        // Strictly monotonic non-overlapping x coordinates across prose + math + punctuation.
        assert!(prose_run.x + prose_run.width < math_e.x);
        assert!(math_m.x + math_m.width <= math_c.x + 0.01);
        assert!(math_c.x + math_c.width <= math_2.x + 0.01);
        assert!(math_2.x + math_2.width < bang.x);

        // Prose, inline math base glyphs, and trailing punctuation share one exact baseline.
        let prose_base =
            prose_run.y + metrics::baseline_from_top(RunKind::Prose, prose_run.font_size);
        let energy_base = math_e.y + metrics::baseline_from_top(RunKind::Math, math_e.font_size);
        let mass_base = math_m.y + metrics::baseline_from_top(RunKind::Math, math_m.font_size);
        let speed_base = math_c.y + metrics::baseline_from_top(RunKind::Math, math_c.font_size);
        let bang_base = bang.y + metrics::baseline_from_top(RunKind::Prose, bang.font_size);

        assert!((prose_base - energy_base).abs() < 0.05);
        assert!((energy_base - mass_base).abs() < 0.05);
        assert!((mass_base - speed_base).abs() < 0.05);
        assert!((prose_base - bang_base).abs() < 0.05);

        // Superscript `2` sits above `c`'s baseline, tightly coupled to `c`.
        let sup_base = math_2.y + metrics::baseline_from_top(RunKind::Math, math_2.font_size);
        assert!(sup_base < speed_base - 3.0);
        assert!(sup_base > speed_base - 10.0);
    }

    #[test]
    fn supports_multiline_display_blocks_aligned_equations_cases_and_matrices() {
        let md = "$$\n\\begin{aligned}\na &= b + c \\\\\nx + y &= z\n\\end{aligned}\n$$\n\n$$\nE = mc^2 \\\\\nF = ma\n$$\n\n$$\n\\begin{cases}\nx & \\text{if } x \\ge 0 \\\\\n-x & \\text{otherwise}\n\\end{cases}\n$$";
        let layout = layout_card_markdown(md, 380.0);

        // Zero fallback error pills across all three multiline display blocks.
        assert!(!layout.pills.iter().any(|p| p.is_error));
        assert!(!layout.runs.iter().any(|r| r.kind == RunKind::MathFallback));

        // Both `=` signs in `\begin{aligned}` align vertically on the exact same x column,
        // and the second row sits cleanly below the first.
        let equals: Vec<&LayoutRun> = layout
            .runs
            .iter()
            .filter(|r| r.kind == RunKind::Math && r.text == "=")
            .collect();
        assert!(equals.len() >= 4);
        let first_eq = equals.first().unwrap();
        let second_eq = equals.get(1).unwrap();
        assert!((first_eq.x - second_eq.x).abs() < 0.05);
        assert!(second_eq.y > first_eq.y + 15.0);

        // `\text{if }` preserves upright text and `<mtable>` MathML is emitted.
        assert!(
            layout
                .runs
                .iter()
                .any(|r| r.kind == RunKind::Math && !r.italic && r.text == "if ")
        );
        assert!(
            layout
                .math_ml
                .as_deref()
                .is_some_and(|m| m.contains("<mtable>") && m.contains("<mtr>"))
        );
    }

    #[test]
    fn narrow_card_wraps_to_min_card_width_and_expands_for_unbreakable_words() {
        let md = "# Card 18\n\nWrite Markdown or $E = mc^2$";
        let at_70 = layout_card_markdown(md, 70.0);
        let at_120 = layout_card_markdown(md, 120.0);
        // Requests narrower than Card min width (120) must lay out using the full 120px interior.
        assert!((at_70.size_width - 120.0).abs() < 1e-6);
        assert!((at_70.size_height - at_120.size_height).abs() < 1e-6);

        // Unbreakable long word expands `size_width` so content never overflows the card border.
        let wide = layout_card_markdown("Supercalifragilisticexpialidocious", 120.0);
        let max_run_right = wide
            .runs
            .iter()
            .map(|r| r.x + r.width)
            .fold(0.0_f64, f64::max);
        assert!(wide.size_width >= max_run_right + 16.0 - 1e-6);
    }

    #[test]
    fn loose_text_bounds_hug_single_line_and_multiline_without_trailing_gap() {
        use canvas_schema::{CardStyle, TextFont, TextSizing};

        let style = CardStyle::loose(TextSizing::AutoWidth);
        let single = layout_card_styled("Hello world", 300.0, &style);
        let run = single.runs.first().unwrap();
        assert!((run.x - 2.0).abs() < 1e-6);
        assert!((single.size_width - (run.x + run.width + 2.0)).abs() < 1e-6);
        // Single 16px line hugs typographic line height (~21.6px) with zero trailing paragraph gap.
        assert!(single.size_height > 20.0 && single.size_height < 23.0);

        // Single narrow character hugs tightly instead of padding out to 24px.
        let narrow = layout_card_styled("i", 300.0, &style);
        assert!(narrow.size_width < 12.0);

        // Multi-line AutoWidth stacks cleanly at exact line pitch with no extra bottom gap.
        let two_lines = layout_card_styled("Line one\nLine two", 300.0, &style);
        assert!((two_lines.size_height - single.size_height * 2.0).abs() < 1e-4);

        // Two paragraphs keep the 8px gap BETWEEN paragraphs, with zero gap after the last one.
        let two_paras = layout_card_styled("Para 1\n\nPara 2", 300.0, &style);
        assert!((two_paras.size_height - (single.size_height * 2.0 + 8.0)).abs() < 1e-4);

        // Sketch (Comic Relief) uses its real OpenType table instead of overestimating widths.
        let mut sketch = style;
        sketch.font = TextFont::Sketch;
        let comic = layout_card_styled("moonlight", 300.0, &sketch);
        let comic_run = comic.runs.first().unwrap();
        assert!(comic_run.width < 80.0);
        assert!((comic.size_width - (comic_run.x + comic_run.width + 2.0)).abs() < 1e-6);
    }

    #[test]
    fn framed_card_preserves_interior_padding_without_trailing_paragraph_gap() {
        let single = layout_card_markdown("One line", 240.0);
        let run = single.runs.first().unwrap();
        assert!((run.x - 16.0).abs() < 1e-6);
        assert!(single.size_height >= 52.0);

        let multi = layout_card_markdown("# Title\n\nLine 1\n\nLine 2\n\nLine 3", 240.0);
        let last_run = multi.runs.last().unwrap();
        // Bottom margin below last line should reflect symmetric 14px card padding, not 14+8px.
        let below_last = multi.size_height - (last_run.y + last_run.height);
        assert!((14.0..20.0).contains(&below_last));
    }

    fn run_baseline(
        layout: &CardLayout,
        kind: RunKind,
        text: &str,
        voice: canvas_schema::TextFont,
    ) -> f64 {
        let run = layout
            .runs
            .iter()
            .find(|r| r.kind == kind && r.text == text)
            .unwrap();
        run.y + metrics::baseline_from_top_for_font(run.kind, voice, run.font_size)
    }

    #[test]
    fn mixed_prose_code_math_and_headings_share_exact_baselines_across_all_five_voices() {
        use canvas_schema::{CardStyle, TextFont, TextSizing};

        let voices = [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ];

        for voice in voices {
            let mut style = CardStyle::loose(TextSizing::AutoWidth);
            style.font = voice;
            style.base_font_size = 18.0;

            let md = "# Title `fn` $x$\n\nBody `code` $E = mc^2$ end";
            let layout = layout_card_styled(md, 600.0, &style);

            // Heading line: heading text, inline code, and inline math share one baseline.
            let title_y = run_baseline(&layout, RunKind::Heading, "Title", voice);
            let fn_code_y = run_baseline(&layout, RunKind::Code, "fn", voice);
            let math_x_y = run_baseline(&layout, RunKind::Math, "x", voice);
            assert!((title_y - fn_code_y).abs() < 1e-4, "{voice:?}");
            assert!((title_y - math_x_y).abs() < 1e-4, "{voice:?}");

            // Body line: prose, inline code, inline math, and trailing prose share one baseline.
            let body_y = run_baseline(&layout, RunKind::Prose, "Body", voice);
            let code_y = run_baseline(&layout, RunKind::Code, "code", voice);
            let energy_y = run_baseline(&layout, RunKind::Math, "E", voice);
            let tail_y = run_baseline(&layout, RunKind::Prose, "end", voice);
            assert!((body_y - code_y).abs() < 1e-4, "{voice:?}");
            assert!((body_y - energy_y).abs() < 1e-4, "{voice:?}");
            assert!((body_y - tail_y).abs() < 1e-4, "{voice:?}");

            // Multi-line pitch is an exact voice-invariant 1.4em so edit & at-rest never drift.
            let multi = layout_card_styled("Line one\nLine two", 600.0, &style);
            let first_line = multi.runs.first().unwrap();
            let second_line = multi.runs.get(1).unwrap();
            assert!(
                ((second_line.y - first_line.y) - style.base_font_size * 1.4).abs() < 1e-4,
                "{voice:?}"
            );
        }
    }

    fn assert_voice_normalized(voice: canvas_schema::TextFont) {
        let x_h = voice_x_height(voice);
        let cap_h = voice_cap_height(voice);
        let scale = voice_scale(voice);
        let (asc, desc) = voice_vertical_metrics(voice);

        // Every voice resolves to identical effective x-height 0.52.
        assert!((scale * x_h - TARGET_X_HEIGHT).abs() < 1e-12, "{voice:?}");
        assert!(
            (optical_font_size(voice, 16.0) * x_h - 16.0 * TARGET_X_HEIGHT).abs() < 1e-12,
            "{voice:?}"
        );
        // Cap height sits above x-height and normalizes into a tight visual band.
        assert!(cap_h > x_h, "{voice:?}");
        let norm_cap = cap_h * scale;
        assert!((0.68..0.75).contains(&norm_cap), "{voice:?}: {norm_cap}");
        // Scaled natural line height stays strictly below 1.40em so every voice has positive headroom.
        let scaled_natural_lh = (asc + desc) * scale;
        assert!(
            scaled_natural_lh < 1.40,
            "{voice:?}: scaled natural line height {scaled_natural_lh} >= 1.40"
        );
    }

    #[test]
    fn all_five_voices_normalize_to_052_x_height_within_line_pitch() {
        use canvas_schema::TextFont;

        assert!((TARGET_X_HEIGHT - 0.52).abs() < 1e-12);
        for voice in [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ] {
            assert_voice_normalized(voice);
        }
    }

    #[test]
    fn voice_scales_order_monotonically_from_serif_down_to_rounded() {
        use canvas_schema::TextFont;

        // Smaller native x-heights scale up (> 1.0); taller native x-heights scale down (< 1.0).
        assert!(voice_scale(TextFont::Serif) > voice_scale(TextFont::Sans));
        assert!(voice_scale(TextFont::Sans) > voice_scale(TextFont::Mono));
        assert!(voice_scale(TextFont::Mono) > 1.0);
        assert!(voice_scale(TextFont::Sketch) < 1.0);
        assert!(voice_scale(TextFont::Rounded) < voice_scale(TextFont::Sketch));
    }
}
