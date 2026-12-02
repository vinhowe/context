use canvas_engine::{CanvasEngine, KeyPress, MOD_ALT, MOD_PRIMARY, MOD_SHIFT};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, NodeId, NodeKind, StylusSample};

fn sample(x: f64, y: f64, ts_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: ts_ms,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn click(engine: &mut CanvasEngine, x: f64, y: f64, mods: u8) {
    engine.pointer_down_unified(sample(x, y, 100), mods, false);
    engine.pointer_up_unified(sample(x, y, 105));
}

fn drag(engine: &mut CanvasEngine, from: (f64, f64), to: (f64, f64), down_mods: u8, move_mods: u8) {
    engine.pointer_down_unified(sample(from.0, from.1, 100), down_mods, false);
    engine.pointer_move_unified(&[sample(to.0, to.1, 110)], move_mods);
    engine.pointer_up_unified(sample(to.0, to.1, 120));
}

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
fn group_nodes(engine: &mut CanvasEngine, ids: &[NodeId], now_ms: i64) -> NodeId {
    engine.selection.clear();
    for id in ids {
        engine.selection.insert(id.clone());
    }
    let out = engine.handle_key_down(
        &KeyPress {
            key: "g",
            code: "KeyG",
            mods: MOD_PRIMARY,
            now_ms,
        },
        Vec2::new(1200.0, 800.0),
    );
    assert!(out.handled);
    assert_eq!(engine.selection.len(), 1);
    let gid = engine.selection.iter().next().unwrap().clone();
    assert!(matches!(
        engine.doc().nodes.get(&gid).unwrap().kind,
        NodeKind::Group
    ));
    gid
}

struct NestedFixture {
    engine: CanvasEngine,
    outer: NodeId,
    inner: NodeId,
    card_a: NodeId,
    card_b: NodeId,
    card_c: NodeId,
}

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
fn setup_nested_groups() -> NestedFixture {
    let mut engine = CanvasEngine::new(BoardId("deep-select-nested".to_owned()));
    let card_a = engine
        .create_card(Rect::new(100.0, 100.0, 120.0, 80.0), "Alpha")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(260.0, 100.0, 120.0, 80.0), "Beta")
        .unwrap();
    let card_c = engine
        .create_card(Rect::new(420.0, 100.0, 120.0, 80.0), "Gamma")
        .unwrap();
    let inner = group_nodes(&mut engine, &[card_a.clone(), card_b.clone()], 10);
    let outer = group_nodes(&mut engine, &[inner.clone(), card_c.clone()], 20);
    engine.selection.clear();
    NestedFixture {
        engine,
        outer,
        inner,
        card_a,
        card_b,
        card_c,
    }
}

#[test]
fn cmd_click_selects_leaf_in_single_and_nested_groups() {
    let mut fx = setup_nested_groups();

    // Regular click selects top-level outer group.
    click(&mut fx.engine, 150.0, 140.0, 0);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.outer));

    // Alt/Option-click does NOT deep-select (remains reserved for Option-drag semantics).
    fx.engine.selection.clear();
    click(&mut fx.engine, 150.0, 140.0, MOD_ALT);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.outer));

    // Cmd/Ctrl-click directly selects deepest leaf `card_a` through two nested groups.
    click(&mut fx.engine, 150.0, 140.0, MOD_PRIMARY);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.card_a));

    // Releasing Cmd and clicking sibling `card_b` inside the same inner group selects `card_b`.
    click(&mut fx.engine, 300.0, 140.0, 0);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.card_b));

    // Clicking empty space exits group scope; next regular click selects `outer` again.
    click(&mut fx.engine, 20.0, 20.0, 0);
    assert!(fx.engine.selection.is_empty());
    click(&mut fx.engine, 150.0, 140.0, 0);
    assert!(fx.engine.selection.contains(&fx.outer));
}

fn assert_near(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-3,
        "expected {actual} to be near {expected}"
    );
}

