use canvas_engine::{ActionId, CanvasEngine, ToolState, WidgetCreateSpec};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardStyle, Command, ConnectorCap, ConnectorEndpoint, InkPointDelta,
    InkStroke, MediaSource, Node, NodeId, NodeKind, NodeTransform, TextAlign, TextFont, TextSizing,
};
use proptest::prelude::*;
use std::collections::BTreeMap;

const VP: Vec2 = Vec2::new(1280.0, 800.0);
const FAKE_SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn cfg() -> ProptestConfig {
    ProptestConfig {
        cases: 128,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

const MUT_ACTIONS: &[ActionId] = &[
    ActionId::GroupSelection,
    ActionId::UngroupSelection,
    ActionId::DeleteSelection,
    ActionId::DuplicateSelection,
    ActionId::CutSelection,
    ActionId::AlignLeft,
    ActionId::AlignCenter,
    ActionId::AlignRight,
    ActionId::AlignTop,
    ActionId::AlignMiddle,
    ActionId::AlignBottom,
    ActionId::DistributeHorizontal,
    ActionId::DistributeVertical,
    ActionId::BringForward,
    ActionId::SendBackward,
    ActionId::ToggleLock,
    ActionId::ToggleAspectLock,
    ActionId::UnlockAllMedia,
    ActionId::CycleConnectorCaps,
];

#[derive(Debug, Clone)]
enum EngineOp {
    CreateCard {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        loose: bool,
    },
    CreateSection {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    },
    CreateConnector {
        start_idx: u8,
        end_idx: u8,
        auto_bind: bool,
    },
    CreateInk {
        x: f64,
        y: f64,
        dx: f32,
        dy: f32,
    },
    CreateMedia {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        locked: bool,
    },
    CreateWidget {
        x: f64,
        y: f64,
    },
    SelectMask(u16),
    SelectAll,
    Action(u8),
    CopyPaste,
    Nudge {
        dx: f64,
        dy: f64,
    },
    TransformOne {
        idx: u8,
        dx: f64,
        dy: f64,
        dw: f64,
        dh: f64,
        rot: f64,
    },
    StyleFont(u8),
    StyleAlign(u8),
    StyleInkWidth(f32),
    Undo,
    Redo,
}

fn coord() -> impl Strategy<Value = f64> {
    (-400_i32..=400_i32).prop_map(f64::from)
}

fn size_dim() -> impl Strategy<Value = f64> {
    (120_i32..=320_i32).prop_map(f64::from)
}

fn engine_op_strategy() -> impl Strategy<Value = EngineOp> {
    prop_oneof![
        3 => (coord(), coord(), size_dim(), size_dim(), any::<bool>())
            .prop_map(|(x, y, w, h, loose)| EngineOp::CreateCard { x, y, w, h, loose }),
        2 => (coord(), coord(), size_dim(), size_dim())
            .prop_map(|(x, y, w, h)| EngineOp::CreateSection { x, y, w, h }),
        2 => (0_u8..12, 0_u8..12, any::<bool>())
            .prop_map(|(s, e, a)| EngineOp::CreateConnector { start_idx: s, end_idx: e, auto_bind: a }),
        2 => (coord(), coord(), -120_i16..=120_i16, -120_i16..=120_i16)
            .prop_map(|(x, y, dx, dy)| EngineOp::CreateInk { x, y, dx: f32::from(dx), dy: f32::from(dy) }),
        2 => (coord(), coord(), size_dim(), size_dim(), any::<bool>())
            .prop_map(|(x, y, w, h, locked)| EngineOp::CreateMedia { x, y, w, h, locked }),
        1 => (coord(), coord()).prop_map(|(x, y)| EngineOp::CreateWidget { x, y }),
        4 => any::<u16>().prop_map(EngineOp::SelectMask),
        1 => Just(EngineOp::SelectAll),
        6 => (0_u8..19).prop_map(EngineOp::Action),
        1 => Just(EngineOp::CopyPaste),
        2 => (-60_i16..=60_i16, -60_i16..=60_i16)
            .prop_map(|(dx, dy)| EngineOp::Nudge { dx: f64::from(dx), dy: f64::from(dy) }),
        2 => (0_u8..12, -50_i16..=50_i16, -50_i16..=50_i16, -40_i16..=80_i16, -40_i16..=80_i16, -3_i8..=3_i8)
            .prop_map(|(idx, dx, dy, dw, dh, rot)| EngineOp::TransformOne {
                idx,
                dx: f64::from(dx),
                dy: f64::from(dy),
                dw: f64::from(dw),
                dh: f64::from(dh),
                rot: f64::from(rot) * 0.4,
            }),
        1 => (0_u8..5).prop_map(EngineOp::StyleFont),
        1 => (0_u8..3).prop_map(EngineOp::StyleAlign),
        1 => (-2_i8..=2_i8).prop_map(|d| EngineOp::StyleInkWidth(f32::from(d))),
        2 => Just(EngineOp::Undo),
        2 => Just(EngineOp::Redo),
    ]
}

fn sorted_ids(engine: &CanvasEngine) -> Vec<NodeId> {
    engine.doc().nodes.keys().cloned().collect()
}

fn assert_connectors_valid(nodes: &BTreeMap<NodeId, Node>, context: &str) {
    for (id, node) in nodes {
        let NodeKind::Connector { start, end, .. } = &node.kind else {
            continue;
        };
        for ep in [start, end] {
            if let ConnectorEndpoint::Bound { node_id, .. } = ep {
                assert_ne!(node_id, id, "{context}: self-bound connector {id:?}");
                assert!(
                    nodes.contains_key(node_id),
                    "{context}: connector {id:?} bound to missing {node_id:?}"
                );
            }
        }
    }
}

fn assert_engine_consistent(engine: &CanvasEngine, context: &str) {
    assert!(
        engine.check_invariants().is_ok(),
        "{context}: invariant violation: {:?}",
        engine.check_invariants().err()
    );
    let nodes = &engine.doc().nodes;
    for sid in &engine.selection {
        assert!(
            nodes.contains_key(sid),
            "{context}: dangling selection id {sid:?}"
        );
    }
    if let ToolState::EditingText { node_id, .. } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. })),
            "{context}: dangling EditingText node {node_id:?}"
        );
    }
    if let ToolState::InteractingWidget { node_id } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. })),
            "{context}: dangling InteractingWidget node {node_id:?}"
        );
    }
    assert_connectors_valid(nodes, context);
}

