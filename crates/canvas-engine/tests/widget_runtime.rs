#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{ImageAssetKind, InkOcrResult, ToolMode, WidgetCreateSpec};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, Command, InkPointDelta, InkStroke, Node, NodeId, NodeKind, SyncServerMsg,
};
use common::{TestBoard, VP, sample_p};

fn make_test_widget(board: &mut TestBoard) -> NodeId {
    board
        .create_widget(
            Rect::new(100.0, 100.0, 300.0, 200.0),
            WidgetCreateSpec {
                bundle_id: "ai.pomodoro".to_owned(),
                title: Some("Focus Timer".to_owned()),
                html: Some("<div>25:00</div>".to_owned()),
                state_json: r#"{"minutes":25}"#.to_owned(),
                summary: Some("25m remaining".to_owned()),
            },
        )
        .unwrap()
}

fn make_counter_widget(board: &mut TestBoard) -> NodeId {
    board.add_widget(
        Rect::new(20.0, 30.0, 240.0, 160.0),
        "ai.counter",
        r#"{"count":0}"#,
    )
}

#[test]
fn widget_visible_and_hit_test_activate() {
    let mut board = TestBoard::new("w-life");
    let wid = make_test_widget(&mut board);

    let visible = board.visible_widgets(VP);
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].node_id, wid.0);
    assert!(!visible[0].is_interacting);
    assert!(visible[0].html_hash.is_some());
    assert!(!visible[0].has_snapshot);
    assert_eq!(board.widget_html(&wid.0), Some("<div>25:00</div>"));

    let session = board
        .begin_widget_interaction_at(Vec2::new(150.0, 150.0))
        .expect("widget interaction session");
    assert!(session.is_interacting);
    assert!(board.active_widget_session().is_some());
    assert!(board.selection.contains(&wid));
    assert!(board.selection_overlay().handles.is_empty());
}

#[test]
fn widget_escape_exits_interaction_preserving_selection() {
    let mut board = TestBoard::new("w-esc");
    let wid = make_test_widget(&mut board);
    assert!(board.begin_widget_interaction(&wid).is_some());

    assert!(board.press_key("Escape", "Escape", 0, 100, VP).handled);
    assert!(board.active_widget_session().is_none());
    assert!(board.selection.contains(&wid));
    assert!(!board.selection_overlay().handles.is_empty());

    assert!(board.press_key("Escape", "Escape", 0, 200, VP).handled);
    assert!(board.selection.is_empty());
}

#[test]
fn pointer_down_exits_widget_interaction() {
    let mut board = TestBoard::new("w-exit");
    let wid = make_test_widget(&mut board);
    assert!(board.begin_widget_interaction(&wid).is_some());
    board.pointer_down_unified(sample_p(10.0, 10.0, 300, 0.6), 0, false);
    assert!(board.active_widget_session().is_none());
}

