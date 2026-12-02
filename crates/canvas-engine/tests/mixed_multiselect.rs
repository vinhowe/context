use canvas_engine::{
    ActionId, CanvasEngine, PropertyState, TEXT_FONT_SIZE_MAX_PX, TEXT_FONT_SIZE_MIN_PX,
    TEXT_SIZE_PRESETS, ToolMode,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, InkPointDelta,
    InkStroke, Node, NodeId, NodeKind, StylusSample, TextAlign, TextFont, TextSizing,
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

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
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
                ocr_text: None,
                ocr_confidence: None,
                ocr_lang: None,
                ocr_updated_at_ms: None,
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
                label: None,
            },
            extra: BTreeMap::new(),
        },
    );
    id
}

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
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
    assert_eq!(mixed.base_font_size, PropertyState::Mixed);
    assert!(!mixed.sizing.is_mixed());

    let json = serde_json::to_value(engine.selection_overlay()).unwrap();
    let text_json = &json["active_text_style"];
    assert!(text_json["font"].is_null());
    assert!(text_json["align"].is_null());
    assert!(text_json["base_font_size"].is_null());
    assert_eq!(text_json["sizing"], "auto_height");
}

#[test]
fn applying_text_style_while_mixed_unifies_atomically_with_single_undo() {
    let (mut engine, _, _) = setup_heterogeneous_cards();

    engine.set_selection_font(TextFont::Sans);
    let after_font = engine.selection_overlay().active_text_style.unwrap();
    assert_eq!(after_font.font, PropertyState::Same(TextFont::Sans));
    assert_eq!(after_font.align, PropertyState::Mixed);
    assert!(engine.undo());
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Mixed
    );

    engine.set_selection_align(TextAlign::Center);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().align,
        PropertyState::Same(TextAlign::Center)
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
    engine.pointer_down_unified(sample(50.0, 260.0, 10), 0, false);
    engine.pointer_move_unified(&[sample(150.0, 260.0, 20)], 0);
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

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
fn add_loose_text(
    engine: &mut CanvasEngine,
    bounds: Rect,
    sizing: TextSizing,
    align: TextAlign,
    text: &str,
) -> NodeId {
    let id = engine.create_card(bounds, text).unwrap();
    let mut node = engine.doc().nodes.get(&id).unwrap().clone();
    if let NodeKind::Card { style, .. } = &mut node.kind {
        *style = CardStyle {
            chrome: CardChrome::Loose,
            sizing,
            align,
            ..CardStyle::loose(sizing)
        };
    }
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![node],
            agent_turn: None,
        })
        .unwrap();
    id
}

#[test]
fn set_selected_text_sizing_transitions_bounds_cleanly_without_jumps() {
    let mut engine = CanvasEngine::new(BoardId("sizing-transitions".to_owned()));
    let text = "Typography and sizing modes on the infinite canvas";
    let id = add_loose_text(
        &mut engine,
        Rect::new(100.0, 100.0, 80.0, 22.0),
        TextSizing::AutoWidth,
        TextAlign::Left,
        text,
    );
    engine.selection.clear();
    engine.selection.insert(id.clone());

    let before_view = engine.visible_rendered_cards(Vec2::new(1280.0, 800.0));
    let before_card = before_view.iter().find(|c| c.node_id == id.0).unwrap();
    let auto_w = before_card.screen_width;
    let auto_h = before_card.screen_height;
    assert!(auto_w > 200.0);

    // AutoWidth -> AutoHeight freezes current rendered width & height with zero jump.
    engine.set_selected_text_sizing(TextSizing::AutoHeight);
    let node = engine.doc().nodes.get(&id).unwrap();
    assert!((node.bounds.width - auto_w).abs() < 0.5);
    assert!((node.bounds.height - auto_h).abs() < 0.5);

    // AutoHeight -> Fixed freezes current rendered bounds.
    engine.set_selected_text_sizing(TextSizing::Fixed);
    let fixed_node = engine.doc().nodes.get(&id).unwrap();
    assert!((fixed_node.bounds.width - auto_w).abs() < 0.5);
    assert!((fixed_node.bounds.height - auto_h).abs() < 0.5);

    // Shrink Fixed width & inflate Fixed height artificially, then switch Fixed -> AutoHeight:
    // width stays narrow, height recomputes to wrapped multi-line height (NOT stale 400px!).
    let mut manual = fixed_node.clone();
    manual.bounds.width = 160.0;
    manual.bounds.height = 400.0;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![manual],
            agent_turn: None,
        })
        .unwrap();
    engine.set_selected_text_sizing(TextSizing::AutoHeight);
    let wrapped = engine.doc().nodes.get(&id).unwrap();
    assert!((wrapped.bounds.width - 160.0).abs() < 0.5);
    assert!(wrapped.bounds.height > auto_h * 1.5);
    assert!(wrapped.bounds.height < 250.0);

    // AutoHeight -> AutoWidth expands back to intrinsic unwrapped width and single-line height.
    engine.set_selected_text_sizing(TextSizing::AutoWidth);
    let unwrapped = engine.doc().nodes.get(&id).unwrap();
    assert!((unwrapped.bounds.width - auto_w).abs() < 0.5);
    assert!((unwrapped.bounds.height - auto_h).abs() < 0.5);
}