#[test]
fn cmd_click_and_drag_moves_leaf_and_updates_parent_group_bounds() {
    let mut fx = setup_nested_groups();
    fx.engine.selection.insert(fx.outer.clone());
    let b_before = fx.engine.doc().nodes.get(&fx.card_b).unwrap().bounds;
    let c_before = fx.engine.doc().nodes.get(&fx.card_c).unwrap().bounds;
    let inner_before = fx.engine.doc().nodes.get(&fx.inner).unwrap().bounds;
    let outer_before = fx.engine.doc().nodes.get(&fx.outer).unwrap().bounds;

    // Cmd-click near `card_a`'s top-left corner (where `outer`'s NW handle sits) and drag +200px Y.
    drag(
        &mut fx.engine,
        (104.0, 104.0),
        (104.0, 304.0),
        MOD_PRIMARY,
        MOD_PRIMARY | MOD_SHIFT,
    );
    assert!(fx.engine.selection.contains(&fx.card_a));

    let a_after = fx.engine.doc().nodes.get(&fx.card_a).unwrap();
    assert_near(a_after.bounds.y, 300.0);
    assert_eq!(a_after.parent, Some(fx.inner.clone()));
    assert_eq!(
        fx.engine.doc().nodes.get(&fx.card_b).unwrap().bounds,
        b_before
    );
    assert_eq!(
        fx.engine.doc().nodes.get(&fx.card_c).unwrap().bounds,
        c_before
    );

    // Both Inner and Outer group bounds expand cleanly to enclose moved leaf `card_a`.
    assert_near(
        fx.engine.doc().nodes.get(&fx.inner).unwrap().bounds.height,
        280.0,
    );
    assert_near(
        fx.engine.doc().nodes.get(&fx.outer).unwrap().bounds.height,
        280.0,
    );

    // Selecting `outer` reflects the updated selection box, and single undo restores all bounds.
    fx.engine.selection.clear();
    fx.engine.selection.insert(fx.outer.clone());
    assert_near(
        fx.engine.selection_overlay().selection_box.unwrap().height,
        280.0,
    );

    assert!(fx.engine.undo());
    assert_near(
        fx.engine.doc().nodes.get(&fx.card_a).unwrap().bounds.y,
        100.0,
    );
    assert_eq!(
        fx.engine.doc().nodes.get(&fx.inner).unwrap().bounds,
        inner_before
    );
    assert_eq!(
        fx.engine.doc().nodes.get(&fx.outer).unwrap().bounds,
        outer_before
    );
    assert!(fx.engine.check_invariants().is_ok());
}

#[test]
fn cmd_shift_click_toggles_and_adds_leaves_across_groups() {
    let mut engine = CanvasEngine::new(BoardId("deep-select-cross-group".to_owned()));
    let card_a = engine
        .create_card(Rect::new(80.0, 80.0, 100.0, 80.0), "A")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(200.0, 80.0, 100.0, 80.0), "B")
        .unwrap();
    let card_c = engine
        .create_card(Rect::new(80.0, 240.0, 100.0, 80.0), "C")
        .unwrap();
    let card_d = engine
        .create_card(Rect::new(200.0, 240.0, 100.0, 80.0), "D")
        .unwrap();
    let card_e = engine
        .create_card(Rect::new(400.0, 80.0, 100.0, 80.0), "E")
        .unwrap();

    let _grp1 = group_nodes(&mut engine, &[card_a.clone(), card_b], 10);
    let _grp2 = group_nodes(&mut engine, &[card_c.clone(), card_d.clone()], 20);
    engine.selection.clear();

    // Select top-level `card_e`, then Cmd+Shift-click `card_a` (in grp1) and `card_c` (in grp2).
    click(&mut engine, 440.0, 110.0, 0);
    click(&mut engine, 120.0, 110.0, MOD_PRIMARY | MOD_SHIFT);
    click(&mut engine, 120.0, 270.0, MOD_PRIMARY | MOD_SHIFT);
    let expected_three = [card_a.clone(), card_c.clone(), card_e.clone()];
    assert_eq!(engine.selection.len(), expected_three.len());
    assert!(
        expected_three
            .iter()
            .all(|id| engine.selection.contains(id))
    );

    // Cmd+Shift-click `card_a` again toggles it off.
    click(&mut engine, 120.0, 110.0, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(engine.selection.len(), 2);
    assert!(!engine.selection.contains(&card_a));

    // Dragging `card_c` without modifiers moves BOTH `card_e` and `card_c` while leaving `card_d` stationary.
    let d_before = engine.doc().nodes.get(&card_d).unwrap().bounds;
    drag(&mut engine, (120.0, 270.0), (170.0, 270.0), 0, MOD_SHIFT);
    assert_near(engine.doc().nodes.get(&card_c).unwrap().bounds.x, 130.0);
    assert_near(engine.doc().nodes.get(&card_e).unwrap().bounds.x, 450.0);
    assert_eq!(engine.doc().nodes.get(&card_d).unwrap().bounds, d_before);
}

