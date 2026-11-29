#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::float_cmp
)]

use canvas_engine::{
    ActionCheckKind, ActionCheckState, ActionId, CanvasEngine, PropertyState, ToolMode,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, CardChrome, Command, ConnectorCap, ConnectorEndpoint, InkPointDelta, InkStroke, Node,
    NodeId, NodeKind, StylusSample, TextAlign, TextFont,
};
use std::collections::BTreeMap;

fn sample(x: f64, y: f64, timestamp_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms,
        pressure: 0.7,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn insert_node(engine: &mut CanvasEngine, node: Node) {
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: vec![node],
            agent_turn: None,
        })
        .unwrap();
}

fn draw_ink(engine: &mut CanvasEngine, y: f64, color: Oklch, width: f32) -> NodeId {
    let id = NodeId(format!("ink-{}", engine.doc().nodes.len() + 1));
    let pt = InkPointDelta {
        dx: 40.0,
        dy: 0.0,
        dt_ms: 8,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
    };
    insert_node(
        engine,
        Node {
            id: id.clone(),
            parent: None,
            bounds: Rect::new(20.0, y - 5.0, 80.0, 10.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", engine.doc().nodes.len() + 1),
            kind: NodeKind::Ink(InkStroke {
                color,
                base_width: width,
                created_at_ms: 100,
                origin: Vec2::new(20.0, y),
                points: vec![pt, pt],
            }),
            extra: BTreeMap::new(),
        },
    );
    id
}

fn add_section(engine: &mut CanvasEngine, x: f64, title: &str, fill: Oklch) -> NodeId {
    let id = NodeId(format!("sec-{}", engine.doc().nodes.len() + 1));
    insert_node(
        engine,
        Node {
            id: id.clone(),
            parent: None,
            bounds: Rect::new(x, 20.0, 300.0, 220.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", engine.doc().nodes.len() + 1),
            kind: NodeKind::Section {
                title: title.to_owned(),
                fill,
            },
            extra: BTreeMap::new(),
        },
    );
    id
}

fn add_connector(
    engine: &mut CanvasEngine,
    y: f64,
    color: Oklch,
    width: f32,
    caps: (ConnectorCap, ConnectorCap),
) -> NodeId {
    let id = NodeId(format!("conn-{}", engine.doc().nodes.len() + 1));
    insert_node(
        engine,
        Node {
            id: id.clone(),
            parent: None,
            bounds: Rect::new(40.0, y, 160.0, 10.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", engine.doc().nodes.len() + 1),
            kind: NodeKind::Connector {
                start: ConnectorEndpoint::Free {
                    pos: Vec2::new(40.0, y),
                },
                end: ConnectorEndpoint::Free {
                    pos: Vec2::new(200.0, y),
                },
                color,
                width,
                start_cap: caps.0,
                end_cap: caps.1,
            },
            extra: BTreeMap::new(),
        },
    );
    id
}

fn setup_heterogeneous_cards() -> (CanvasEngine, NodeId, NodeId) {
    let mut engine = CanvasEngine::new(BoardId("mixed-text".to_owned()));
    let c1 = engine
        .create_card(Rect::new(40.0, 40.0, 220.0, 130.0), "Alpha")
        .unwrap();
    let c2 = engine
        .create_card(Rect::new(300.0, 40.0, 220.0, 130.0), "Beta")
        .unwrap();
    engine.selection.clear();
    engine.selection.insert(c2.clone());
    engine.set_selection_font(TextFont::Mono);
    engine.set_selection_align(TextAlign::Right);
    engine.adjust_selection_font_size(6.0);
    engine.set_selection_chrome(CardChrome::Loose);
    engine.selection.insert(c1.clone());
    (engine, c1, c2)
}

#[test]
fn single_and_homogeneous_text_selection_report_same() {
    let mut engine = CanvasEngine::new(BoardId("same-text".to_owned()));
    let c1 = engine
        .create_card(Rect::new(40.0, 40.0, 220.0, 130.0), "Alpha")
        .unwrap();
    let c2 = engine
        .create_card(Rect::new(300.0, 40.0, 220.0, 130.0), "Beta")
        .unwrap();

    engine.selection.clear();
    engine.selection.insert(c1);
    let single = engine.selection_overlay().active_text_style.unwrap();
    assert_eq!(single.font, PropertyState::Same(TextFont::Serif));
    assert_eq!(single.align, PropertyState::Same(TextAlign::Left));
    assert_eq!(single.chrome, PropertyState::Same(CardChrome::Card));
    assert_eq!(single.base_font_size, PropertyState::Same(14.0));

    engine.selection.insert(c2);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap(),
        single
    );
}

#[test]
fn heterogeneous_text_selection_projects_mixed_and_null_json() {
    let (engine, _, _) = setup_heterogeneous_cards();
    let mixed = engine.selection_overlay().active_text_style.unwrap();
    assert_eq!(mixed.font, PropertyState::Mixed);
    assert_eq!(mixed.align, PropertyState::Mixed);
    assert_eq!(mixed.chrome, PropertyState::Mixed);
    assert_eq!(mixed.base_font_size, PropertyState::Mixed);
    assert!(!mixed.sizing.is_mixed());

    let json = serde_json::to_value(engine.selection_overlay()).unwrap();
    let text_json = &json["active_text_style"];
    assert!(text_json["font"].is_null());
    assert!(text_json["align"].is_null());
    assert!(text_json["chrome"].is_null());
    assert!(text_json["base_font_size"].is_null());
    assert_eq!(text_json["sizing"], "auto_height");
}

#[test]
fn applying_text_style_while_mixed_unifies_atomically_with_single_undo() {
    let (mut engine, _, _) = setup_heterogeneous_cards();

    let card_frame = engine
        .search_actions("card frame", true)
        .into_iter()
        .find(|a| a.id == "editor.toggle_card_chrome")
        .unwrap();
    assert_eq!(
        card_frame.check,
        Some(ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked: false,
            mixed: true,
        })
    );

    engine.set_selection_font(TextFont::Sans);
    let after_font = engine.selection_overlay().active_text_style.unwrap();
    assert_eq!(after_font.font, PropertyState::Same(TextFont::Sans));
    assert_eq!(after_font.align, PropertyState::Mixed);
    assert!(engine.undo());
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Mixed
    );

    let _ = engine.run_action(ActionId::ToggleCardChrome, Vec2::new(1200.0, 800.0));
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().chrome,
        PropertyState::Same(CardChrome::Card)
    );
    engine.set_selection_chrome(CardChrome::Loose);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().chrome,
        PropertyState::Same(CardChrome::Loose)
    );
}

