use canvas_engine::{CanvasEngine, KeyPress, ToolMode, ToolState};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, CardStyle, ClientId, Command, ConnectorEndpoint, Node, NodeId, NodeKind,
    NodeOp, OpId, StylusSample, SyncServerMsg,
};
use proptest::prelude::*;
use std::collections::{BTreeMap, BTreeSet};

const VP: Vec2 = Vec2::new(1280.0, 800.0);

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
    for (id, node) in nodes {
        if let NodeKind::Connector { start, end, .. } = &node.kind {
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
}

proptest! {
    #![proptest_config(cfg())]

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
                let sample = StylusSample {
                    screen: Vec2::new(150.0, 160.0),
                    timestamp_ms: 10,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                    is_predicted: false,
                };
                engine.pointer_down_unified(sample, 0, false);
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

        let end_sample = StylusSample {
            screen: Vec2::new(180.0 + f64::from(drag_dx), 190.0 + f64::from(drag_dy)),
            timestamp_ms: 30,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        };
        engine.pointer_move_unified(&[end_sample], 0);
        engine.pointer_up_unified(end_sample);
        let _ = engine.handle_key_down(&KeyPress { key: "Escape", code: "Escape", mods: 0, now_ms: 40 }, VP);
        assert_engine_consistent(&engine, "after completing gesture post-remote-delete");
    }
}
