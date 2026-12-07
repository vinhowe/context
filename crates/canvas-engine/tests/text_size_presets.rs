use canvas_engine::{
    CanvasEngine, PropertyState, STYLE_SCHEMA, TEXT_FONT_SIZE_MAX_PX, TEXT_FONT_SIZE_MIN_PX,
    TEXT_SIZE_PRESETS, style_schema_json,
};
use canvas_math::Rect;
use canvas_schema::{BoardId, CardStyle, TextSizing};

#[test]
fn style_schema_json_exports_canonical_presets_and_matches_copy_catalog() {
    let raw = style_schema_json();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["text_font_size_min_px"], TEXT_FONT_SIZE_MIN_PX);
    assert_eq!(parsed["text_font_size_max_px"], TEXT_FONT_SIZE_MAX_PX);
    let presets = parsed["text_size_presets"].as_array().unwrap();
    assert_eq!(presets.len(), STYLE_SCHEMA.text_size_presets.len());

    let catalog = include_str!("../../../copy/catalog.toml");
    for preset in STYLE_SCHEMA.text_size_presets {
        assert!(
            catalog.contains(&format!("[entries.\"{}\"]", preset.copy_id)),
            "missing catalog entry {}",
            preset.copy_id
        );
    }
    assert!(catalog.contains("[entries.\"text_size.custom_label\"]"));
}

#[test]
fn style_schema_json_exports_canonical_typography_voices_and_scales() {
    let raw = style_schema_json();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["target_x_height"], STYLE_SCHEMA.target_x_height);
    assert_eq!(
        parsed["prose_line_height_em"],
        STYLE_SCHEMA.prose_line_height_em
    );
    assert_eq!(parsed["heading_scales"].as_array().unwrap().len(), 3);
    let voices = parsed["voices"].as_array().unwrap();
    assert_eq!(voices.len(), STYLE_SCHEMA.voices.len());
    assert_eq!(voices[0]["id"], "sans");
    assert_eq!(voices[1]["id"], "serif");
}

#[test]
fn text_size_presets_are_ordered_and_both_card_and_loose_start_on_small() {
    let expected = [
        ("sm", "S", "text_size.preset_sm", 16.0),
        ("md", "M", "text_size.preset_md", 24.0),
        ("lg", "L", "text_size.preset_lg", 40.0),
        ("xl", "XL", "text_size.preset_xl", 64.0),
    ];
    assert_eq!(TEXT_SIZE_PRESETS.len(), expected.len());
    let mut prev_size = 0.0;
    for (preset, (id, short_label, copy_id, size_px)) in TEXT_SIZE_PRESETS.iter().zip(expected) {
        assert_eq!(preset.id, id);
        assert_eq!(preset.short_label, short_label);
        assert_eq!(preset.copy_id, copy_id);
        assert!((preset.size_px - size_px).abs() < 1e-6);
        assert!(preset.size_px > prev_size);
        assert!((TEXT_FONT_SIZE_MIN_PX..=TEXT_FONT_SIZE_MAX_PX).contains(&preset.size_px));
        prev_size = preset.size_px;
    }

    let small_px = TEXT_SIZE_PRESETS[0].size_px;
    assert!((CardStyle::card().base_font_size - small_px).abs() < 1e-6);
    assert!((CardStyle::loose(TextSizing::AutoWidth).base_font_size - small_px).abs() < 1e-6);
}

#[test]
fn set_selected_text_size_unifies_mixed_clamps_and_undoes() {
    let mut engine = CanvasEngine::new(BoardId("text-presets".to_owned()));
    let c1 = engine
        .create_card(Rect::new(40.0, 40.0, 220.0, 130.0), "Card")
        .unwrap();
    let c2 = engine
        .create_styled_card(
            Rect::new(300.0, 40.0, 220.0, 60.0),
            "Loose",
            CardStyle {
                base_font_size: 40.0,
                ..CardStyle::loose(TextSizing::AutoWidth)
            },
        )
        .unwrap();

    engine.selection.clear();
    engine.selection.insert(c1.clone());
    engine.selection.insert(c2);

    let active_size = |eng: &CanvasEngine| {
        eng.selection_overlay()
            .active_text_style
            .unwrap()
            .base_font_size
    };
    assert_eq!(active_size(&engine), PropertyState::Mixed);

    // Non-finite input is a safe no-op.
    engine.set_selected_text_size(f64::NAN);
    engine.set_selected_text_size(f64::INFINITY);
    assert_eq!(active_size(&engine), PropertyState::Mixed);

    // Selecting Medium (24) unifies mixed Card + Loose Text selection atomically in one command.
    engine.set_selected_text_size(24.0);
    assert_eq!(active_size(&engine), PropertyState::Same(24.0));

    // Re-applying same size does not pollute undo history.
    engine.set_selected_text_size(24.0);
    assert!(engine.undo());
    assert_eq!(active_size(&engine), PropertyState::Mixed);

    // Out-of-range sizes clamp to canonical bounds.
    engine.selection.clear();
    engine.selection.insert(c1);
    engine.set_selected_text_size(2.0);
    assert_eq!(
        active_size(&engine),
        PropertyState::Same(TEXT_FONT_SIZE_MIN_PX)
    );
    // Giant whiteboard headings (e.g. 200px-500px) remain unclamped; only extreme sizes clamp.
    engine.set_selected_text_size(500.0);
    assert_eq!(active_size(&engine), PropertyState::Same(500.0));
    engine.set_selected_text_size(TEXT_FONT_SIZE_MAX_PX + 500.0);
    assert_eq!(
        active_size(&engine),
        PropertyState::Same(TEXT_FONT_SIZE_MAX_PX)
    );
}