#[test]
fn widget_state_is_undoable_while_runtime_snapshot_and_error_do_not_pollute_undo() {
    let mut board = TestBoard::new("w-rt");
    let wid = make_counter_widget(&mut board);

    assert!(board.update_widget_state(&wid, r#"{"count":1}"#, Some("count=1".to_owned())));
    assert!(!board.update_widget_state(&wid, "{broken", None));
    assert!(!board.update_widget_runtime(&wid, Some("javascript:alert(1)".to_owned()), None));
    assert!(!board.update_widget_runtime(
        &wid,
        Some("data:image/svg+xml,<svg><script>x</script></svg>".to_owned()),
        None,
    ));

    let snap_url = "data:image/png;base64,iVBORw0KGgo=";
    assert!(board.update_widget_runtime(
        &wid,
        Some(snap_url.to_owned()),
        Some("Widget script timed out".to_owned()),
    ));
    assert!(board.check_invariants().is_ok());

    assert!(board.undo());
    let NodeKind::Widget { state_json, .. } = &board.node(&wid).kind else {
        panic!("expected widget");
    };
    assert_eq!(state_json, r#"{"count":0}"#);
    assert!(board.undo());
    assert!(board.doc().nodes.is_empty());
}

#[test]
fn widget_snapshot_descriptor_omits_data_url_blob_and_exposes_53bit_hash_and_lazy_lookup() {
    let mut board = TestBoard::new("w-hash");
    let wid = make_counter_widget(&mut board);
    let snap_url = "data:image/png;base64,iVBORw0KGgo=";
    assert!(board.update_widget_runtime(&wid, Some(snap_url.to_owned()), None));

    let visible = board.visible_widgets(VP);
    assert_eq!(visible.len(), 1);
    assert!(visible[0].has_snapshot);
    assert_eq!(visible[0].html_hash, None);

    let frame = board.prepare_frame(VP);
    let asset = frame.image_assets[0].clone();
    let hash = asset.data_url_hash.expect("53-bit data_url_hash");
    assert!(hash > 0 && hash <= 0x001f_ffff_ffff_ffff);
    assert!(
        !serde_json::to_string(&asset)
            .unwrap()
            .contains("\"data_url\"")
    );
    assert_eq!(board.image_asset_data_url(asset.texture_id), Some(snap_url));
}

#[test]
fn synthetic_svg_widget_snapshot_reports_has_snapshot_false_until_raster_replaces_it() {
    let mut board = TestBoard::new("w-svg-snap");
    let wid = make_counter_widget(&mut board);
    let svg_url = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E";
    assert!(board.update_widget_runtime(&wid, Some(svg_url.to_owned()), None));

    let visible_svg = board.visible_widgets(VP);
    assert_eq!(visible_svg.len(), 1);
    assert!(!visible_svg[0].has_snapshot);

    assert!(board.update_widget_runtime(
        &wid,
        Some("data:image/webp;base64,UklGRkY8A".to_owned()),
        None,
    ));
    let visible_webp = board.visible_widgets(VP);
    assert_eq!(visible_webp.len(), 1);
    assert!(visible_webp[0].has_snapshot);
}

#[test]
fn untrusted_widget_projects_flag_and_skips_same_origin_html_in_canvas_packing() {
    let mut board = TestBoard::new("w-untrusted");
    board.set_html_in_canvas_enabled(true);
    let wid = make_test_widget(&mut board);
    let mut node = board.node(&wid).clone();
    node.set_untrusted_widget(true);
    board.dispatch(&Command::update(vec![node])).unwrap();

    let visible = board.visible_widgets(VP);
    assert_eq!(visible.len(), 1);
    assert!(visible[0].untrusted);

    let frame = board.prepare_frame(VP);
    assert!(
        frame
            .image_assets
            .iter()
            .all(|a| a.kind != ImageAssetKind::WidgetHtml),
        "untrusted widgets must never emit same-origin WidgetHtml quads"
    );
}

#[test]
fn ink_ocr_pending_queue_and_writeback_do_not_pollute_undo() {
    let mut board = TestBoard::new("ocr");
    let _ = board.draw_ink(&[
        (10.0, 20.0, 100),
        (30.0, 25.0, 110),
        (50.0, 20.0, 120),
        (60.0, 22.0, 130),
    ]);

    let pending = board.pending_ocr_strokes();
    assert_eq!(pending.len(), 1);
    assert!(pending[0].abs_points.len() >= 2);
    let stroke_id = NodeId(pending[0].node_id.clone());

    assert!(!board.apply_ink_ocr(
        &stroke_id,
        InkOcrResult {
            ocr_text: "notes".to_owned(),
            confidence: 1.2,
            lang: None,
            updated_at_ms: 500,
        },
    ));
    assert!(board.apply_ink_ocr(
        &stroke_id,
        InkOcrResult {
            ocr_text: "Meeting notes".to_owned(),
            confidence: 0.94,
            lang: Some("en-US".to_owned()),
            updated_at_ms: 500,
        },
    ));
    assert!(board.pending_ocr_strokes().is_empty());
    assert!(
        board
            .semantic_tree()
            .reading_order
            .iter()
            .any(|n| n.label == "Handwriting: Meeting notes")
    );
    assert!(board.undo());
    assert!(board.doc().nodes.is_empty());
}

#[test]
fn ocr_batch_applies_atomically_and_never_requeues_processed_strokes() {
    let mut board = TestBoard::new("ocr-batch");
    board.sync.on_connected();
    let _ = board.drain_sync_outbox();
    board.set_tool_mode(ToolMode::Ink);
    for i in 0..50 {
        let (x, t) = (f64::from(i) * 20.0, 1000 + i64::from(i) * 50);
        board.draw_stroke(&[
            (x, 10.0, t),
            (x + 8.0, 14.0, t + 10),
            (x + 14.0, 16.0, t + 20),
        ]);
    }
    let _ = board.drain_sync_outbox();

    assert_eq!(board.pending_ocr_count(), 50);
    let chunk = board.pending_ocr_strokes_limited(32);
    assert_eq!(chunk.len(), 32);

    let batch: Vec<(NodeId, InkOcrResult)> = chunk
        .iter()
        .enumerate()
        .map(|(idx, s)| {
            (
                NodeId(s.node_id.clone()),
                InkOcrResult {
                    ocr_text: if idx == 0 {
                        "Cluster header".to_owned()
                    } else {
                        String::new()
                    },
                    confidence: 0.9,
                    lang: Some("en-US".to_owned()),
                    updated_at_ms: 9999,
                },
            )
        })
        .collect();
    assert_eq!(board.apply_ink_ocr_batch(batch), 32);
    assert_eq!(board.pending_ocr_count(), 18);
    assert_eq!(board.drain_sync_outbox().len(), 1);
}

#[test]
fn binary_snapshot_round_trip_preserves_seq_nodes_and_overlay_flags() {
    let mut src = TestBoard::new("bin-rt");
    let nodes: Vec<Node> = (0..64)
        .map(|i| {
            Node::new(
                NodeId(format!("ink-{i}")),
                Rect::new(f64::from(i) * 12.0, 0.0, 10.0, 10.0),
                format!("a{i:04}"),
                NodeKind::Ink(InkStroke::new(
                    Vec2::new(f64::from(i) * 12.0, 0.0),
                    100 + i64::from(i),
                    Oklch::new(0.25, 0.02, 240.0, 1.0),
                    2.5,
                    vec![InkPointDelta::new(5.0, 4.0, 4, 0.5, 0.0, 0.0)],
                )),
            )
        })
        .collect();
    let msg = SyncServerMsg::Snapshot {
        board_id: BoardId("bin-rt".to_owned()),
        server_seq: 42,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    };
    let encoded = canvas_sync::encode_snapshot_bin(&msg).unwrap();
    assert_eq!(src.receive_snapshot_bin(&encoded).ok(), Some(true));
    assert_eq!(src.last_seen_seq(), 42);
    assert_eq!(src.doc().nodes.len(), 64);
    assert_eq!(src.frame_overlay_flags(), 0);

    let re_exported = src.export_snapshot_bin().unwrap();
    let mut dst = TestBoard::new("bin-rt");
    assert_eq!(dst.receive_snapshot_bin(&re_exported).ok(), Some(true));
    assert_eq!(dst.last_seen_seq(), 42);
    assert_eq!(dst.doc().nodes.len(), 64);
}

#[test]
fn prepare_frame_stays_within_two_ms_budget_with_widgets_and_ocr_ink() {
    let mut board = TestBoard::new("perf");
    for i in 0..40 {
        board
            .create_widget(
                Rect::new(
                    f64::from(i % 8) * 220.0,
                    f64::from(i / 8) * 200.0,
                    180.0,
                    140.0,
                ),
                WidgetCreateSpec {
                    bundle_id: format!("ai.w{i}"),
                    title: Some(format!("Widget {i}")),
                    html: Some("<div>ok</div>".to_owned()),
                    state_json: r#"{"n":1}"#.to_owned(),
                    summary: Some("ok".to_owned()),
                },
            )
            .unwrap();
    }
    board.set_tool_mode(ToolMode::Ink);
    for i in 0..30 {
        let (base, t) = (f64::from(i) * 20.0, 100 + i64::from(i));
        board.draw_stroke(&[
            (base, 10.0, t),
            (base + 15.0, 25.0, t + 5),
            (base + 30.0, 15.0, t + 10),
            (base + 40.0, 20.0, t + 15),
        ]);
    }
    let vp = Vec2::new(1920.0, 1080.0);
    let _ = board.prepare_frame(vp);
    #[expect(
        clippy::disallowed_methods,
        reason = "frame-budget benchmark test timing"
    )]
    let start = std::time::Instant::now();
    for _ in 0..50 {
        // 60 idle widgets (4 card/badge rects each; contextual header pills stay hidden at rest).
        assert_eq!(board.prepare_frame(vp).rect_count(), 240);
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0 / 50.0;
    assert!(
        elapsed_ms <= 2.0,
        "prepare_frame average {elapsed_ms:.3}ms exceeded 2.0ms budget"
    );
}
