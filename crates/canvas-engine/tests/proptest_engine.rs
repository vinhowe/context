mod common;

use canvas_engine::{ActionId, CanvasEngine, KeyPress, ToolMode, WidgetCreateSpec};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, CardStyle, ClientId, Command, ConnectorEndpoint, EraserMode, InputEvent,
    Node, NodeId, NodeKind, NodeOp, NodeTransform, OpId, SyncServerMsg, TextAlign, TextFont,
    TextSizing,
};
use canvas_sync::{TextCrdt, Utf16Splice};
use common::{
    VP, assert_engine_consistent, assert_frame_finite, make_connector, make_ink_line, make_media,
    make_section, select_mask, stylus,
};
use proptest::prelude::*;
use std::collections::{BTreeMap, BTreeSet};

fn cfg() -> ProptestConfig {
    ProptestConfig {
        cases: 128,
        failure_persistence: None,
        ..ProptestConfig::default()
    }
}

fn coord() -> impl Strategy<Value = f64> {
    (-400_i32..=400_i32).prop_map(f64::from)
}

fn size_dim() -> impl Strategy<Value = f64> {
    (120_i32..=320_i32).prop_map(f64::from)
}

const HIER_ACTIONS: &[ActionId] = &[
    ActionId::SelectAll,
    ActionId::GroupSelection,
    ActionId::UngroupSelection,
    ActionId::DeleteSelection,
    ActionId::CutSelection,
    ActionId::DuplicateSelection,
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
];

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

const CHAOS_TOOLS: &[ToolMode] = &[
    ToolMode::Select,
    ToolMode::Hand,
    ToolMode::Text,
    ToolMode::Card,
    ToolMode::Ink,
    ToolMode::Eraser,
    ToolMode::Lasso,
    ToolMode::Section,
    ToolMode::Connector,
];

const CHAOS_KEYS: &[&str] = &[
    "Escape",
    "Backspace",
    "KeyV",
    "KeyP",
    "KeyE",
    "KeyA",
    "ArrowLeft",
    "Enter",
];

const STYLE_FONTS: &[TextFont] = &[
    TextFont::Serif,
    TextFont::Sans,
    TextFont::Rounded,
    TextFont::Sketch,
    TextFont::Mono,
];
const STYLE_ALIGNS: &[TextAlign] = &[TextAlign::Left, TextAlign::Center, TextAlign::Right];

#[derive(Debug, Clone)]
enum HierOp {
    SelectMask(u16),
    Action(u8),
    CopyPaste,
    DragLocked,
    EraseSweep(bool),
    Undo,
}

fn hier_op_strategy() -> impl Strategy<Value = HierOp> {
    prop_oneof![
        4 => any::<u16>().prop_map(HierOp::SelectMask),
        10 => (0_u8..16).prop_map(HierOp::Action),
        2 => Just(HierOp::CopyPaste),
        1 => Just(HierOp::DragLocked),
        2 => any::<bool>().prop_map(HierOp::EraseSweep),
        1 => Just(HierOp::Undo),
    ]
}

fn apply_hier_op(engine: &mut CanvasEngine, op: &HierOp) {
    match op {
        HierOp::SelectMask(mask) => select_mask(engine, *mask),
        HierOp::Action(i) => {
            if let Some(&id) = HIER_ACTIONS.get(usize::from(*i) % HIER_ACTIONS.len()) {
                let _ = engine.run_action(id, VP);
            }
        }
        HierOp::CopyPaste => {
            let _ = engine.run_action(ActionId::CopySelection, VP);
            let _ = engine.run_action(ActionId::PasteSelection, VP);
        }
        HierOp::DragLocked => {
            engine.set_tool_mode(ToolMode::Select);
            engine.select_pointer_down(Vec2::new(60.0, 60.0), false);
            engine.select_pointer_move(Vec2::new(260.0, 260.0), false);
            engine.select_pointer_up(Vec2::new(260.0, 260.0));
        }
        HierOp::EraseSweep(whole) => {
            engine.prefs.eraser_mode = if *whole {
                EraserMode::WholeStroke
            } else {
                EraserMode::VectorSplit
            };
            engine.set_tool_mode(ToolMode::Eraser);
            let s0 = stylus(Vec2::new(10.0, 10.0), 1, 0.5, false);
            let s1 = stylus(Vec2::new(400.0, 400.0), 16, 0.5, false);
            engine.pointer_down_unified(s0, 0, false);
            engine.pointer_move_unified(&[s1], 0);
            engine.pointer_up_unified(s1);
            engine.set_tool_mode(ToolMode::Select);
        }
        HierOp::Undo => {
            let _ = engine.undo();
        }
    }
}

