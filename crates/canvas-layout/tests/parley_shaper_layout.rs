mod common;
use canvas_layout::*;
use common::{assert_glyph_boxes_hit_test, load_bundled_parley_shaper};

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
fn parley_shaper_preserves_one_to_one_source_line_vertical_rhythm_across_blocks() {
    use canvas_schema::{CardStyle, TextFont, TextSizing};

    let mut shaper = load_bundled_parley_shaper();
    let style = CardStyle {
        font: TextFont::Sans,
        base_font_size: 16.0,
        sizing: TextSizing::AutoHeight,
        ..CardStyle::loose(TextSizing::AutoHeight)
    };
    let line_h = 16.0 * PROSE_LINE_HEIGHT_EM;
    let h1_h = 16.0 * heading_scale(1) * PROSE_LINE_HEIGHT_EM;
    let mut height_of = |md: &str| {
        layout_card_styled_with_context(md, 300.0, &style, Some(&mut shaper), &RatexMathLayouter)
            .size_height
    };

    assert!((height_of("Line one\nLine two") - line_h * 2.0).abs() < 0.05);
    assert!((height_of("Para 1\n\nPara 2") - line_h * 3.0).abs() < 0.05);
    assert!((height_of("Para 1\n\n\nPara 2") - line_h * 4.0).abs() < 0.05);
    assert!((height_of("# Title\nBody") - (h1_h + line_h)).abs() < 0.05);
    assert!((height_of("# Title\n\nBody") - (h1_h + line_h * 2.0)).abs() < 0.05);
    assert!((height_of("- First\n- Second\n- Third") - line_h * 3.0).abs() < 0.05);
    assert!((height_of("- First\n\n- Second") - line_h * 3.0).abs() < 0.05);
    assert!((height_of("\nMiddle\n") - line_h * 3.0).abs() < 0.05);
}
