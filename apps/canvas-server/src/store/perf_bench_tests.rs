use super::*;
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BoardId, CardStyle, ClientId, InkPointDelta, InkStroke, Node, NodeId, NodeKind,
    NodeOp, OpId,
};
use canvas_sync::{CommittedOp, SyncServerState, Utf16Splice};
use std::collections::BTreeMap;
use std::time::Instant;

fn bench_stroke(idx: u32) -> Node {
    let mut points = Vec::with_capacity(20);
    for j in 0..20_u32 {
        points.push(InkPointDelta {
            dx: if j == 0 { 0.0 } else { 2.5 },
            dy: if j == 0 { 0.0 } else { 1.0 },
            dt_ms: 8,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
        });
    }
    Node {
        id: NodeId(format!("s_{idx:05}")),
        parent: None,
        bounds: Rect::new(f64::from(idx) * 20.0, 0.0, 50.0, 20.0),
        rotation_rad: 0.0,
        z_order: format!("z_{idx:05}"),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(f64::from(idx) * 20.0, 0.0),
            created_at_ms: 1_700_000_000_000,
            color: Oklch::new(0.25, 0.02, 0.0, 1.0),
            base_width: 3.0,
            points,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

fn bench_card(idx: u32) -> Node {
    Node {
        id: NodeId(format!("c_{idx:04}")),
        parent: None,
        bounds: Rect::new(f64::from(idx) * 240.0, 200.0, 220.0, 96.0),
        rotation_rad: 0.0,
        z_order: format!("zc_{idx:04}"),
        kind: NodeKind::Card {
            text_key: format!("c_{idx:04}"),
            fill: Oklch::new(0.98, 0.0, 0.0, 1.0),
            style: CardStyle::default(),
        },
        extra: BTreeMap::new(),
    }
}

fn seed_summary_boards(store: &BoardStore) {
    for b in 0..10_u32 {
        let bid = BoardId(format!("board-{b:02}"));
        store
            .create_board(
                &CreateBoardInput {
                    board_id: bid.clone(),
                    title: format!("Board {b}"),
                    parent_folder_id: None,
                    tags: vec![],
                },
                1000,
            )
            .unwrap();
        let mut state = SyncServerState::new(bid);
        let ops: Vec<NodeOp> = (0..400_u32)
            .map(|i| NodeOp::Upsert(bench_stroke(i)))
            .collect();
        let _ = state.doc.apply_ops_sanitized(&ops);
        state.server_seq = 1;
        store
            .persist_board_state(
                &state,
                Some(&CommittedOp {
                    server_seq: 1,
                    op_id: OpId {
                        client: ClientId("seed".to_owned()),
                        seq: 1,
                    },
                    ops: Vec::new(),
                    agent_turn: None,
                }),
            )
            .unwrap();
    }
}

fn seed_heavy_board(store: &BoardStore) -> SyncServerState {
    let heavy_id = BoardId("board-heavy".to_owned());
    store
        .create_board(
            &CreateBoardInput {
                board_id: heavy_id.clone(),
                title: "Heavy".to_owned(),
                parent_folder_id: None,
                tags: vec![],
            },
            1000,
        )
        .unwrap();
    let mut state = SyncServerState::new(heavy_id);
    let mut seed_ops: Vec<NodeOp> = (0..1_000_u32)
        .map(|i| NodeOp::Upsert(bench_stroke(i)))
        .collect();
    for c in 0..40_u32 {
        seed_ops.push(NodeOp::Upsert(bench_card(c)));
    }
    let _ = state.doc.apply_ops_sanitized(&seed_ops);
    for c in 0..40_u32 {
        let _ = state.text.apply_utf16_splice_delta(
            &format!("c_{c:04}"),
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: format!("## Note {c}\nEquation $E = mc^2 + \\frac{{a}}{{b}}$ text."),
            },
        );
    }
    state.server_seq = 1;
    store
        .persist_board_state(
            &state,
            Some(&CommittedOp {
                server_seq: 1,
                op_id: OpId {
                    client: ClientId("seed".to_owned()),
                    seq: 1,
                },
                ops: Vec::new(),
                agent_turn: None,
            }),
        )
        .unwrap();
    state
}

#[test]
fn bench_store_list_and_persist() {
    let store = BoardStore::open_in_memory().unwrap();
    seed_summary_boards(&store);

    let t_list = Instant::now();
    for _ in 0..10 {
        let rows = store.list_persisted_boards(&BoardListFilter::default());
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[0].node_count, 400);
    }
    let list_ms = t_list.elapsed().as_secs_f64() * 1000.0 / 10.0;

    let mut state = seed_heavy_board(&store);
    let t_persist = Instant::now();
    for step in 0..10_u32 {
        let op_id = OpId {
            client: ClientId("user".to_owned()),
            seq: u64::from(step) + 1,
        };
        let stroke = bench_stroke(10_000 + step);
        let outcome = state.handle_push(
            op_id,
            AtomicPatch {
                ops: vec![NodeOp::Upsert(stroke)],
                inverse: Vec::new(),
                agent_turn: None,
            },
        );
        if matches!(outcome, canvas_sync::PushOutcome::Broadcast(_))
            && let Some(entry) = state.op_log().last()
        {
            store.persist_board_state(&state, Some(entry)).unwrap();
        }
    }
    let persist_ms = t_persist.elapsed().as_secs_f64() * 1000.0 / 10.0;

    eprintln!(
        "[perf-bench] server_store: list_10x400_boards={list_ms:.3}ms, persist_1_stroke (40 cards + 1k strokes)={persist_ms:.3}ms"
    );
}
