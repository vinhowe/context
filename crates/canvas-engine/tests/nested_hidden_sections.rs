use canvas_engine::{CanvasEngine, PropertyState};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{BoardId, Command, Node, NodeId, NodeKind};
use std::collections::BTreeMap;

fn make_section(id: &str, parent: Option<NodeId>, bounds: Rect, z: &str, is_hidden: bool) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent,
        bounds,
        rotation_rad: 0.0,
        z_order: z.to_owned(),
        kind: NodeKind::Section {
            title: id.to_owned(),
            fill: Oklch::new(0.62, 0.08, 240.0, 0.16),
            is_hidden,
        },
        extra: BTreeMap::new(),
    }
}

#[test]
fn nested_sections_stack_outermost_to_innermost_and_hit_innermost_first() {
    let mut engine = CanvasEngine::new(BoardId("nested-sec".to_owned()));
    let outer_id = NodeId("sec-outer".to_owned());
    let inner_id = NodeId("sec-inner".to_owned());
    // Intentionally give outer a HIGHER z_order than inner to prove ancestor depth wins!
    engine
        .dispatch(&Command::CreateNode {
            node: make_section(
                "sec-outer",
                None,
                Rect::new(0.0, 0.0, 800.0, 600.0),
                "z999",
                false,
            ),
            agent_turn: None,
        })
        .unwrap();
    engine
        .dispatch(&Command::CreateNode {
            node: make_section(
                "sec-inner",
                Some(outer_id.clone()),
                Rect::new(100.0, 100.0, 400.0, 300.0),
                "z001",
                false,
            ),
            agent_turn: None,
        })
        .unwrap();

    let visible = engine.visible_sections(Vec2::new(1280.0, 800.0));
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[0].node_id, "sec-outer");
    assert_eq!(visible[1].node_id, "sec-inner");

    // Clicking inside the empty inner section selects the inner section, not outer!
    engine.set_tool_mode(canvas_engine::ToolMode::Select);
    engine.select_pointer_down(Vec2::new(250.0, 250.0), false);
    assert!(engine.selection.contains(&inner_id));
    assert!(!engine.selection.contains(&outer_id));
    engine.select_pointer_up(Vec2::new(250.0, 250.0));
}

#[test]
fn hidden_section_masks_descendants_from_render_and_hit_test_while_keeping_layout_bounds() {
    let mut engine = CanvasEngine::new(BoardId("hidden-sec".to_owned()));
    let sec_id = NodeId("sec-mask".to_owned());
    let orig_bounds = Rect::new(50.0, 50.0, 500.0, 400.0);
    engine
        .dispatch(&Command::CreateNode {
            node: make_section("sec-mask", None, orig_bounds, "0a", false),
            agent_turn: None,
        })
        .unwrap();
    let card_id = engine
        .create_card(Rect::new(120.0, 140.0, 200.0, 100.0), "Secret note")
        .unwrap();
    // Reparent card inside section.
    let mut card = engine.doc().nodes.get(&card_id).unwrap().clone();
    card.parent = Some(sec_id.clone());
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![card],
            agent_turn: None,
        })
        .unwrap();

    // Also place an image inside the section to verify masked descendants emit zero GPU image quads.
    let img_id = NodeId("sec-img".to_owned());
    engine
        .dispatch(&Command::CreateNode {
            node: Node {
                id: img_id,
                parent: Some(sec_id.clone()),
                bounds: Rect::new(340.0, 140.0, 120.0, 90.0),
                rotation_rad: 0.0,
                z_order: "a2".to_owned(),
                kind: NodeKind::media(
                    canvas_schema::MediaSource::Image {
                        blob: canvas_schema::BlobHash("a".repeat(64)),
                        mime: "image/png".to_owned(),
                    },
                    false,
                ),
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        })
        .unwrap();

    let vp = Vec2::new(1280.0, 800.0);
    let _ = engine.prepare_frame(vp);
    assert!(!engine.scratch().image_quad_floats().is_empty());

    // Hide the section.
    engine.selection.clear();
    engine.selection.insert(sec_id.clone());
    engine.set_selection_section_hidden(true);

    let ov = engine.selection_overlay();
    assert_eq!(
        ov.active_section_style.unwrap().is_hidden,
        PropertyState::Same(true)
    );
    // Bounds are strictly preserved (FigJam-style masked cover never shifts layout).
    assert_eq!(engine.doc().nodes.get(&sec_id).unwrap().bounds, orig_bounds);

    // Clicking where the hidden card sits selects the masked section cover, NOT the hidden card.
    engine.selection.clear();
    engine.set_tool_mode(canvas_engine::ToolMode::Select);
    engine.select_pointer_down(Vec2::new(200.0, 180.0), false);
    assert!(engine.selection.contains(&sec_id));
    assert!(!engine.selection.contains(&card_id));
    engine.select_pointer_up(Vec2::new(200.0, 180.0));

    // Frame packing skips masked descendants (zero image quads) while still drawing the cover.
    let _ = engine.prepare_frame(vp);
    assert!(engine.scratch().image_quad_floats().is_empty());
    assert!(!engine.scratch().rect_floats().is_empty());

    // Revealing restores clickability and rendering of the child card and image.
    engine.set_selection_section_hidden(false);
    let _ = engine.prepare_frame(vp);
    assert!(!engine.scratch().image_quad_floats().is_empty());
    engine.selection.clear();
    engine.select_pointer_down(Vec2::new(200.0, 180.0), false);
    assert!(engine.selection.contains(&card_id));
    engine.select_pointer_up(Vec2::new(200.0, 180.0));
}

#[test]
fn legacy_section_json_defaults_to_visible() {
    let legacy = r#"{"type":"section","title":"Old","fill":{"l":0.6,"c":0.0,"h":0.0,"a":0.14}}"#;
    let parsed: NodeKind = serde_json::from_str(legacy).unwrap();
    assert!(matches!(
        parsed,
        NodeKind::Section {
            is_hidden: false,
            ..
        }
    ));
}