#[test]
fn set_selected_text_sizing_projects_mixed_unifies_atomically_and_preserves_alignment_anchor() {
    let mut engine = CanvasEngine::new(BoardId("sizing-mixed".to_owned()));
    let c1 = add_loose_text(
        &mut engine,
        Rect::new(200.0, 100.0, 140.0, 80.0),
        TextSizing::AutoHeight,
        TextAlign::Center,
        "Centered headline text",
    );
    let c2 = add_loose_text(
        &mut engine,
        Rect::new(400.0, 100.0, 140.0, 80.0),
        TextSizing::Fixed,
        TextAlign::Left,
        "Fixed box text",
    );

    let c1_center_before = {
        let b = engine.doc().nodes.get(&c1).unwrap().bounds;
        b.x + b.width * 0.5
    };

    engine.selection.clear();
    engine.selection.insert(c1.clone());
    engine.selection.insert(c2.clone());

    let mixed = engine.selection_overlay().active_text_style.unwrap();
    assert_eq!(mixed.sizing, PropertyState::Mixed);
    let json = serde_json::to_value(engine.selection_overlay()).unwrap();
    assert!(json["active_text_style"]["sizing"].is_null());

    // Unify mixed selection to AutoWidth atomically; centered c1 keeps its horizontal center.
    engine.set_selected_text_sizing(TextSizing::AutoWidth);
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().sizing,
        PropertyState::Same(TextSizing::AutoWidth)
    );
    let c1_center_after = {
        let b = engine.doc().nodes.get(&c1).unwrap().bounds;
        b.x + b.width * 0.5
    };
    assert!((c1_center_after - c1_center_before).abs() < 0.5);

    // Single undo restores both heterogeneous sizing modes and original bounds.
    assert!(engine.undo());
    assert_eq!(
        engine.selection_overlay().active_text_style.unwrap().sizing,
        PropertyState::Mixed
    );
}

#[test]
fn text_size_presets_are_ordered_and_in_bounds() {
    let expected = [
        ("caption", "text_size.preset_caption", 12.0),
        ("body", "text_size.preset_body", 16.0),
        ("subheading", "text_size.preset_subheading", 20.0),
        ("heading", "text_size.preset_heading", 28.0),
        ("display", "text_size.preset_display", 40.0),
    ];
    assert_eq!(TEXT_SIZE_PRESETS.len(), expected.len());
    let mut prev_size = 0.0;
    for (preset, (id, copy_id, size_px)) in TEXT_SIZE_PRESETS.iter().zip(expected) {
        assert_eq!(preset.id, id);
        assert_eq!(preset.copy_id, copy_id);
        assert!((preset.size_px - size_px).abs() < 1e-6);
        assert!(preset.size_px > prev_size);
        assert!((TEXT_FONT_SIZE_MIN_PX..=TEXT_FONT_SIZE_MAX_PX).contains(&preset.size_px));
        prev_size = preset.size_px;
    }
}

#[test]
fn set_selected_text_size_unifies_mixed_clamps_and_undoes() {
    let (mut engine, c1, _) = setup_heterogeneous_cards();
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

    // Selecting Heading (28) unifies mixed multi-selection atomically in one command.
    engine.set_selected_text_size(28.0);
    assert_eq!(active_size(&engine), PropertyState::Same(28.0));

    // Re-applying same size does not pollute undo history.
    engine.set_selected_text_size(28.0);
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
    engine.set_selected_text_size(500.0);
    assert_eq!(
        active_size(&engine),
        PropertyState::Same(TEXT_FONT_SIZE_MAX_PX)
    );
}
