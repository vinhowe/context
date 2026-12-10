use canvas_engine::{CanvasEngine, IMAGE_FLOATS_PER_QUAD, PropertyState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BlobHash, BoardId, Command, MediaFrame, MediaSource, Node, NodeId, NodeKind};
use std::collections::BTreeMap;

fn make_image_node(id: &str, bounds: Rect, crop: Option<Rect>, frame: MediaFrame) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: format!("z_{id}"),
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash("a".repeat(64)),
                mime: "image/png".to_owned(),
            },
            is_locked: false,
            crop,
            frame,
        },
        extra: BTreeMap::new(),
    }
}

#[test]
fn pack_media_emits_crop_uvs_and_photo_frame_mat() {
    let mut engine = CanvasEngine::new(BoardId("media-pack".to_owned()));
    let crop = Rect::new(0.1, 0.2, 0.5, 0.6);
    engine
        .dispatch(&Command::CreateNode {
            node: make_image_node(
                "img1",
                Rect::new(100.0, 100.0, 200.0, 160.0),
                Some(crop),
                MediaFrame::Photo,
            ),
            agent_turn: None,
        })
        .unwrap();

    let vp = Vec2::new(1280.0, 800.0);
    let _ = engine.prepare_frame(vp);
    let scratch = engine.scratch();
    assert_eq!(scratch.image_quad_floats().len(), IMAGE_FLOATS_PER_QUAD);
    // Photo frame emits a backing white rounded rect behind the inset image quad.
    assert!(
        !scratch.rect_floats().is_empty(),
        "MediaFrame::Photo should emit a white backing mat rect"
    );
    // ImageQuadInstance layout: [origin_x, origin_y, width, height, uv_min_x, uv_min_y, uv_max_x, uv_max_y, ...]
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
    let mut engine = CanvasEngine::new(BoardId("media-crop".to_owned()));
    let id = NodeId("img-crop".to_owned());
    let orig_bounds = Rect::new(100.0, 100.0, 400.0, 200.0);
    engine
        .dispatch(&Command::CreateNode {
            node: make_image_node("img-crop", orig_bounds, None, MediaFrame::None),
            agent_turn: None,
        })
        .unwrap();

    engine.selection.insert(id.clone());
    engine.set_media_cropping(true);
    let ov = engine.selection_overlay();
    let style = ov.active_media_style.expect("media style");
    assert!(style.is_cropping);
    assert_eq!(style.is_cropped, PropertyState::Same(false));

    // Drag the East handle inward from x=500 to x=300 (crops right half away).
    engine.set_tool_mode(canvas_engine::ToolMode::Select);
    engine.select_pointer_down(Vec2::new(500.0, 200.0), false);
    engine.select_pointer_move(Vec2::new(300.0, 200.0), false);
    engine.select_pointer_up(Vec2::new(300.0, 200.0));

    let cropped = engine.doc().nodes.get(&id).unwrap();
    assert!((cropped.bounds.x - 100.0).abs() < 1e-3);
    assert!((cropped.bounds.width - 200.0).abs() < 1e-3);
    let NodeKind::Media { crop: Some(c), .. } = cropped.kind else {
        panic!("expected cropped Media node");
    };
    assert!(c.x.abs() < 1e-3);
    assert!((c.width - 0.5).abs() < 1e-3);
    assert!((c.height - 1.0).abs() < 1e-3);

    // Reset crop restores full uncropped bounds and clears crop UV.
    engine.reset_selection_media_crop();
    let restored = engine.doc().nodes.get(&id).unwrap();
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
