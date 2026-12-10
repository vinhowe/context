use canvas_engine::{CanvasEngine, KeyPress, ToolMode};
use canvas_math::Vec2;
use canvas_schema::{BoardId, InputEvent, NodeKind, StylusSample, ToolPreferences};

fn stylus(x: f64, y: f64, ts_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: ts_ms,
        is_predicted: false,
    }
}

#[test]
fn highlighter_tool_emits_translucent_wide_ink_stroke_in_normal_z_order() {
    let mut engine = CanvasEngine::new(BoardId("hl-draw".to_owned()));
    let vp = Vec2::new(1280.0, 800.0);

    // Shift+P activates Highlighter via keymap.
    let res = engine.handle_key_down(
        &KeyPress {
            key: "P",
            code: "KeyP",
            mods: 2,
            now_ms: 100,
        },
        vp,
    );
    assert!(res.handled);
    assert_eq!(engine.tool_mode, ToolMode::Highlighter);

    // Preset selection and bracket sizing operate on highlighter presets (not pen presets).
    engine.prefs.select_highlighter_preset(2); // 40.0px
    assert!((engine.prefs.active_highlighter_width() - 40.0).abs() < 1e-4);

    engine.handle_input(&InputEvent::PointerDown(stylus(100.0, 100.0, 1000)));
    engine.handle_input(&InputEvent::PointerMove(vec![
        stylus(160.0, 110.0, 1016),
        stylus(240.0, 120.0, 1032),
    ]));
    engine.handle_input(&InputEvent::PointerUp(stylus(240.0, 120.0, 1048)));

    let stroke = engine
        .doc()
        .nodes
        .values()
        .find_map(|n| match &n.kind {
            NodeKind::Ink(s) => Some(s),
            _ => None,
        })
        .expect("highlighter stroke committed");

    assert!(
        (stroke.color.a - ToolPreferences::HIGHLIGHTER_ALPHA).abs() < 1e-4,
        "expected translucent alpha 0.55, got {}",
        stroke.color.a
    );
    assert!(
        (stroke.base_width - 40.0).abs() < 1e-4,
        "expected 40.0px highlighter width, got {}",
        stroke.base_width
    );

    // Verify frame packing renders the translucent stroke via isolated pass without panics.
    let _ = engine.prepare_frame(vp);
    assert!(!engine.scratch().draw_ops().is_empty());
}

#[test]
fn legacy_tool_prefs_json_defaults_highlighter_presets() {
    let legacy = r#"{
        "pen_presets": [2.0, 4.0, 8.0],
        "active_pen_preset": 1,
        "eraser_presets": [8.0, 16.0, 32.0],
        "active_eraser_preset": 1,
        "eraser_mode": "vector_split",
        "color_presets": [],
        "active_color_index": 0
    }"#;
    let prefs: ToolPreferences = serde_json::from_str(legacy).unwrap();
    assert!((prefs.highlighter_presets[0] - 16.0).abs() < 1e-4);
    assert!((prefs.highlighter_presets[1] - 24.0).abs() < 1e-4);
    assert!((prefs.highlighter_presets[2] - 40.0).abs() < 1e-4);
    assert_eq!(prefs.active_highlighter_preset, 1);
}
