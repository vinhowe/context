use canvas_layout::{
    HEADING_SCALES, PROSE_LINE_HEIGHT_EM, ParleyShaper, RatexMathLayouter, RunKind,
    TARGET_X_HEIGHT, VOICE_SPECS, heading_scale, layout_card_styled_with_context,
    optical_font_size, resolve_run_voice, voice_cap_height, voice_scale, voice_spec,
    voice_vertical_metrics, voice_x_height,
};
use canvas_schema::{CardStyle, TextFont, TextSizing};
use std::collections::HashSet;

fn assert_voice_normalized(voice: TextFont) {
    let x_h = voice_x_height(voice);
    let cap_h = voice_cap_height(voice);
    let scale = voice_scale(voice);
    let (asc, desc) = voice_vertical_metrics(voice);

    assert!((scale * x_h - TARGET_X_HEIGHT).abs() < 1e-12, "{voice:?}");
    assert!(
        (optical_font_size(voice, 16.0) * x_h - 16.0 * TARGET_X_HEIGHT).abs() < 1e-12,
        "{voice:?}"
    );
    assert!(cap_h > x_h, "{voice:?}");
    let norm_cap = cap_h * scale;
    assert!((0.68..0.75).contains(&norm_cap), "{voice:?}: {norm_cap}");
    let scaled_natural_lh = (asc + desc) * scale;
    assert!(
        scaled_natural_lh < PROSE_LINE_HEIGHT_EM,
        "{voice:?}: scaled natural line height {scaled_natural_lh} >= {PROSE_LINE_HEIGHT_EM}"
    );
}

#[test]
fn voice_specs_cover_all_five_voices_and_normalize_to_052_x_height() {
    assert!((TARGET_X_HEIGHT - 0.52).abs() < 1e-12);
    assert_eq!(VOICE_SPECS.len(), 5);
    let ids: HashSet<&str> = VOICE_SPECS.iter().map(|v| v.id).collect();
    assert_eq!(ids.len(), 5);

    for spec in VOICE_SPECS {
        assert_eq!(voice_spec(spec.font), spec);
        assert_voice_normalized(spec.font);
    }

    assert!(voice_scale(TextFont::Serif) > voice_scale(TextFont::Sans));
    assert!(voice_scale(TextFont::Sans) > voice_scale(TextFont::Mono));
    assert!(voice_scale(TextFont::Mono) > 1.0);
    assert!(voice_scale(TextFont::Sketch) < 1.0);
    assert!(voice_scale(TextFont::Rounded) < voice_scale(TextFont::Sketch));
}

#[test]
fn resolve_run_voice_honors_selected_font_for_headings_including_serif() {
    for spec in VOICE_SPECS {
        assert_eq!(resolve_run_voice(RunKind::Prose, spec.font), spec.font);
        assert_eq!(resolve_run_voice(RunKind::Heading, spec.font), spec.font);
        assert_eq!(resolve_run_voice(RunKind::Code, spec.font), TextFont::Mono);
        assert_eq!(
            resolve_run_voice(RunKind::MathFallback, spec.font),
            TextFont::Mono
        );
        assert_eq!(resolve_run_voice(RunKind::Math, spec.font), TextFont::Serif);
    }

    assert!((heading_scale(1) - HEADING_SCALES[0]).abs() < 1e-12);
    assert!((heading_scale(2) - HEADING_SCALES[1]).abs() < 1e-12);
    assert!((heading_scale(3) - HEADING_SCALES[2]).abs() < 1e-12);
    assert!((heading_scale(6) - HEADING_SCALES[2]).abs() < 1e-12);
}

#[test]
fn parley_shapes_serif_headings_in_source_serif_pro_not_sans() {
    let mut shaper = ParleyShaper::new();
    let fonts_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts");
    for entry in std::fs::read_dir(&fonts_dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) == Some("ttf") {
            let key = path.file_stem().unwrap().to_str().unwrap().to_owned();
            let bytes = std::fs::read(&path).unwrap();
            let blob = parley::fontique::Blob::from(bytes);
            shaper.register_voice_blob(&key, blob);
        }
    }

    let mut style = CardStyle::loose(TextSizing::AutoWidth);
    style.font = TextFont::Serif;
    style.base_font_size = 16.0;

    let layout = layout_card_styled_with_context(
        "# Serif Heading",
        600.0,
        &style,
        Some(&mut shaper),
        &RatexMathLayouter,
    );

    assert!(!layout.shaped_glyphs.is_empty());
    for g in &layout.shaped_glyphs {
        let blob = layout
            .glyph_blobs
            .get(g.blob_id)
            .expect("heading glyph blob");
        let font = skrifa::FontRef::from_index(blob.as_ref(), g.font_index).unwrap();
        let family = skrifa::MetadataProvider::localized_strings(
            &font,
            skrifa::string::StringId::FAMILY_NAME,
        )
        .english_or_first()
        .map(|s| s.to_string())
        .unwrap_or_default();
        assert!(
            family.contains("Source Serif"),
            "expected Source Serif heading glyph, got {family:?}"
        );
    }
}
