mod common;

use canvas_engine::{IMAGE_FLOATS_PER_QUAD, PropertyState, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::{MediaFrame, NodeKind};
use common::{TestBoard, VP};

#[test]
fn pack_media_emits_crop_uvs_and_photo_frame_mat() {
    let mut board = TestBoard::new("media-pack");
    let crop = Rect::new(0.1, 0.2, 0.5, 0.6);
    board.add_media_with(
        "img1",
        Rect::new(100.0, 100.0, 200.0, 160.0),
        "z_img1",
        false,
        Some(crop),
        MediaFrame::Photo,
    );

    let _ = board.prepare_frame(VP);
    let scratch = board.scratch();
    assert_eq!(scratch.image_quad_floats().len(), IMAGE_FLOATS_PER_QUAD);
    assert!(
        !scratch.rect_floats().is_empty(),
        "MediaFrame::Photo should emit a white backing mat rect"
    );
    let q = scratch.image_quad_floats();
    assert!((q[4] - 0.1).abs() < 1e-4, "uv_min_x={}", q[4]);
    assert!((q[5] - 0.2).abs() < 1e-4, "uv_min_y={}", q[5]);
    assert!((q[6] - 0.6).abs() < 1e-4, "uv_max_x={}", q[6]);
    assert!((q[7] - 0.8).abs() < 1e-4, "uv_max_y={}", q[7]);
    // Image quad is inset by 8px photo mat padding on every side: 200 - 16 = 184, 160 - 16 = 144.
    assert!((q[2] - 184.0).abs() < 1e-3, "inset width={}", q[2]);
    assert!((q[3] - 144.0).abs() < 1e-3, "inset height={}", q[3]);
}

#[test]
fn interactive_crop_trims_uv_and_bounds_and_reset_restores_full_rect() {
    let mut board = TestBoard::new("media-crop");
    let orig_bounds = Rect::new(100.0, 100.0, 400.0, 200.0);
    let id = board.add_media("img-crop", orig_bounds, "z_img-crop", false);

    board.selection.insert(id.clone());
    board.set_media_cropping(true);
    let style = board.selection_overlay().active_media_style.unwrap();
    assert!(style.is_cropping);
    assert_eq!(style.is_cropped, PropertyState::Same(false));

    // Drag the East handle inward from x=500 to x=300 (crops right half away).
    board.set_tool_mode(ToolMode::Select);
    board.select_pointer_down(Vec2::new(500.0, 200.0), false);
    board.select_pointer_move(Vec2::new(300.0, 200.0), false);
    board.select_pointer_up(Vec2::new(300.0, 200.0));

    let cropped = board.node(&id);
    assert!((cropped.bounds.x - 100.0).abs() < 1e-3);
    assert!((cropped.bounds.width - 200.0).abs() < 1e-3);
    let NodeKind::Media { crop: Some(c), .. } = cropped.kind else {
        panic!("expected cropped Media node");
    };
    assert!(c.x.abs() < 1e-3);
    assert!((c.width - 0.5).abs() < 1e-3);
    assert!((c.height - 1.0).abs() < 1e-3);

    board.reset_selection_media_crop();
    let restored = board.node(&id);
    assert!((restored.bounds.x - orig_bounds.x).abs() < 1e-3);
    assert!((restored.bounds.width - orig_bounds.width).abs() < 1e-3);
    assert!(matches!(restored.kind, NodeKind::Media { crop: None, .. }));
}

#[test]
fn legacy_media_json_defaults_uncropped_and_frameless() {
    let legacy = format!(
        r#"{{"type":"media","source":{{"kind":"image","blob":"{}","mime":"image/png"}},"is_locked":false}}"#,
        "b".repeat(64)
    );
    let parsed: NodeKind = serde_json::from_str(&legacy).unwrap();
    assert!(matches!(
        parsed,
        NodeKind::Media {
            crop: None,
            frame: MediaFrame::None,
            ..
        }
    ));
}
