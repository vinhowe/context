mod common;

use canvas_engine::ToolMode;
use canvas_schema::{NodeKind, ToolPreferences};
use common::{TestBoard, VP};

#[test]
fn highlighter_tool_emits_translucent_wide_ink_stroke_in_normal_z_order() {
    let mut board = TestBoard::new("hl-draw");

    // Shift+P activates Highlighter via keymap.
    assert!(board.press_key("P", "KeyP", 2, 100, VP).handled);
    assert_eq!(board.tool_mode, ToolMode::Highlighter);

    // Preset selection and bracket sizing operate on highlighter presets (not pen presets).
    board.prefs.select_highlighter_preset(2); // 40.0px
    assert!((board.prefs.active_highlighter_width() - 40.0).abs() < 1e-4);

    board.draw_stroke(&[
        (100.0, 100.0, 1000),
        (160.0, 110.0, 1016),
        (240.0, 120.0, 1032),
        (240.0, 120.0, 1048),
    ]);

    let stroke = board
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

    let _ = board.prepare_frame(VP);
    assert!(!board.scratch().draw_ops().is_empty());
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