fn dispatch_node(
    engine: &mut CanvasEngine,
    seq: &mut u64,
    prefix: &str,
    bounds: Rect,
    kind: NodeKind,
) {
    *seq += 1;
    let node = Node {
        id: NodeId(format!("{prefix}-p-{seq}")),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: format!("p{seq:06}"),
        kind,
        extra: BTreeMap::new(),
    };
    let _ = engine.dispatch(&Command::CreateNode {
        node,
        agent_turn: None,
    });
}

fn create_ink_node(engine: &mut CanvasEngine, seq: &mut u64, x: f64, y: f64, delta: (f32, f32)) {
    let (dx, dy) = delta;
    let origin = Vec2::new(x, y);
    let end = Vec2::new(x + f64::from(dx), y + f64::from(dy));
    let pt = |px, py, dt_ms| InkPointDelta {
        dx: px,
        dy: py,
        dt_ms,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
    };
    let stroke = InkStroke {
        origin,
        created_at_ms: 1000,
        color: Oklch::new(0.3, 0.0, 0.0, 1.0),
        base_width: 3.0,
        points: vec![pt(0.0, 0.0, 0), pt(dx, dy, 16)],
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let bounds = Rect::new(
        origin.x.min(end.x) - 2.0,
        origin.y.min(end.y) - 2.0,
        (origin.x - end.x).abs().max(4.0) + 4.0,
        (origin.y - end.y).abs().max(4.0) + 4.0,
    );
    dispatch_node(engine, seq, "ink", bounds, NodeKind::Ink(stroke));
}

fn create_node_helper(engine: &mut CanvasEngine, seq: &mut u64, op: &EngineOp) {
    match op {
        EngineOp::CreateCard { x, y, w, h, loose } => {
            let style = if *loose {
                CardStyle::loose(TextSizing::AutoWidth)
            } else {
                CardStyle::card()
            };
            let _ = engine.create_styled_card(Rect::new(*x, *y, *w, *h), "Note", style);
        }
        EngineOp::CreateSection { x, y, w, h } => {
            let kind = NodeKind::Section {
                title: "Sec".to_owned(),
                fill: Oklch::new(0.65, 0.08, 220.0, 0.16),
                is_hidden: false,
            };
            dispatch_node(engine, seq, "sec", Rect::new(*x, *y, *w, *h), kind);
        }
        EngineOp::CreateMedia { x, y, w, h, locked } => {
            let kind = NodeKind::Media {
                source: MediaSource::Image {
                    blob: BlobHash(FAKE_SHA.to_owned()),
                    mime: "image/png".to_owned(),
                },
                is_locked: *locked,
                crop: None,
                frame: canvas_schema::MediaFrame::None,
            };
            dispatch_node(engine, seq, "media", Rect::new(*x, *y, *w, *h), kind);
        }
        EngineOp::CreateInk { x, y, dx, dy } => create_ink_node(engine, seq, *x, *y, (*dx, *dy)),
        EngineOp::CreateWidget { x, y } => {
            let _ = engine.create_widget(
                Rect::new(*x, *y, 240.0, 160.0),
                WidgetCreateSpec {
                    bundle_id: "test.widget".to_owned(),
                    title: Some("W".to_owned()),
                    html: Some("<div>hi</div>".to_owned()),
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            );
        }
        EngineOp::CreateConnector {
            start_idx,
            end_idx,
            auto_bind,
        } => {
            create_connector(engine, seq, *start_idx, *end_idx, *auto_bind);
        }
        _ => {}
    }
}

fn create_connector(
    engine: &mut CanvasEngine,
    seq: &mut u64,
    start_idx: u8,
    end_idx: u8,
    auto_bind: bool,
) {
    let ids = sorted_ids(engine);
    let pick_ep = |idx: u8, fallback: Vec2| {
        if ids.is_empty() || idx % 3 == 0 {
            return ConnectorEndpoint::Free { pos: fallback };
        }
        let Some(target) = ids.get(usize::from(idx) % ids.len()) else {
            return ConnectorEndpoint::Free { pos: fallback };
        };
        let ok = engine
            .doc()
            .nodes
            .get(target)
            .is_some_and(|n| !matches!(n.kind, NodeKind::Connector { .. } | NodeKind::Group));
        if !ok {
            return ConnectorEndpoint::Free { pos: fallback };
        }
        if auto_bind {
            ConnectorEndpoint::bound_auto(target.clone())
        } else {
            ConnectorEndpoint::bound_fixed(target.clone(), Vec2::new(0.5, 0.0))
        }
    };
    let start = pick_ep(start_idx, Vec2::new(f64::from(start_idx) * 20.0, 0.0));
    let end = pick_ep(end_idx, Vec2::new(f64::from(end_idx) * 25.0 + 40.0, 80.0));
    dispatch_node(
        engine,
        seq,
        "conn",
        Rect::new(0.0, 0.0, 80.0, 80.0),
        NodeKind::Connector {
            start,
            end,
            color: Oklch::new(0.45, 0.0, 0.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: None,
            routing: canvas_schema::ConnectorRouting::default(),
        },
    );
}

const STYLE_FONTS: &[TextFont] = &[
    TextFont::Serif,
    TextFont::Sans,
    TextFont::Rounded,
    TextFont::Sketch,
    TextFont::Mono,
];
const STYLE_ALIGNS: &[TextAlign] = &[TextAlign::Left, TextAlign::Center, TextAlign::Right];

fn transform_one_node(engine: &mut CanvasEngine, op: &EngineOp) {
    let EngineOp::TransformOne {
        idx,
        dx,
        dy,
        dw,
        dh,
        rot,
    } = op
    else {
        return;
    };
    let ids = sorted_ids(engine);
    if let Some(id) = ids.get(usize::from(*idx) % ids.len().max(1))
        && let Some(node) = engine.doc().nodes.get(id)
        && !node.is_locked()
    {
        let bounds = Rect::new(
            node.bounds.x + dx,
            node.bounds.y + dy,
            (node.bounds.width + dw).max(32.0),
            (node.bounds.height + dh).max(32.0),
        );
        let _ = engine.dispatch(&Command::TransformNodes {
            updates: vec![NodeTransform {
                id: id.clone(),
                bounds,
                rotation_rad: *rot,
            }],
            agent_turn: None,
        });
    }
}

fn apply_op(engine: &mut CanvasEngine, seq: &mut u64, op: &EngineOp) {
    match op {
        EngineOp::CreateCard { .. }
        | EngineOp::CreateSection { .. }
        | EngineOp::CreateConnector { .. }
        | EngineOp::CreateInk { .. }
        | EngineOp::CreateMedia { .. }
        | EngineOp::CreateWidget { .. } => create_node_helper(engine, seq, op),
        EngineOp::SelectMask(mask) => {
            engine.selection = sorted_ids(engine)
                .into_iter()
                .enumerate()
                .filter(|(i, _)| *i < 16 && ((*mask >> i) & 1) == 1)
                .map(|(_, id)| id)
                .collect();
        }
        EngineOp::SelectAll => {
            let _ = engine.run_action(ActionId::SelectAll, VP);
        }
        EngineOp::Action(i) => {
            if let Some(&id) = MUT_ACTIONS.get(usize::from(*i) % MUT_ACTIONS.len()) {
                let _ = engine.run_action(id, VP);
            }
        }
        EngineOp::CopyPaste => {
            let _ = engine.run_action(ActionId::CopySelection, VP);
            let _ = engine.run_action(ActionId::PasteSelection, VP);
        }
        EngineOp::Nudge { dx, dy } => {
            let ids: Vec<NodeId> = engine
                .selection
                .iter()
                .filter(|id| engine.doc().nodes.get(*id).is_some_and(|n| !n.is_locked()))
                .cloned()
                .collect();
            if !ids.is_empty() {
                let _ = engine.dispatch(&Command::TranslateNodes {
                    ids,
                    delta: Vec2::new(*dx, *dy),
                    agent_turn: None,
                });
            }
        }
        EngineOp::TransformOne { .. } => transform_one_node(engine, op),
        EngineOp::StyleFont(i) => {
            if let Some(&font) = STYLE_FONTS.get(usize::from(*i) % STYLE_FONTS.len()) {
                engine.set_selection_font(font);
            }
        }
        EngineOp::StyleAlign(i) => {
            if let Some(&align) = STYLE_ALIGNS.get(usize::from(*i) % STYLE_ALIGNS.len()) {
                engine.set_selection_align(align);
            }
        }
        EngineOp::StyleInkWidth(d) => engine.adjust_selection_ink_width(*d),
        EngineOp::Undo => {
            let _ = engine.undo();
        }
        EngineOp::Redo => {
            let _ = engine.redo();
        }
    }
}

proptest! {
    #![proptest_config(cfg())]

    #[test]
    fn undo_redo_exact_algebra_and_unwind(ops in prop::collection::vec(engine_op_strategy(), 1..24)) {
        let mut engine = CanvasEngine::new(BoardId("prop-undo".to_owned()));
        let mut seq = 0_u64;

        for (step, op) in ops.iter().enumerate() {
            let before_nodes = engine.doc().nodes.clone();
            apply_op(&mut engine, &mut seq, op);
            assert_engine_consistent(&engine, &format!("after step {step} ({op:?})"));

            if !matches!(op, EngineOp::Undo | EngineOp::Redo) && engine.doc().nodes != before_nodes {
                let after_nodes = engine.doc().nodes.clone();
                prop_assert!(engine.undo(), "step {step} ({op:?}) mutated doc without undo entry");
                assert_engine_consistent(&engine, &format!("after 1-step undo of step {step}"));
                prop_assert_eq!(&engine.doc().nodes, &before_nodes);

                prop_assert!(engine.redo());
                assert_engine_consistent(&engine, &format!("after 1-step redo of step {step}"));
                prop_assert_eq!(&engine.doc().nodes, &after_nodes);
            }
        }

        let final_nodes = engine.doc().nodes.clone();
        let mut unwound = 0_usize;
        while engine.undo() {
            unwound += 1;
            assert_engine_consistent(&engine, "during full unwind");
            prop_assert!(unwound <= 256);
        }
        for _ in 0..unwound {
            prop_assert!(engine.redo());
            assert_engine_consistent(&engine, "during full rewind");
        }
        prop_assert_eq!(&engine.doc().nodes, &final_nodes);
    }
}