#[test]
fn cmd_shift_click_child_replaces_selected_ancestor_group() {
    let mut fx = setup_nested_groups();
    fx.engine.selection.insert(fx.outer.clone());
    click(&mut fx.engine, 150.0, 140.0, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.card_a));
    assert!(!fx.engine.selection.contains(&fx.outer));
}

#[test]
fn cmd_click_inside_section_and_group_selects_leaf_and_empty_clears() {
    let mut engine = CanvasEngine::new(BoardId("deep-select-section".to_owned()));
    let card_a = engine
        .create_card(Rect::new(120.0, 120.0, 100.0, 80.0), "S-A")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(260.0, 120.0, 100.0, 80.0), "S-B")
        .unwrap();
    let grp = group_nodes(&mut engine, &[card_a.clone(), card_b], 10);

    let sec_key = engine.handle_key_down(
        &KeyPress {
            key: "S",
            code: "KeyS",
            mods: MOD_SHIFT,
            now_ms: 20,
        },
        Vec2::new(1200.0, 800.0),
    );
    assert!(sec_key.handled);
    drag(&mut engine, (80.0, 80.0), (520.0, 360.0), 0, 0);
    let sec = engine.selection.iter().next().unwrap().clone();
    assert_eq!(engine.doc().nodes.get(&grp).unwrap().parent, Some(sec));

    // Regular click on `card_a` selects `grp`; Cmd-click selects `card_a` directly.
    engine.selection.clear();
    click(&mut engine, 160.0, 150.0, 0);
    assert!(engine.selection.contains(&grp));

    click(&mut engine, 160.0, 150.0, MOD_PRIMARY);
    assert_eq!(engine.selection.len(), 1);
    assert!(engine.selection.contains(&card_a));

    // Cmd-click on empty interior of the populated Section clears selection.
    click(&mut engine, 450.0, 300.0, MOD_PRIMARY);
    assert!(engine.selection.is_empty());
}

#[test]
fn cmd_marquee_deep_selects_and_cmd_hover_highlights_leaf() {
    let mut fx = setup_nested_groups();

    // Regular hover over `card_a` outlines `outer` (width = 440); Cmd-hover outlines `card_a` (width = 120).
    fx.engine
        .pointer_hover_unified_mods(Vec2::new(150.0, 140.0), 0);
    assert!((fx.engine.selection_overlay().hover_box.unwrap().width - 440.0).abs() < 1e-3);

    fx.engine
        .pointer_hover_unified_mods(Vec2::new(150.0, 140.0), MOD_PRIMARY);
    assert!((fx.engine.selection_overlay().hover_box.unwrap().width - 120.0).abs() < 1e-3);

    // Even when `outer` is selected, Cmd-hover near `card_a`'s edge outlines `card_a` and avoids resize cursor.
    fx.engine.selection.insert(fx.outer.clone());
    fx.engine
        .pointer_hover_unified_mods(Vec2::new(102.0, 140.0), MOD_PRIMARY);
    let overlay = fx.engine.selection_overlay();
    assert!((overlay.hover_box.unwrap().width - 120.0).abs() < 1e-3);
    assert_eq!(overlay.hover_cursor, "default");

    // Regular marquee selects `outer`; Cmd-marquee selects leaves `card_a` and `card_b` directly.
    fx.engine.selection.clear();
    drag(&mut fx.engine, (90.0, 90.0), (390.0, 190.0), 0, 0);
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.outer));

    drag(
        &mut fx.engine,
        (90.0, 90.0),
        (390.0, 190.0),
        MOD_PRIMARY,
        MOD_PRIMARY,
    );
    assert_eq!(fx.engine.selection.len(), 2);
    assert!(fx.engine.selection.contains(&fx.card_a));
    assert!(fx.engine.selection.contains(&fx.card_b));
}

#[test]
fn double_click_drill_in_still_steps_through_nested_groups() {
    let mut fx = setup_nested_groups();

    assert!(
        fx.engine
            .begin_editing_at(Vec2::new(150.0, 140.0))
            .is_none()
    );
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.inner));

    assert!(
        fx.engine
            .begin_editing_at(Vec2::new(150.0, 140.0))
            .is_none()
    );
    assert_eq!(fx.engine.selection.len(), 1);
    assert!(fx.engine.selection.contains(&fx.card_a));

    assert!(
        fx.engine
            .begin_editing_at(Vec2::new(150.0, 140.0))
            .is_some()
    );
    fx.engine.end_editing();
}