#[test]
fn ink_and_section_multiselect_handle_achromatic_and_mixed_colors() {
    let mut engine = CanvasEngine::new(BoardId("mixed-ink-section".to_owned()));
    let black = Oklch::new(0.18, 0.0, 0.0, 1.0);
    let black_alt = Oklch::new(0.18, 0.0, 240.0, 1.0);
    let red = Oklch::new(0.62, 0.21, 25.0, 1.0);
    let blue = Oklch::new(0.55, 0.18, 255.0, 1.0);

    let i1 = draw_ink(&mut engine, 40.0, black, 3.0);
    let i2 = draw_ink(&mut engine, 80.0, black_alt, 3.0);
    let i3 = draw_ink(&mut engine, 120.0, red, 7.0);

    engine.selection.clear();
    engine.selection.insert(i1);
    engine.selection.insert(i2);
    let same = engine.selection_overlay().active_ink_style.unwrap();
    assert!(!same.color.is_mixed());
    assert_eq!(same.base_width, PropertyState::Same(3.0));

    engine.selection.insert(i3);
    let mixed = engine.selection_overlay().active_ink_style.unwrap();
    assert_eq!(mixed.color, PropertyState::Mixed);
    assert_eq!(mixed.base_width, PropertyState::Mixed);

    engine.set_selection_ink_color(blue);
    assert_eq!(
        engine.selection_overlay().active_ink_style.unwrap().color,
        PropertyState::Same(blue)
    );
    assert!(engine.undo());
    assert_eq!(
        engine.selection_overlay().active_ink_style.unwrap().color,
        PropertyState::Mixed
    );

    let s1 = add_section(&mut engine, 20.0, "A", Oklch::new(0.62, 0.21, 25.0, 0.16));
    let s2 = add_section(&mut engine, 360.0, "B", Oklch::new(0.55, 0.18, 255.0, 0.16));
    engine.selection.clear();
    engine.selection.insert(s1);
    engine.selection.insert(s2);
    assert_eq!(
        engine
            .selection_overlay()
            .active_section_style
            .unwrap()
            .fill,
        PropertyState::Mixed
    );
    engine.set_selection_section_fill(red);
    assert_eq!(
        engine
            .selection_overlay()
            .active_section_style
            .unwrap()
            .fill,
        PropertyState::Same(Oklch::new(red.l, red.c, red.h, 0.16))
    );
}