fn chaotic_f64() -> impl Strategy<Value = f64> {
    prop_oneof![
        4 => -5000.0_f64..=5000.0_f64,
        1 => Just(0.0_f64),
        1 => Just(-0.0_f64),
        1 => Just(1e-12_f64),
        1 => Just(1e12_f64),
        1 => Just(-1e12_f64),
        1 => Just(f64::NAN),
        1 => Just(f64::INFINITY),
        1 => Just(f64::NEG_INFINITY),
    ]
}

fn chaotic_vec2() -> impl Strategy<Value = Vec2> {
    (chaotic_f64(), chaotic_f64()).prop_map(|(x, y)| Vec2::new(x, y))
}

fn chaotic_f32() -> impl Strategy<Value = f32> {
    prop_oneof![
        3 => -10.0_f32..=10.0_f32,
        1 => Just(f32::NAN),
        1 => Just(f32::INFINITY),
        1 => Just(f32::NEG_INFINITY),
    ]
}

#[derive(Debug, Clone)]
enum ChaosStep {
    SetTool(u8),
    Pan(Vec2),
    Zoom(Vec2, f64),
    Down(Vec2, f32, u8, bool),
    Move(Vec2, f32, u8, bool),
    Up(Vec2, f32),
    Hover(Vec2, u8),
    Cancel,
    SetDpr(f64),
    PrepareFrame(Vec2),
    Key(u8),
    Undo,
    Redo,
}

fn chaos_step_strategy() -> impl Strategy<Value = ChaosStep> {
    prop_oneof![
        2 => (0_u8..9).prop_map(ChaosStep::SetTool),
        2 => chaotic_vec2().prop_map(ChaosStep::Pan),
        2 => (chaotic_vec2(), chaotic_f64()).prop_map(|(a, f)| ChaosStep::Zoom(a, f)),
        3 => (chaotic_vec2(), chaotic_f32(), 0_u8..16, any::<bool>())
            .prop_map(|(s, p, m, fp)| ChaosStep::Down(s, p, m, fp)),
        3 => (chaotic_vec2(), chaotic_f32(), 0_u8..16, any::<bool>())
            .prop_map(|(s, p, m, pred)| ChaosStep::Move(s, p, m, pred)),
        2 => (chaotic_vec2(), chaotic_f32()).prop_map(|(s, p)| ChaosStep::Up(s, p)),
        2 => (chaotic_vec2(), 0_u8..16).prop_map(|(s, m)| ChaosStep::Hover(s, m)),
        1 => Just(ChaosStep::Cancel),
        1 => chaotic_f64().prop_map(ChaosStep::SetDpr),
        2 => chaotic_vec2().prop_map(ChaosStep::PrepareFrame),
        2 => (0_u8..8).prop_map(ChaosStep::Key),
        1 => Just(ChaosStep::Undo),
        1 => Just(ChaosStep::Redo),
    ]
}

fn apply_chaos_step(engine: &mut CanvasEngine, step: &ChaosStep, ts: i64) {
    match step {
        ChaosStep::SetTool(i) => {
            if let Some(&mode) = CHAOS_TOOLS.get(usize::from(*i) % CHAOS_TOOLS.len()) {
                engine.set_tool_mode(mode);
            }
        }
        ChaosStep::Pan(delta) => engine.handle_input(&InputEvent::Pan { delta: *delta }),
        ChaosStep::Zoom(anchor, factor) => engine.handle_input(&InputEvent::Zoom {
            screen_anchor: *anchor,
            factor: *factor,
        }),
        ChaosStep::Down(screen, pressure, mods, force_pan) => {
            engine.pointer_down_unified(stylus(*screen, ts, *pressure, false), *mods, *force_pan);
        }
        ChaosStep::Move(screen, pressure, mods, is_predicted) => {
            engine.pointer_move_unified(&[stylus(*screen, ts, *pressure, *is_predicted)], *mods);
        }
        ChaosStep::Up(screen, pressure) => {
            engine.pointer_up_unified(stylus(*screen, ts, *pressure, false));
        }
        ChaosStep::Hover(screen, mods) => engine.pointer_hover_unified_mods(*screen, *mods),
        ChaosStep::Cancel => engine.handle_input(&InputEvent::PointerCancel),
        ChaosStep::SetDpr(dpr) => engine.set_dpr(*dpr),
        ChaosStep::PrepareFrame(vp) => {
            let frame = engine.prepare_frame(*vp);
            assert_frame_finite(&frame, "chaos prepare_frame");
        }
        ChaosStep::Key(i) => {
            if let Some(&code) = CHAOS_KEYS.get(usize::from(*i) % CHAOS_KEYS.len()) {
                let press = KeyPress {
                    key: "",
                    code,
                    mods: 0,
                    now_ms: ts,
                };
                let _ = engine.handle_key_down(&press, VP);
            }
        }
        ChaosStep::Undo => {
            let _ = engine.undo();
        }
        ChaosStep::Redo => {
            let _ = engine.redo();
        }
    }
}

