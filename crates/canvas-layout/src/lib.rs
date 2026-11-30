//! Portable Markdown + LaTeX layout engine (`pulldown-cmark` + pure-Rust `BuiltInMathLayouter`).
//! Deterministic across Linux server, Web WASM, and iPad Swift/Metal — zero layout backflow.

mod markdown;
mod math;
mod metrics;
mod parley_shaper;
mod ratex_adapter;

pub use markdown::{
    CardLayout, LayoutPill, LayoutRule, LayoutRun, RunKind, SourceGlyphBox, layout_card_markdown,
    layout_card_styled, layout_card_styled_with_context, layout_card_styled_with_math,
    layout_card_with_math,
};
pub use math::{
    BuiltInMathLayouter, MathGlyphItem, MathLayout, MathLayouter, MathPathItem, MathRectItem,
    MathRule, MathRun, MathStrokeSegment,
};
pub use metrics::{
    TARGET_X_HEIGHT, baseline_from_top, baseline_from_top_for_font, optical_font_size,
    resolve_run_voice, voice_cap_height, voice_scale, voice_vertical_metrics, voice_x_height,
};
pub use parley_shaper::{
    FALLBACK_SCRIPT_ARABIC, FALLBACK_SCRIPT_CJK, FALLBACK_SCRIPT_DEVANAGARI, FALLBACK_SCRIPT_EMOJI,
    FALLBACK_SCRIPT_HEBREW, FALLBACK_SCRIPT_OTHER_NON_LATIN, FALLBACK_SCRIPT_THAI, FontBlobMap,
    ParleyShaper, ShapedGlyph, detect_font_script_mask, is_math_font_key, native_fallback_blobs,
    needed_scripts_in_parley_layout, register_fallback_blob_into, script_mask_for_char,
    strip_ttf_suffix, voice_family_name, voice_font_override,
};
pub use ratex_adapter::RatexMathLayouter;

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
        let layout = layout_card_with_math(md, 380.0, &BuiltInMathLayouter);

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

    fn load_bundled_parley_shaper() -> ParleyShaper {
        let mut shaper = ParleyShaper::new();
        let fonts_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("assets")
            .join("fonts");
        let mut entries: Vec<_> = std::fs::read_dir(&fonts_dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("ttf"))
            })
            .collect();
        entries.sort();
        assert_eq!(entries.len(), 34, "expected 14 voice + 20 KaTeX .ttf fonts");
        for path in entries {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap();
            let bytes = std::fs::read(&path).unwrap();
            let blob = parley::fontique::Blob::from(bytes);
            let registered = shaper.register_voice_blob(stem, blob);
            assert_eq!(registered, !is_math_font_key(stem), "{stem}");
        }
        shaper
    }

    #[test]
    fn parley_shaper_loads_all_five_voices_and_shapes_markdown_with_focus_swap_bounds() {
        use canvas_schema::{CardStyle, TextFont, TextSizing};

        let mut shaper = load_bundled_parley_shaper();
        let voices = [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ];

        for voice in voices {
            assert!(shaper.has_voice(voice), "missing voice {voice:?}");
            let mut style = CardStyle::loose(TextSizing::AutoHeight);
            style.font = voice;
            style.base_font_size = 16.0;

            let md = "# Heading\n\nBody **bold** *italic* `code` and $E = mc^2$ wrapping across lines cleanly.";
            let laid = layout_card_styled_with_context(
                md,
                220.0,
                &style,
                Some(&mut shaper),
                &RatexMathLayouter,
            );
            assert!(!laid.shaped_glyphs.is_empty(), "{voice:?} shaped glyphs");
            assert!(
                laid.shaped_glyphs.iter().all(|g| g.glyph_id > 0),
                "{voice:?} must not emit .notdef glyphs for ASCII"
            );
            assert!(!laid.math_glyphs.is_empty(), "{voice:?} math glyphs");
            assert!(laid.size_height > 60.0, "{voice:?} wrapped height");
            assert!(
                laid.runs
                    .iter()
                    .any(|r| r.kind == RunKind::Code && r.text == "code")
            );

            // Multi-line pitch matches 1.4em nominal (Focus-Swap zero-jump).
            let multi = layout_card_styled_with_context(
                "Line one\nLine two",
                300.0,
                &CardStyle {
                    sizing: TextSizing::AutoWidth,
                    ..style
                },
                Some(&mut shaper),
                &RatexMathLayouter,
            );
            let l1 = multi.runs.first().unwrap();
            let l2 = multi.runs.get(1).unwrap();
            assert!(
                ((l2.y - l1.y) - style.base_font_size * 1.4).abs() < 0.05,
                "{voice:?} line pitch drift: {} vs {}",
                l2.y - l1.y,
                style.base_font_size * 1.4
            );

            // Caret hit-test maps into shaped words.
            let target = "Line two";
            let b = multi
                .glyph_boxes
                .iter()
                .find(|gb| "Line one\nLine two".get(gb.byte_start..gb.byte_end) == Some("two"))
                .unwrap();
            let caret = multi.hit_test_utf16("Line one\nLine two", b.rect.x + 1.0, b.rect.y + 4.0);
            assert_eq!(caret, target.len() + "Line one\n".len() - 3);
        }
    }

    #[test]
    fn ratex_adapter_handles_complex_latex_paths_and_math_alphas() {
        let layouter = RatexMathLayouter;

        let quad = layouter.layout_math(r"\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}", true);
        assert!(!quad.is_fallback && !quad.glyphs.is_empty() && quad.rules.len() >= 2);
        assert!(quad.spoken_label.contains("fraction") && quad.math_ml.contains("<mfrac>"));

        let tall_sqrt = layouter.layout_math(
            r"\sqrt{\begin{pmatrix} a \\ b \\ c \\ d \\ e \end{pmatrix}}",
            true,
        );
        assert!(!tall_sqrt.is_fallback && !tall_sqrt.paths.is_empty());

        let mat = layouter.layout_math(
            r"\int_0^\infty \begin{pmatrix} a & b \\ c & d \\ e & f \end{pmatrix} dx",
            true,
        );
        assert!(!mat.is_fallback && !mat.glyphs.is_empty() && !mat.paths.is_empty());

        let alpha = layouter.layout_math("\u{1D400} \u{1D538}", false);
        assert!(!alpha.is_fallback);
        assert!(
            alpha
                .glyphs
                .iter()
                .any(|g| g.char_code == 0x1D400 && g.mapped_char == 'A')
        );
        assert!(
            alpha
                .glyphs
                .iter()
                .any(|g| g.char_code == 0x1D538 && g.mapped_char == 'A')
        );
    }

    #[test]
    fn ratex_adapter_handles_open_strokes_rects_and_malformed_fallback() {
        let layouter = RatexMathLayouter;

        let open_paths =
            layouter.layout_math(r"\oiint \angl{45} \cancel{x} \colorbox{yellow}{y}", true);
        assert!(!open_paths.is_fallback);
        assert!(!open_paths.strokes.is_empty());
        assert!(!open_paths.rects.is_empty());

        let malformed = layouter.layout_math(r"\frac{x", false);
        assert!(malformed.is_fallback && malformed.runs.len() == 1);
        let empty = layouter.layout_math("   ", false);
        assert!(empty.is_fallback);
    }

    fn assert_glyph_boxes_hit_test(laid: &CardLayout, markdown: &str, label: &str) {
        assert!(
            laid.glyph_boxes
                .iter()
                .all(|gb| gb.byte_start < gb.byte_end),
            "{label} emitted zero-length SourceGlyphBox"
        );
        for gb in &laid.glyph_boxes {
            let cx = gb.rect.x + gb.rect.width * 0.5;
            let cy = gb.rect.y + gb.rect.height * 0.5;
            let hit = laid.hit_test_utf16(markdown, cx, cy);
            let u16_s = markdown
                .get(..gb.byte_start)
                .map_or(0, |s| s.encode_utf16().count());
            let u16_e = markdown
                .get(..gb.byte_end)
                .map_or(u16_s, |s| s.encode_utf16().count());
            assert!(
                (u16_s..=u16_e).contains(&hit),
                "{label} hit {hit} outside [{u16_s}, {u16_e}] for {:?}",
                markdown.get(gb.byte_start..gb.byte_end)
            );
        }
    }

    #[test]
    fn parley_shaper_scopes_multiline_soft_breaks_across_all_five_voices() {
        use canvas_schema::{CardStyle, TextFont, TextSizing};

        let mut shaper = load_bundled_parley_shaper();
        let voices = [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ];
        let multiline = "First line wraps cleanly\nSecond line continues here\nThird line finishes";
        for voice in voices {
            let style = CardStyle {
                font: voice,
                sizing: TextSizing::AutoHeight,
                ..CardStyle::default()
            };
            let laid = layout_card_styled_with_context(
                multiline,
                130.0,
                &style,
                Some(&mut shaper),
                &RatexMathLayouter,
            );
            assert_eq!(
                laid.spoken_text,
                "First line wraps cleanly Second line continues here Third line finishes",
                "{voice:?}"
            );
            assert_glyph_boxes_hit_test(&laid, multiline, &format!("{voice:?}"));
        }
    }

    #[test]
    fn parley_shaper_scopes_strikethrough_and_mixed_unicode_without_duplication() {
        use canvas_schema::{CardStyle, TextSizing};

        let mut shaper = load_bundled_parley_shaper();
        let struck = "Hello ~~struck~~ world";
        let struck_laid = layout_card_styled_with_context(
            struck,
            300.0,
            &CardStyle::default(),
            Some(&mut shaper),
            &RatexMathLayouter,
        );
        assert_eq!(struck_laid.spoken_text, "Hello struck world");
        let run_texts: Vec<&str> = struck_laid.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(run_texts, vec!["Hello ", "struck", " world"]);
        assert_glyph_boxes_hit_test(&struck_laid, struck, "struck");

        let mixed = "Alpha café\nBeta 🚀 gamma\nDelta 你好";
        let mixed_laid = layout_card_styled_with_context(
            mixed,
            120.0,
            &CardStyle {
                sizing: TextSizing::AutoHeight,
                ..CardStyle::default()
            },
            Some(&mut shaper),
            &RatexMathLayouter,
        );
        assert_eq!(
            mixed_laid.spoken_text,
            "Alpha café Beta 🚀 gamma Delta 你好"
        );
        assert_glyph_boxes_hit_test(&mixed_laid, mixed, "mixed");
    }

    #[test]
    fn ratex_rejected_commands_emit_error_fallback_pill_and_glyphs() {
        use canvas_schema::CardStyle;

        let layouter = RatexMathLayouter;
        let mut shaper = load_bundled_parley_shaper();

        for bad in [r"\boguscommand", r"\unknowncmd{x}", r"\left(", r"\frac{x"] {
            let laid = layouter.layout_math(bad, false);
            assert!(laid.is_fallback, "{bad} must set is_fallback=true");
            assert_eq!(laid.runs.len(), 1, "{bad} must emit fallback mono run");
            assert!(laid.runs.first().is_some_and(|r| r.is_mono));
            assert!(!laid.spoken_label.is_empty());
            assert!(!laid.math_ml.is_empty());

            let scaled = layouter.layout_math_sized(bad, false, 28.0);
            assert!(scaled.is_fallback);
            assert!(scaled.width > laid.width && scaled.height > laid.height);

            let card_md = format!("Inline ${bad}$ and display:\n\n$${bad}$$");
            let card = layout_card_styled_with_context(
                &card_md,
                320.0,
                &CardStyle::default(),
                Some(&mut shaper),
                &layouter,
            );
            assert!(card.pills.iter().filter(|p| p.is_error).count() >= 2);
            assert!(
                card.runs
                    .iter()
                    .filter(|r| r.kind == RunKind::MathFallback)
                    .count()
                    >= 2
            );
            assert!(
                !card.shaped_glyphs.is_empty(),
                "{bad} must emit pill glyphs"
            );
        }
    }

    #[test]
    fn non_finite_font_sizes_and_max_widths_produce_finite_layouts() {
        use canvas_schema::CardStyle;

        let layouter = RatexMathLayouter;
        let mut shaper = load_bundled_parley_shaper();

        for bad_size in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let math = layouter.layout_math_sized(r"\frac{a}{b}", false, bad_size);
            assert!(math.width.is_finite() && math.height.is_finite() && math.baseline.is_finite());
            let style = CardStyle {
                base_font_size: bad_size,
                ..CardStyle::default()
            };
            let card = layout_card_styled_with_context(
                "Hello $x^2$",
                bad_size,
                &style,
                Some(&mut shaper),
                &layouter,
            );
            assert!(card.size_width.is_finite() && card.size_height.is_finite());
            assert!(
                card.runs
                    .iter()
                    .all(|r| r.x.is_finite() && r.y.is_finite() && r.width.is_finite())
            );
        }
    }

    #[test]
    fn ratex_maps_representative_smp_math_alphanumerics_to_bmp_katex_glyphs() {
        let layouter = RatexMathLayouter;
        let samples = [
            0x1D4D0_u32, // Bold Script A
            0x1D6A8_u32, // Bold Greek Alpha
            0x1D6C2_u32, // Bold Greek alpha
            0x1D6FC_u32, // Italic Greek alpha
            0x1D7D8_u32, // Double-struck 0
        ];
        for cp in samples {
            let ch = char::from_u32(cp).unwrap();
            let laid = layouter.layout_math(&ch.to_string(), false);
            assert!(!laid.is_fallback, "U+{cp:X} fell back");
            assert!(
                laid.glyphs
                    .iter()
                    .any(|g| g.char_code == cp && u32::from(g.mapped_char) < 0x1D400),
                "U+{cp:X} remained unmapped: {:?}",
                laid.glyphs
            );
        }
    }

    fn assert_disjoint_glyph_boxes(laid: &CardLayout, source: &str) {
        assert!(laid.size_width.is_finite() && laid.size_height.is_finite());
        assert!(laid.runs.iter().all(|r| {
            r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()
        }));
        assert!(laid.glyph_boxes.iter().all(|gb| {
            gb.rect.x.is_finite()
                && gb.rect.y.is_finite()
                && gb.rect.width.is_finite()
                && gb.rect.height.is_finite()
        }));
        for (i, a) in laid.glyph_boxes.iter().enumerate() {
            assert!(
                a.byte_start < a.byte_end,
                "invalid box range {}..{}",
                a.byte_start,
                a.byte_end
            );
            assert!(source.get(a.byte_start..a.byte_end).is_some());
            for b in laid.glyph_boxes.iter().skip(i + 1) {
                assert!(
                    a.byte_end <= b.byte_start || b.byte_end <= a.byte_start,
                    "overlapping SourceGlyphBox ranges: {:?} and {:?}",
                    a.byte_start..a.byte_end,
                    b.byte_start..b.byte_end
                );
            }
        }
    }

    #[test]
    fn parley_shaper_rtl_prose_emits_disjoint_word_boxes_and_non_duplicated_spoken_text() {
        use canvas_schema::{CardStyle, TextSizing};
        use std::collections::HashSet;

        let mut shaper = load_bundled_parley_shaper();
        let rtl = "مرحبا بكم في عالم الرياضيات";
        let expected_words: Vec<&str> = rtl.split_whitespace().collect();

        for (width, sizing) in [
            (180.0, TextSizing::AutoHeight),
            (360.0, TextSizing::AutoHeight),
            (360.0, TextSizing::AutoWidth),
        ] {
            let style = CardStyle {
                sizing,
                ..CardStyle::default()
            };
            let laid = layout_card_styled_with_context(
                rtl,
                width,
                &style,
                Some(&mut shaper),
                &RatexMathLayouter,
            );
            assert_eq!(laid.glyph_boxes.len(), expected_words.len());
            assert_disjoint_glyph_boxes(&laid, rtl);

            let spoken_words: Vec<&str> = laid.spoken_text.split_whitespace().collect();
            let unique_words: HashSet<&str> = spoken_words.iter().copied().collect();
            assert_eq!(
                spoken_words.len(),
                unique_words.len(),
                "duplicated words in spoken_text: {:?}",
                laid.spoken_text
            );
            assert_eq!(laid.spoken_text, rtl);
            assert_glyph_boxes_hit_test(&laid, rtl, "rtl");
        }
    }

    #[test]
    fn parley_shaper_rtl_word_edges_hit_test_logical_end_on_left_and_start_on_right() {
        use canvas_schema::{CardStyle, TextFont, TextSizing};

        let mut shaper = load_bundled_parley_shaper();
        let rtl = "مرحبا بكم في عالم الرياضيات";
        let voices = [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ];

        for voice in voices {
            let style = CardStyle {
                font: voice,
                sizing: TextSizing::AutoHeight,
                ..CardStyle::default()
            };
            let laid = layout_card_styled_with_context(
                rtl,
                360.0,
                &style,
                Some(&mut shaper),
                &RatexMathLayouter,
            );
            let target = "الرياضيات";
            let gb = laid
                .glyph_boxes
                .iter()
                .find(|b| rtl.get(b.byte_start..b.byte_end) == Some(target))
                .unwrap();
            assert!(gb.is_rtl, "{voice:?} expected is_rtl=true for {target}");

            let u16_s = rtl
                .get(..gb.byte_start)
                .map_or(0, |s| s.encode_utf16().count());
            let u16_e = rtl
                .get(..gb.byte_end)
                .map_or(u16_s, |s| s.encode_utf16().count());
            assert_eq!((u16_s, u16_e), (18, 27));

            let cy = gb.rect.y + gb.rect.height * 0.5;
            let left_hit = laid.hit_test_utf16(rtl, gb.rect.x + 0.5, cy);
            let right_hit = laid.hit_test_utf16(rtl, gb.rect.x + gb.rect.width - 0.5, cy);
            assert!(
                left_hit > right_hit,
                "{voice:?}: RTL left_hit={left_hit} should be > right_hit={right_hit}"
            );
            assert!(
                (26..=27).contains(&left_hit),
                "{voice:?}: expected left_hit near 27, got {left_hit}"
            );
            assert!(
                (18..=19).contains(&right_hit),
                "{voice:?}: expected right_hit near 18, got {right_hit}"
            );
        }

        // Mixed BiDi: RTL words get is_rtl=true and LTR words get is_rtl=false.
        let mixed_bidi = "مرحبا world عالم";
        let mixed_laid = layout_card_styled_with_context(
            mixed_bidi,
            360.0,
            &CardStyle::default(),
            Some(&mut shaper),
            &RatexMathLayouter,
        );
        let world_box = mixed_laid
            .glyph_boxes
            .iter()
            .find(|b| mixed_bidi.get(b.byte_start..b.byte_end) == Some("world"))
            .unwrap();
        assert!(!world_box.is_rtl);
        let w_cy = world_box.rect.y + world_box.rect.height * 0.5;
        assert!(
            mixed_laid.hit_test_utf16(mixed_bidi, world_box.rect.x + 0.5, w_cy)
                < mixed_laid.hit_test_utf16(
                    mixed_bidi,
                    world_box.rect.x + world_box.rect.width - 0.5,
                    w_cy,
                )
        );
    }

    fn assert_escaped_voice_cases(
        shaper: &mut ParleyShaper,
        voice: canvas_schema::TextFont,
        width: f64,
    ) {
        use canvas_schema::{CardStyle, TextSizing};

        let escaped_rtl = r"\* \& \_ مرحبا بكم";
        let escaped_amp = r"foo \& bar";
        let entity_amp = "foo &amp; bar";
        let tight_escaped_rtl = r"\*\&\_مرحبا";
        let currency_escaped_rtl = r"\$5 \* مرحبا";
        let style = CardStyle {
            font: voice,
            sizing: TextSizing::AutoHeight,
            ..CardStyle::default()
        };

        let rtl_laid = layout_card_styled_with_context(
            escaped_rtl,
            width,
            &style,
            Some(shaper),
            &RatexMathLayouter,
        );
        assert_disjoint_glyph_boxes(&rtl_laid, escaped_rtl);
        assert_eq!(rtl_laid.spoken_text, "* & _ مرحبا بكم", "{voice:?}");
        let rtl_slices: Vec<&str> = rtl_laid
            .glyph_boxes
            .iter()
            .filter_map(|gb| escaped_rtl.get(gb.byte_start..gb.byte_end))
            .collect();
        assert!(
            rtl_slices.contains(&"مرحبا") && rtl_slices.contains(&"بكم"),
            "{voice:?} width={width}: missing Arabic slices in {rtl_slices:?}"
        );
        assert_glyph_boxes_hit_test(&rtl_laid, escaped_rtl, &format!("{voice:?}"));

        for extra in [tight_escaped_rtl, currency_escaped_rtl] {
            let extra_laid = layout_card_styled_with_context(
                extra,
                width,
                &style,
                Some(shaper),
                &RatexMathLayouter,
            );
            assert_disjoint_glyph_boxes(&extra_laid, extra);
            assert_glyph_boxes_hit_test(&extra_laid, extra, &format!("{voice:?}"));
        }

        let amp_laid = layout_card_styled_with_context(
            escaped_amp,
            width,
            &style,
            Some(shaper),
            &RatexMathLayouter,
        );
        assert_disjoint_glyph_boxes(&amp_laid, escaped_amp);
        assert_eq!(amp_laid.spoken_text, "foo & bar", "{voice:?}");
        let amp_slices: Vec<&str> = amp_laid
            .glyph_boxes
            .iter()
            .filter_map(|gb| escaped_amp.get(gb.byte_start..gb.byte_end))
            .collect();
        assert_eq!(amp_slices, vec!["foo", "&", "bar"], "{voice:?}");

        let ent_laid = layout_card_styled_with_context(
            entity_amp,
            width,
            &style,
            Some(shaper),
            &RatexMathLayouter,
        );
        assert_disjoint_glyph_boxes(&ent_laid, entity_amp);
        let ent_slices: Vec<&str> = ent_laid
            .glyph_boxes
            .iter()
            .filter_map(|gb| entity_amp.get(gb.byte_start..gb.byte_end))
            .collect();
        assert_eq!(ent_slices, vec!["foo", "&amp;", "bar"], "{voice:?}");
    }

    #[test]
    fn parley_shaper_escaped_markdown_preserves_utf8_and_exact_slices() {
        use canvas_schema::TextFont;

        let mut shaper = load_bundled_parley_shaper();
        let voices = [
            TextFont::Sans,
            TextFont::Serif,
            TextFont::Mono,
            TextFont::Sketch,
            TextFont::Rounded,
        ];
        for voice in voices {
            for width in [130.0, 360.0] {
                assert_escaped_voice_cases(&mut shaper, voice, width);
            }
        }

        let escaped_rtl = r"\* \& \_ مرحبا بكم";
        let fallback_laid = layout_card_markdown(escaped_rtl, 130.0);
        assert_disjoint_glyph_boxes(&fallback_laid, escaped_rtl);
        let fallback_slices: Vec<&str> = fallback_laid
            .glyph_boxes
            .iter()
            .filter_map(|gb| escaped_rtl.get(gb.byte_start..gb.byte_end))
            .collect();
        assert!(fallback_slices.contains(&"مرحبا") && fallback_slices.contains(&"بكم"));
    }

    #[test]
    fn parley_shaper_center_and_right_alignment_shift_runs_and_glyphs_rightward() {
        use canvas_schema::{CardStyle, TextAlign, TextSizing};

        let mut shaper = load_bundled_parley_shaper();
        let layout_for = |shaper: &mut ParleyShaper, align: TextAlign| {
            let style = CardStyle {
                align,
                sizing: TextSizing::AutoHeight,
                ..CardStyle::default()
            };
            layout_card_styled_with_context(
                "AlignMe",
                300.0,
                &style,
                Some(shaper),
                &RatexMathLayouter,
            )
        };

        let left = layout_for(&mut shaper, TextAlign::Left);
        let center = layout_for(&mut shaper, TextAlign::Center);
        let right = layout_for(&mut shaper, TextAlign::Right);

        let left_run = left.runs.first().unwrap();
        let center_run = center.runs.first().unwrap();
        let right_run = right.runs.first().unwrap();

        assert!(
            center_run.x > left_run.x + 20.0,
            "center run x ({}) did not shift right vs left ({})",
            center_run.x,
            left_run.x
        );
        assert!(
            right_run.x > center_run.x + 20.0,
            "right run x ({}) did not shift right vs center ({})",
            right_run.x,
            center_run.x
        );

        let left_glyph_x = left.shaped_glyphs.first().unwrap().x;
        let center_glyph_x = center.shaped_glyphs.first().unwrap().x;
        let right_glyph_x = right.shaped_glyphs.first().unwrap().x;

        assert!(center_glyph_x > left_glyph_x + 20.0);
        assert!(right_glyph_x > center_glyph_x + 20.0);
    }

    #[test]
    fn escaped_dollar_signs_stay_prose_while_escaped_backslash_before_dollar_enters_math() {
        use canvas_schema::CardStyle;

        let mut shaper = load_bundled_parley_shaper();
        let currency = r"Cost is \$100 and \$200";
        for laid in [
            layout_card_markdown(currency, 360.0),
            layout_card_styled_with_context(
                currency,
                360.0,
                &CardStyle::default(),
                Some(&mut shaper),
                &RatexMathLayouter,
            ),
        ] {
            assert!(
                !laid
                    .runs
                    .iter()
                    .any(|r| matches!(r.kind, RunKind::Math | RunKind::MathFallback)),
                "escaped currency should not trigger math mode: {:?}",
                laid.runs
            );
            assert_eq!(laid.spoken_text, "Cost is $100 and $200");
        }

        let math_after_backslash = r"\\$x^2$";
        for laid in [
            layout_card_markdown(math_after_backslash, 360.0),
            layout_card_styled_with_context(
                math_after_backslash,
                360.0,
                &CardStyle::default(),
                Some(&mut shaper),
                &RatexMathLayouter,
            ),
        ] {
            assert!(
                laid.runs.iter().any(|r| r.kind == RunKind::Math),
                "unescaped $ after escaped backslash should still parse math: {:?}",
                laid.runs
            );
        }
    }
}