#[test]
fn connector_multiselect_projects_mixed_and_unifies_caps() {
    let mut engine = CanvasEngine::new(BoardId("mixed-connectors".to_owned()));
    let black = Oklch::new(0.18, 0.0, 0.0, 1.0);
    let red = Oklch::new(0.62, 0.21, 25.0, 1.0);

    let k1 = add_connector(
        &mut engine,
        200.0,
        black,
        2.5,
        (ConnectorCap::None, ConnectorCap::Arrow),
    );
    let k2 = add_connector(
        &mut engine,
        240.0,
        red,
        5.0,
        (ConnectorCap::Arrow, ConnectorCap::Arrow),
    );
    engine.selection.clear();
    engine.selection.insert(k1);
    engine.selection.insert(k2);

    let mixed = engine.selection_overlay().active_connector_style.unwrap();
    assert_eq!(mixed.color, PropertyState::Mixed);
    assert_eq!(mixed.width, PropertyState::Mixed);
    assert_eq!(mixed.start_cap, PropertyState::Mixed);
    assert_eq!(mixed.end_cap, PropertyState::Same(ConnectorCap::Arrow));

    engine.cycle_selection_connector_caps();
    let unified = engine.selection_overlay().active_connector_style.unwrap();
    assert_eq!(unified.start_cap, PropertyState::Same(ConnectorCap::None));
    assert_eq!(unified.end_cap, PropertyState::Same(ConnectorCap::Arrow));

    engine.set_selection_connector_caps(ConnectorCap::Arrow, ConnectorCap::Arrow);
    let both = engine.selection_overlay().active_connector_style.unwrap();
    assert_eq!(both.start_cap, PropertyState::Same(ConnectorCap::Arrow));
    assert_eq!(both.end_cap, PropertyState::Same(ConnectorCap::Arrow));
    assert!(engine.undo());
    assert_eq!(
        engine
            .selection_overlay()
            .active_connector_style
            .unwrap()
            .start_cap,
        PropertyState::Same(ConnectorCap::None)
    );
}

#[test]
fn mixed_type_selection_groups_and_sections_target_correctly() {
    let mut engine = CanvasEngine::new(BoardId("mixed-kinds-group".to_owned()));
    let vp = Vec2::new(1280.0, 800.0);
    let c1 = engine
        .create_card(Rect::new(40.0, 40.0, 200.0, 130.0), "One")
        .unwrap();
    let c2 = engine
        .create_card(Rect::new(280.0, 40.0, 200.0, 130.0), "Two")
        .unwrap();
    engine.selection.clear();
    engine.selection.insert(c2.clone());
    engine.set_selection_font(TextFont::Sketch);

    engine.set_tool_mode(ToolMode::Ink);
    engine.pointer_down_unified(sample(50.0, 260.0, 10), false, false);
    engine.pointer_move_unified(&[sample(150.0, 260.0, 20)], false);
    engine.pointer_up_unified(sample(150.0, 260.0, 30));
    let ink_id = engine
        .doc()
        .nodes
        .keys()
        .find(|id| id.0.starts_with("ink-"))
        .unwrap()
        .clone();

    engine.set_tool_mode(ToolMode::Select);
    engine.selection.clear();
    engine.selection.insert(c1);
    engine.selection.insert(c2);
    engine.selection.insert(ink_id);

    let overlay = engine.selection_overlay();
    assert_eq!(
        overlay.active_text_style.unwrap().font,
        PropertyState::Mixed
    );
    assert!(overlay.active_ink_style.is_some());
    assert!(overlay.active_section_style.is_none());

    let _ = engine.run_action(ActionId::GroupSelection, vp);
    assert_eq!(engine.selection.len(), 1);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Mixed
    );
    engine.set_selection_font(TextFont::Rounded);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Same(TextFont::Rounded)
    );

    let sec_id = add_section(
        &mut engine,
        600.0,
        "Zone",
        Oklch::new(0.55, 0.18, 255.0, 0.16),
    );
    let inside = engine
        .create_card(Rect::new(620.0, 60.0, 180.0, 130.0), "Child")
        .unwrap();
    let mut reparented = engine.doc().nodes.get(&inside).unwrap().clone();
    reparented.parent = Some(sec_id.clone());
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![reparented],
            agent_turn: None,
        })
        .unwrap();
    engine.selection.clear();
    engine.selection.insert(sec_id);
    let sec_overlay = engine.selection_overlay();
    assert!(sec_overlay.active_section_style.is_some());
    assert!(sec_overlay.active_text_style.is_none());
}