fn utf16_splice_model(text: &str, start: usize, del_len: usize, insert: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let len = units.len();
    let s = start.min(len);
    let e = s.saturating_add(del_len).min(len);
    let align_left = |idx: usize| -> usize {
        if idx > 0
            && units
                .get(idx)
                .is_some_and(|u| (0xDC00..=0xDFFF).contains(u))
        {
            idx - 1
        } else {
            idx
        }
    };
    let s_ok = align_left(s);
    let e_ok = align_left(e).max(s_ok);
    let mut out = Vec::with_capacity(s_ok + insert.encode_utf16().count() + (len - e_ok));
    if let Some(prefix) = units.get(..s_ok) {
        out.extend_from_slice(prefix);
    }
    out.extend(insert.encode_utf16());
    if let Some(suffix) = units.get(e_ok..) {
        out.extend_from_slice(suffix);
    }
    String::from_utf16_lossy(&out)
}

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

fn apply_engine_op(engine: &mut CanvasEngine, seq: &mut u64, op: &EngineOp) {
    let mut next_id = |prefix: &str| {
        *seq += 1;
        (format!("{prefix}-p-{seq}"), format!("p{seq:06}"))
    };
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
            let (id, z) = next_id("sec");
            let _ = engine.dispatch(&Command::CreateNode {
                node: make_section(&id, Rect::new(*x, *y, *w, *h), &z),
                agent_turn: None,
            });
        }
        EngineOp::CreateMedia { x, y, w, h, locked } => {
            let (id, z) = next_id("media");
            let _ = engine.dispatch(&Command::CreateNode {
                node: make_media(&id, Rect::new(*x, *y, *w, *h), &z, *locked),
                agent_turn: None,
            });
        }
        EngineOp::CreateInk { x, y, dx, dy } => {
            let (id, z) = next_id("ink");
            let _ = engine.dispatch(&Command::CreateNode {
                node: make_ink_line(&id, Vec2::new(*x, *y), *dx, *dy, &z),
                agent_turn: None,
            });
        }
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
            let ids: Vec<NodeId> = engine.doc().nodes.keys().cloned().collect();
            let pick_ep = |idx: u8, fallback: Vec2| {
                if ids.is_empty() || idx % 3 == 0 {
                    return ConnectorEndpoint::Free { pos: fallback };
                }
                let Some(target) = ids.get(usize::from(idx) % ids.len()) else {
                    return ConnectorEndpoint::Free { pos: fallback };
                };
                let ok = engine.doc().nodes.get(target).is_some_and(|n| {
                    !matches!(n.kind, NodeKind::Connector { .. } | NodeKind::Group)
                });
                if !ok {
                    return ConnectorEndpoint::Free { pos: fallback };
                }
                if *auto_bind {
                    ConnectorEndpoint::bound_auto(target.clone())
                } else {
                    ConnectorEndpoint::bound_fixed(target.clone(), Vec2::new(0.5, 0.0))
                }
            };
            let start = pick_ep(*start_idx, Vec2::new(f64::from(*start_idx) * 20.0, 0.0));
            let end = pick_ep(*end_idx, Vec2::new(f64::from(*end_idx) * 25.0 + 40.0, 80.0));
            let (id, z) = next_id("conn");
            let _ = engine.dispatch(&Command::CreateNode {
                node: make_connector(&id, start, end, &z, None),
                agent_turn: None,
            });
        }
        EngineOp::SelectMask(mask) => select_mask(engine, *mask),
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
        EngineOp::TransformOne {
            idx,
            dx,
            dy,
            dw,
            dh,
            rot,
        } => {
            let ids: Vec<NodeId> = engine.doc().nodes.keys().cloned().collect();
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
    fn locked_media_hierarchy_and_unique_z_order_invariants(
        ops in prop::collection::vec(hier_op_strategy(), 1..26),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-hier".to_owned()));
        let locked_id = NodeId("locked-bg".to_owned());
        let locked_node = make_media("locked-bg", Rect::new(20.0, 20.0, 240.0, 180.0), "a00001", true);
        engine.dispatch(&Command::CreateNode { node: locked_node.clone(), agent_turn: None }).expect("locked");
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_media("free-img", Rect::new(300.0, 40.0, 180.0, 120.0), "a00002", false),
            agent_turn: None,
        });
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_section("sec-1", Rect::new(10.0, 260.0, 420.0, 280.0), "000001"),
            agent_turn: None,
        });
        for i in 0..4 {
            let _ = engine.create_card(Rect::new(60.0 + f64::from(i) * 140.0, 300.0, 120.0, 80.0), "Card");
        }
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_ink_line("ink-1", Vec2::new(50.0, 50.0), 200.0, 200.0, "a00003"),
            agent_turn: None,
        });

        let mut saw_split_erase = false;
        for (idx, op) in ops.iter().enumerate() {
            if matches!(op, HierOp::EraseSweep(false)) {
                saw_split_erase = true;
            }
            apply_hier_op(&mut engine, op);
            assert_engine_consistent(&engine, &format!("step {idx} ({op:?})"));
            prop_assert_eq!(engine.doc().nodes.get(&locked_id), Some(&locked_node));

            if matches!(op, HierOp::CopyPaste) {
                let valid = engine
                    .doc()
                    .nodes
                    .values()
                    .filter(|n| matches!(n.kind, NodeKind::Section { .. }) && n.parent.is_some())
                    .all(|n| n.parent.as_ref().is_some_and(|p| engine.doc().nodes.contains_key(p)));
                prop_assert!(valid);
            }
            if !saw_split_erase {
                let mut seen_z = BTreeSet::new();
                for n in engine.doc().nodes.values() {
                    prop_assert!(seen_z.insert(n.z_order.as_str()), "step {idx} ({op:?}) dup z {:?}", n.z_order);
                }
            }
        }
    }

    #[test]
    fn connector_binding_routing_and_target_delete_invariants(
        ax in -300_i16..=300_i16,
        ay in -300_i16..=300_i16,
        bx in -300_i16..=300_i16,
        by in -300_i16..=300_i16,
        rot_a in -6_i8..=6_i8,
        rot_b in -6_i8..=6_i8,
        auto_a in any::<bool>(),
        auto_b in any::<bool>(),
        delete_first in any::<bool>(),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-conn".to_owned()));
        let a = engine
            .create_styled_card(Rect::new(f64::from(ax), f64::from(ay), 180.0, 90.0), "Alpha\nTwo", CardStyle::card())
            .expect("card a");
        let b = engine
            .create_styled_card(
                Rect::new(f64::from(bx), f64::from(by), 160.0, 80.0),
                "Beta",
                CardStyle::loose(TextSizing::AutoWidth),
            )
            .expect("card b");
        let _ = engine.dispatch(&Command::TransformNodes {
            updates: vec![
                NodeTransform {
                    id: a.clone(),
                    bounds: Rect::new(f64::from(ax), f64::from(ay), 180.0, 90.0),
                    rotation_rad: f64::from(rot_a) * 0.5,
                },
                NodeTransform {
                    id: b.clone(),
                    bounds: Rect::new(f64::from(bx), f64::from(by), 160.0, 80.0),
                    rotation_rad: f64::from(rot_b) * 0.5,
                },
            ],
            agent_turn: None,
        });

        let self_conn = make_connector(
            "self-c",
            ConnectorEndpoint::bound_auto(NodeId("self-c".to_owned())),
            ConnectorEndpoint::Free { pos: Vec2::new(0.0, 0.0) },
            "z00010",
            Some("edge"),
        );
        let self_res = engine.dispatch(&Command::CreateNode { node: self_conn, agent_turn: None });
        prop_assert!(self_res.is_err());

        let ep_a = if auto_a { ConnectorEndpoint::bound_auto(a.clone()) } else { ConnectorEndpoint::bound_fixed(a.clone(), Vec2::new(1.0, 0.5)) };
        let ep_b = if auto_b { ConnectorEndpoint::bound_auto(b.clone()) } else { ConnectorEndpoint::bound_fixed(b.clone(), Vec2::new(0.0, 0.5)) };
        let cid = NodeId("conn-1".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: make_connector("conn-1", ep_a.clone(), ep_b.clone(), "z00020", Some("edge")),
                agent_turn: None,
            })
            .expect("bound connector");

        let _ = engine.apply_text_splice(
            &a,
            &Utf16Splice { utf16_start: 0, utf16_delete_len: 0, insert_text: "Extra\n".to_owned() },
            6,
        );
        engine.set_selection_font(TextFont::Serif);
        engine.selection.insert(cid.clone());

        for vc in engine.visible_connectors(VP) {
            prop_assert!(vc.mid_x.is_finite() && vc.mid_y.is_finite());
        }
        if let Some(ch) = engine.selection_overlay().connector_handles {
            prop_assert!(ch.start.is_finite() && ch.end.is_finite());
            prop_assert!(ch.start_bound && ch.end_bound);
        }
        assert_frame_finite(&engine.prepare_frame(VP), "connector frame");
        prop_assert!(!engine.semantic_tree().reading_order.is_empty());

        let victim = if delete_first { a.clone() } else { b.clone() };
        engine.dispatch(&Command::DeleteNodes { ids: vec![victim], agent_turn: None }).expect("del");
        prop_assert!(engine.check_invariants().is_ok());
        if let Some(Node { kind: NodeKind::Connector { start, end, .. }, .. }) = engine.doc().nodes.get(&cid) {
            let detached = if delete_first { start } else { end };
            match detached {
                ConnectorEndpoint::Free { pos } => prop_assert!(pos.is_finite()),
                ConnectorEndpoint::Bound { .. } => prop_assert!(false, "endpoint stayed bound"),
            }
        }
        prop_assert!(engine.undo());
        prop_assert!(engine.check_invariants().is_ok());
        if let Some(Node { kind: NodeKind::Connector { start, end, .. }, .. }) = engine.doc().nodes.get(&cid) {
            prop_assert_eq!(start, &ep_a);
            prop_assert_eq!(end, &ep_b);
        }
    }

    #[test]
    fn nested_containers_ungroup_preserves_acyclic_valid_parents(
        parent_choices in prop::collection::vec(0_u8..4, 2..8),
        is_section in prop::collection::vec(any::<bool>(), 2..8),
        select_mask in 1_u16..256,
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-ungroup".to_owned()));
        let count = parent_choices.len().min(is_section.len());
        let mut container_ids: Vec<NodeId> = Vec::new();
        for i in 0..count {
            let parent = if i == 0 || parent_choices[i] == 0 {
                None
            } else {
                Some(container_ids[usize::from(parent_choices[i] - 1) % i].clone())
            };
            let id = NodeId(format!("ctr-{i}"));
            let kind = if is_section[i] {
                NodeKind::Section { title: format!("S{i}"), fill: Oklch::new(0.6, 0.08, 200.0, 0.16), is_hidden: false }
            } else {
                NodeKind::Group
            };
            let node = Node {
                id: id.clone(),
                parent,
                bounds: Rect::new(f64::from(u16::try_from(i).unwrap_or(0)) * 20.0, 0.0, 200.0, 140.0),
                rotation_rad: 0.0,
                z_order: format!("a{i:06}"),
                kind,
                extra: BTreeMap::new(),
            };
            let res = engine.dispatch(&Command::CreateNode { node, agent_turn: None });
            prop_assert!(res.is_ok());
            container_ids.push(id);
        }
        let leaf = Node {
            id: NodeId("leaf-card".to_owned()),
            parent: container_ids.last().cloned(),
            bounds: Rect::new(10.0, 10.0, 120.0, 80.0),
            rotation_rad: 0.0,
            z_order: "z00001".to_owned(),
            kind: NodeKind::Card {
                text_key: "leaf-card".to_owned(),
                fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                style: CardStyle::card(),
            },
            extra: BTreeMap::new(),
        };
        let leaf_res = engine.dispatch(&Command::CreateNode { node: leaf, agent_turn: None });
        prop_assert!(leaf_res.is_ok());

        engine.selection = container_ids
            .iter()
            .enumerate()
            .filter(|(i, _)| ((select_mask >> i) & 1) == 1)
            .map(|(_, id)| id.clone())
            .collect();

        let removed: BTreeSet<NodeId> = engine.selection.clone();
        let before_nodes = engine.doc().nodes.clone();
        let expected_leaf_parent = {
            let mut cur = before_nodes.get(&NodeId("leaf-card".to_owned())).and_then(|n| n.parent.clone());
            while let Some(pid) = &cur {
                if !removed.contains(pid) {
                    break;
                }
                cur = before_nodes.get(pid).and_then(|n| n.parent.clone());
            }
            cur
        };

        let _ = engine.run_action(ActionId::UngroupSelection, VP);
        prop_assert!(engine.check_invariants().is_ok());
        let actual_leaf_parent = engine
            .doc()
            .nodes
            .get(&NodeId("leaf-card".to_owned()))
            .and_then(|n| n.parent.clone());
        prop_assert_eq!(actual_leaf_parent, expected_leaf_parent);
        if engine.doc().nodes != before_nodes {
            prop_assert!(engine.undo());
            prop_assert!(engine.check_invariants().is_ok());
            prop_assert_eq!(&engine.doc().nodes, &before_nodes);
        }
    }

    #[test]
    fn adversarial_input_and_extreme_camera_never_panics_or_emits_nan(
        steps in prop::collection::vec(chaos_step_strategy(), 1..32),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-chaos".to_owned()));
        let _ = engine.create_card(Rect::new(100.0, 100.0, 180.0, 100.0), "Target");
        let _ = engine.dispatch(&Command::CreateNode {
            node: make_section("s0", Rect::new(50.0, 50.0, 360.0, 260.0), "000001"),
            agent_turn: None,
        });

        for (i, step) in steps.iter().enumerate() {
            let ts = i64::try_from(i).unwrap_or(0) * 16 + 10;
            apply_chaos_step(&mut engine, step, ts);
            prop_assert!(engine.camera.origin.is_finite(), "non-finite origin after {:?}", step);
            prop_assert!(
                engine.camera.zoom.is_finite() && engine.camera.zoom > 0.0,
                "invalid zoom {} after {:?}",
                engine.camera.zoom,
                step
            );
            prop_assert!(engine.check_invariants().is_ok());
        }
        assert_frame_finite(&engine.prepare_frame(VP), "post-chaos final frame");
    }

    #[test]
    fn utf16_text_splices_preserve_valid_unicode_and_finite_layout(
        splices in prop::collection::vec(
            (0_usize..24, 0_usize..12, prop::sample::select(vec!["", "a", "🦀", "👨‍👩‍👧‍👦", "e\u{0301}", "你好\nمرحبا"])),
            1..16
        ),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-utf16".to_owned()));
        let cid = engine.create_card(Rect::new(0.0, 0.0, 220.0, 140.0), "Hi 🦀 e\u{0301}").expect("card");
        let _ = engine.begin_editing_node(&cid);

        for (start, del_len, insert) in splices {
            let prev = engine.sync.text.get_text(&cid.0);
            let _ = engine.apply_text_splice(
                &cid,
                &Utf16Splice {
                    utf16_start: start,
                    utf16_delete_len: del_len,
                    insert_text: insert.to_owned(),
                },
                start.saturating_add(insert.encode_utf16().count()),
            );
            let actual = engine.sync.text.get_text(&cid.0);
            let units: Vec<u16> = prev.encode_utf16().collect();
            let s = start.min(units.len());
            let e = s.saturating_add(del_len).min(units.len());
            let on_boundary = (s == units.len() || !(0xDC00..=0xDFFF).contains(&units[s]))
                && (e == units.len() || !(0xDC00..=0xDFFF).contains(&units[e]));
            if on_boundary {
                prop_assert_eq!(actual, utf16_splice_model(&prev, start, del_len, insert));
            }
            assert_frame_finite(&engine.prepare_frame(VP), "utf16 splice frame");
        }
        engine.end_editing();
        prop_assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn undo_redo_exact_algebra_and_unwind(ops in prop::collection::vec(engine_op_strategy(), 1..24)) {
        let mut engine = CanvasEngine::new(BoardId("prop-undo".to_owned()));
        let mut seq = 0_u64;

        for (step, op) in ops.iter().enumerate() {
            let before_nodes = engine.doc().nodes.clone();
            apply_engine_op(&mut engine, &mut seq, op);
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

    #[test]
    fn agent_turn_undo_is_idempotent_and_preserves_invariants(
        turns in prop::collection::vec((0_u8..3, coord(), coord()), 1..14),
        undo_order in prop::collection::vec(0_u8..3, 1..6),
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-agent".to_owned()));
        let mut expected_turns = BTreeSet::new();
        for (i, (turn_idx, x, y)) in turns.into_iter().enumerate() {
            let tid = AgentTurnId(format!("turn-{turn_idx}"));
            expected_turns.insert(tid.clone());
            let node = Node {
                id: NodeId(format!("agent-card-{i}")),
                parent: None,
                bounds: Rect::new(x, y, 160.0, 90.0),
                rotation_rad: 0.0,
                z_order: format!("a{i:06}"),
                kind: NodeKind::Card {
                    text_key: format!("agent-card-{i}"),
                    fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                    style: CardStyle::card(),
                },
                extra: BTreeMap::new(),
            };
            let res = engine.dispatch(&Command::CreateNode { node, agent_turn: Some(tid) });
            prop_assert!(res.is_ok());
        }

        let mut already_undone = BTreeSet::new();
        for turn_idx in undo_order {
            let tid = AgentTurnId(format!("turn-{turn_idx}"));
            let did_undo = engine.undo_agent_turn(&tid);
            if expected_turns.contains(&tid) && !already_undone.contains(&tid) {
                prop_assert!(did_undo);
                already_undone.insert(tid);
            } else {
                prop_assert!(!did_undo, "second undo_agent_turn must be idempotent no-op");
            }
            assert_engine_consistent(&engine, "after undo_agent_turn");
        }
    }

    #[test]
    fn remote_delete_mid_gesture_reconciles_without_wedging(
        gesture_kind in 0_u8..4,
        delete_mask in 1_u8..16,
        drag_dx in -150_i16..=150_i16,
        drag_dy in -150_i16..=150_i16,
    ) {
        let mut engine = CanvasEngine::new(BoardId("prop-remote".to_owned()));
        let mut ids = Vec::new();
        for i in 0..4 {
            let id = engine
                .create_card(Rect::new(100.0 + f64::from(i) * 180.0, 120.0, 140.0, 100.0), "Remote")
                .expect("card");
            ids.push(id);
        }
        engine.selection.insert(ids[0].clone());
        match gesture_kind {
            0 => {
                engine.set_tool_mode(ToolMode::Select);
                engine.select_pointer_down(Vec2::new(150.0, 160.0), false);
                engine.select_pointer_move(Vec2::new(180.0, 190.0), false);
            }
            1 => {
                let _ = engine.begin_editing_node(&ids[0]);
            }
            2 => {
                engine.set_tool_mode(ToolMode::Connector);
                engine.select_pointer_down(Vec2::new(150.0, 160.0), false);
                engine.select_pointer_move(Vec2::new(300.0, 160.0), false);
            }
            _ => {
                engine.set_tool_mode(ToolMode::Eraser);
                engine.pointer_down_unified(stylus(Vec2::new(150.0, 160.0), 10, 0.5, false), 0, false);
            }
        }

        let ops: Vec<NodeOp> = ids
            .iter()
            .enumerate()
            .filter(|(i, _)| ((delete_mask >> i) & 1) == 1)
            .map(|(_, id)| NodeOp::Remove(id.clone()))
            .collect();
        engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 1,
            op_id: OpId { client: ClientId("remote-peer".to_owned()), seq: 1 },
            ops,
            agent_turn: None,
        });
        assert_engine_consistent(&engine, "immediately after remote delete");

        let end_sample = stylus(
            Vec2::new(180.0 + f64::from(drag_dx), 190.0 + f64::from(drag_dy)),
            30,
            0.5,
            false,
        );
        engine.pointer_move_unified(&[end_sample], 0);
        engine.pointer_up_unified(end_sample);
        let _ = engine.handle_key_down(&KeyPress { key: "Escape", code: "Escape", mods: 0, now_ms: 40 }, VP);
        assert_engine_consistent(&engine, "after completing gesture post-remote-delete");
    }
}
