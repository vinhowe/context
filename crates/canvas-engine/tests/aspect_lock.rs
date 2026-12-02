use canvas_engine::{ActionId, CanvasEngine, InvocationSource, ResizeHandle};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, Command, MediaSource, Node, NodeId, NodeKind, StylusSample,
};
use std::collections::BTreeMap;

fn sample(x: f64, y: f64, t: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: t,
        is_predicted: false,
    }
}

fn insert_node(
    engine: &mut CanvasEngine,
    id: &str,
    bounds: Rect,
    kind: NodeKind,
) -> Result<NodeId, String> {
    let node_id = NodeId(id.to_owned());
    let node = Node {
        id: node_id.clone(),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: format!("a{id}"),
        kind,
        extra: BTreeMap::new(),
    };
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: vec![node],
            agent_turn: None,
        })
        .map_err(|err| format!("insert_node {id} failed: {err:?}"))?;
    Ok(node_id)
}

fn drag_se_handle(
    engine: &mut CanvasEngine,
    dx: f64,
    dy: f64,
    mods: u8,
) -> Result<Rect, &'static str> {
    let overlay = engine.selection_overlay();
    let handle = overlay
        .handles
        .iter()
        .find(|h| h.kind == ResizeHandle::Se)
        .ok_or("SE handle present")?;
    let start = Vec2::new(handle.x, handle.y);
    let end = Vec2::new(start.x + dx, start.y + dy);
    engine.pointer_down_unified(sample(start.x, start.y, 10), mods, false);
    engine.pointer_move_unified(&[sample(end.x, end.y, 20)], mods);
    engine.pointer_up_unified(sample(end.x, end.y, 30));
    let id = engine
        .selection
        .iter()
        .next()
        .ok_or("selection non-empty after drag")?
        .clone();
    engine
        .doc()
        .nodes
        .get(&id)
        .map(|node| node.bounds)
        .ok_or("selected node present in doc")
}

#[test]
fn media_images_and_pdfs_default_aspect_locked_and_can_toggle_free_stretch() {
    let mut engine = CanvasEngine::new(BoardId("aspect-media-default".to_owned()));
    let img_id = insert_node(
        &mut engine,
        "img1",
        Rect::new(100.0, 100.0, 200.0, 100.0),
        NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash("0".repeat(64)),
                mime: "image/png".to_owned(),
            },
            is_locked: false,
        },
    )
    .unwrap();
    let pdf_id = insert_node(
        &mut engine,
        "pdf1",
        Rect::new(400.0, 100.0, 150.0, 200.0),
        NodeKind::Media {
            source: MediaSource::PdfPage {
                blob: BlobHash("1".repeat(64)),
                page_index: 0,
            },
            is_locked: false,
        },
    )
    .unwrap();

    // Both Image and PDF default aspect-locked without Shift.
    assert!(engine.doc().nodes.get(&img_id).unwrap().is_aspect_locked());
    assert!(engine.doc().nodes.get(&pdf_id).unwrap().is_aspect_locked());

    engine.selection.insert(img_id.clone());
    assert_eq!(
        engine.selection_overlay().active_aspect_lock,
        Some(canvas_engine::PropertyState::Same(true))
    );

    // Drag SE asymmetrically WITHOUT Shift -> preserves 2:1 aspect ratio.
    let locked_bounds = drag_se_handle(&mut engine, 100.0, 10.0, 0).unwrap();
    let ratio = locked_bounds.width / locked_bounds.height;
    assert!(
        (ratio - 2.0).abs() < 1e-3,
        "expected 2:1 ratio, got {locked_bounds:?}"
    );

    // Toggle aspect lock OFF -> now free-stretches without Shift.
    engine.execute_action_with_source(
        ActionId::ToggleAspectLock,
        Vec2::new(1024.0, 768.0),
        InvocationSource::Menu,
    );
    assert!(!engine.doc().nodes.get(&img_id).unwrap().is_aspect_locked());
    assert_eq!(
        engine.selection_overlay().active_aspect_lock,
        Some(canvas_engine::PropertyState::Same(false))
    );

    let free_bounds = drag_se_handle(&mut engine, 100.0, 10.0, 0).unwrap();
    let free_ratio = free_bounds.width / free_bounds.height;
    assert!(
        (free_ratio - 2.0).abs() > 0.2,
        "expected free stretch after unlock, got {free_bounds:?}"
    );

    // Undo restores aspect lock cleanly.
    engine.undo(); // undo resize
    engine.undo(); // undo toggle_aspect_lock
    assert!(engine.doc().nodes.get(&img_id).unwrap().is_aspect_locked());
}

#[test]
fn non_media_nodes_default_unlocked_and_can_be_toggled_locked() {
    let mut engine = CanvasEngine::new(BoardId("aspect-card-toggle".to_owned()));
    let section_id = insert_node(
        &mut engine,
        "sec1",
        Rect::new(100.0, 100.0, 200.0, 200.0),
        NodeKind::Section {
            title: "Region".to_owned(),
            fill: Oklch {
                l: 0.9,
                c: 0.0,
                h: 0.0,
                a: 0.5,
            },
        },
    )
    .unwrap();
    engine.selection.insert(section_id.clone());

    assert!(
        !engine
            .doc()
            .nodes
            .get(&section_id)
            .unwrap()
            .is_aspect_locked()
    );
    assert_eq!(
        engine.selection_overlay().active_aspect_lock,
        Some(canvas_engine::PropertyState::Same(false))
    );

    // Free resize by default on Section.
    let free_b = drag_se_handle(&mut engine, 120.0, 20.0, 0).unwrap();
    assert!((free_b.width - 320.0).abs() < 1e-3);
    assert!((free_b.height - 220.0).abs() < 1e-3);

    // Toggle aspect lock ON on Section -> preserves current ratio without Shift.
    engine.execute_action_with_source(
        ActionId::ToggleAspectLock,
        Vec2::new(1024.0, 768.0),
        InvocationSource::Menu,
    );
    assert!(
        engine
            .doc()
            .nodes
            .get(&section_id)
            .unwrap()
            .is_aspect_locked()
    );
    let before_ratio = free_b.width / free_b.height;
    let locked_b = drag_se_handle(&mut engine, 80.0, 10.0, 0).unwrap();
    let after_ratio = locked_b.width / locked_b.height;
    assert!(
        (after_ratio - before_ratio).abs() < 1e-2,
        "expected ratio {before_ratio} preserved, got {after_ratio} ({locked_b:?})"
    );
}
