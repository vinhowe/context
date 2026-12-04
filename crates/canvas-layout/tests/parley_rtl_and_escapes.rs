mod common;
use canvas_layout::*;
use common::{assert_glyph_boxes_hit_test, load_bundled_parley_shaper};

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
        let extra_laid =
            layout_card_styled_with_context(extra, width, &style, Some(shaper), &RatexMathLayouter);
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
        layout_card_styled_with_context("AlignMe", 300.0, &style, Some(shaper), &RatexMathLayouter)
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
