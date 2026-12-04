use canvas_engine::{CanvasEngine, InkOcrResult, KeyPress, ToolMode, WidgetCreateSpec};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, InputEvent, Node, NodeId, NodeKind, StylusSample};

fn sample(x: f64, y: f64, ts: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: ts,
        pressure: 0.6,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
fn make_test_widget(engine: &mut CanvasEngine) -> NodeId {
    engine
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

#[test]
fn widget_visible_and_hit_test_activate() {
    let mut engine = CanvasEngine::new(BoardId("w-life".to_owned()));
    let wid = make_test_widget(&mut engine);

    let visible = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].node_id, wid.0);
    assert!(!visible[0].is_interacting);
    assert!(visible[0].html_hash.is_some());
    assert!(!visible[0].has_snapshot);
    assert_eq!(engine.widget_html(&wid.0), Some("<div>25:00</div>"));

    let Some(session) = engine.begin_widget_interaction_at(Vec2::new(150.0, 150.0)) else {
        panic!("expected widget interaction session");
    };
    assert!(session.is_interacting);
    assert!(engine.active_widget_session().is_some());
    assert!(engine.selection.contains(&wid));
    assert!(engine.selection_overlay().handles.is_empty());
}

#[test]
fn widget_escape_exits_interaction_preserving_selection() {
    let mut engine = CanvasEngine::new(BoardId("w-esc".to_owned()));
    let wid = make_test_widget(&mut engine);
    assert!(engine.begin_widget_interaction(&wid).is_some());

    let esc1 = engine.handle_key_down(
        &KeyPress {
            key: "Escape",
            code: "Escape",
            mods: 0,
            now_ms: 100,
        },
        Vec2::new(1280.0, 800.0),
    );
    assert!(esc1.handled);
    assert!(engine.active_widget_session().is_none());
    assert!(engine.selection.contains(&wid));
    assert!(!engine.selection_overlay().handles.is_empty());

    let esc2 = engine.handle_key_down(
        &KeyPress {
            key: "Escape",
            code: "Escape",
            mods: 0,
            now_ms: 200,
        },
        Vec2::new(1280.0, 800.0),
    );
    assert!(esc2.handled);
    assert!(engine.selection.is_empty());
}

#[test]
fn pointer_down_exits_widget_interaction() {
    let mut engine = CanvasEngine::new(BoardId("w-exit".to_owned()));
    let wid = make_test_widget(&mut engine);
    assert!(engine.begin_widget_interaction(&wid).is_some());
    engine.pointer_down_unified(sample(10.0, 10.0, 300), 0, false);
    assert!(engine.active_widget_session().is_none());
}

#[expect(clippy::unwrap_used, reason = "integration test fixture helper")]
fn make_counter_widget(engine: &mut CanvasEngine) -> NodeId {
    engine
        .create_widget(
            Rect::new(20.0, 30.0, 240.0, 160.0),
            WidgetCreateSpec {
                bundle_id: "ai.counter".to_owned(),
                title: Some("Counter".to_owned()),
                html: None,
                state_json: r#"{"count":0}"#.to_owned(),
                summary: None,
            },
        )
        .unwrap()
}

#[test]
fn widget_state_is_undoable_while_runtime_snapshot_and_error_do_not_pollute_undo() {
    let mut engine = CanvasEngine::new(BoardId("w-rt".to_owned()));
    let wid = make_counter_widget(&mut engine);

    assert!(engine.update_widget_state(&wid, r#"{"count":1}"#, Some("count=1".to_owned())));
    assert!(!engine.update_widget_state(&wid, "{broken", None));
    assert!(!engine.update_widget_runtime(&wid, Some("javascript:alert(1)".to_owned()), None));
    assert!(!engine.update_widget_runtime(
        &wid,
        Some("data:image/svg+xml,<svg><script>x</script></svg>".to_owned()),
        None,
    ));

    let snap_url = "data:image/png;base64,iVBORw0KGgo=";
    assert!(engine.update_widget_runtime(
        &wid,
        Some(snap_url.to_owned()),
        Some("Widget script timed out".to_owned()),
    ));
    assert!(engine.check_invariants().is_ok());

    assert!(engine.undo());
    let Some(after_undo) = engine.doc().nodes.get(&wid) else {
        panic!("expected counter widget after first undo");
    };
    match &after_undo.kind {
        NodeKind::Widget { state_json, .. } => assert_eq!(state_json, r#"{"count":0}"#),
        _ => panic!("expected widget"),
    }
    assert!(engine.undo());
    assert!(engine.doc().nodes.is_empty());
}

#[test]
fn widget_snapshot_descriptor_omits_data_url_blob_and_exposes_53bit_hash_and_lazy_lookup() {
    let mut engine = CanvasEngine::new(BoardId("w-hash".to_owned()));
    let wid = make_counter_widget(&mut engine);
    let snap_url = "data:image/png;base64,iVBORw0KGgo=";
    assert!(engine.update_widget_runtime(&wid, Some(snap_url.to_owned()), None));

    let visible = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert_eq!(visible.len(), 1);
    assert!(visible[0].has_snapshot);
    assert_eq!(visible[0].html_hash, None);

    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let Some(asset) = frame.image_assets.first().cloned() else {
        panic!("expected widget snapshot image asset");
    };
    let Some(hash) = asset.data_url_hash else {
        panic!("expected 53-bit data_url_hash");
    };
    assert!(hash > 0 && hash <= 0x001f_ffff_ffff_ffff);
    let Ok(serialized) = serde_json::to_string(&asset) else {
        panic!("failed to serialize image asset");
    };
    assert!(!serialized.contains("\"data_url\""));
    assert_eq!(
        engine.image_asset_data_url(asset.texture_id),
        Some(snap_url)
    );
}

#[test]
fn synthetic_svg_widget_snapshot_reports_has_snapshot_false_until_raster_replaces_it() {
    let mut engine = CanvasEngine::new(BoardId("w-svg-snap".to_owned()));
    let wid = make_counter_widget(&mut engine);
    let svg_url = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E";
    assert!(engine.update_widget_runtime(&wid, Some(svg_url.to_owned()), None));

    let visible_svg = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert_eq!(visible_svg.len(), 1);
    assert!(!visible_svg[0].has_snapshot);

    let webp_url = "data:image/webp;base64,UklGRkY8A";
    assert!(engine.update_widget_runtime(&wid, Some(webp_url.to_owned()), None));
    let visible_webp = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert_eq!(visible_webp.len(), 1);
    assert!(visible_webp[0].has_snapshot);
}

#[test]
fn untrusted_widget_projects_flag_and_skips_same_origin_html_in_canvas_packing() {
    let mut engine = CanvasEngine::new(BoardId("w-untrusted".to_owned()));
    engine.set_html_in_canvas_enabled(true);
    let wid = make_test_widget(&mut engine);
    let mut node = engine.doc().nodes.get(&wid).cloned().unwrap();
    node.set_untrusted_widget(true);
    assert!(
        engine
            .dispatch(&canvas_schema::Command::UpdateNodes {
                nodes: vec![node],
                agent_turn: None,
            })
            .is_ok()
    );

    let visible = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert_eq!(visible.len(), 1);
    assert!(visible[0].untrusted);

    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(
        frame
            .image_assets
            .iter()
            .all(|a| a.kind != canvas_engine::ImageAssetKind::WidgetHtml),
        "untrusted widgets must never emit same-origin WidgetHtml quads"
    );
}

#[test]
fn ink_ocr_pending_queue_and_writeback_do_not_pollute_undo() {
    let mut engine = CanvasEngine::new(BoardId("ocr".to_owned()));
    engine.set_tool_mode(ToolMode::Ink);
    engine.handle_input(&InputEvent::PointerDown(sample(10.0, 20.0, 100)));
    engine.handle_input(&InputEvent::PointerMove(vec![
        sample(30.0, 25.0, 110),
        sample(50.0, 20.0, 120),
    ]));
    engine.handle_input(&InputEvent::PointerUp(sample(60.0, 22.0, 130)));

    let pending = engine.pending_ocr_strokes();
    assert_eq!(pending.len(), 1);
    assert!(pending[0].abs_points.len() >= 2);
    let stroke_id = NodeId(pending[0].node_id.clone());

    assert!(!engine.apply_ink_ocr(
        &stroke_id,
        InkOcrResult {
            ocr_text: "notes".to_owned(),
            confidence: 1.2,
            lang: None,
            updated_at_ms: 500,
        },
    ));

    assert!(engine.apply_ink_ocr(
        &stroke_id,
        InkOcrResult {
            ocr_text: "Meeting notes".to_owned(),
            confidence: 0.94,
            lang: Some("en-US".to_owned()),
            updated_at_ms: 500,
        },
    ));
    assert!(engine.pending_ocr_strokes().is_empty());

    let tree = engine.semantic_tree();
    assert!(
        tree.reading_order
            .iter()
            .any(|n| n.label == "Handwriting: Meeting notes")
    );

    assert!(engine.undo());
    assert!(engine.doc().nodes.is_empty());
}

#[test]
fn ocr_batch_applies_atomically_and_never_requeues_processed_strokes() {
    let mut engine = CanvasEngine::new(BoardId("ocr-batch".to_owned()));
    engine.sync.on_connected();
    let _ = engine.drain_sync_outbox();
    engine.set_tool_mode(ToolMode::Ink);
    for i in 0..50 {
        let x = f64::from(i) * 20.0;
        let t = 1000 + i64::from(i) * 50;
        engine.handle_input(&InputEvent::PointerDown(sample(x, 10.0, t)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(
            x + 8.0,
            14.0,
            t + 10,
        )]));
        engine.handle_input(&InputEvent::PointerUp(sample(x + 14.0, 16.0, t + 20)));
    }
    let _ = engine.drain_sync_outbox();

    assert_eq!(engine.pending_ocr_count(), 50);
    let chunk = engine.pending_ocr_strokes_limited(32);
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
    let applied = engine.apply_ink_ocr_batch(batch);
    assert_eq!(applied, 32);
    assert_eq!(engine.pending_ocr_count(), 18);

    let outbox = engine.drain_sync_outbox();
    assert_eq!(outbox.len(), 1);
}

#[test]
fn binary_snapshot_round_trip_preserves_seq_nodes_and_overlay_flags() {
    let mut src = CanvasEngine::new(BoardId("bin-rt".to_owned()));
    let mut nodes = Vec::with_capacity(64);
    for i in 0..64 {
        nodes.push(Node {
            id: NodeId(format!("ink-{i}")),
            parent: None,
            bounds: Rect::new(f64::from(i) * 12.0, 0.0, 10.0, 10.0),
            rotation_rad: 0.0,
            z_order: format!("a{i:04}"),
            kind: NodeKind::Ink(canvas_schema::InkStroke {
                origin: Vec2::new(f64::from(i) * 12.0, 0.0),
                created_at_ms: 100 + i64::from(i),
                color: canvas_math::Oklch::new(0.25, 0.02, 240.0, 1.0),
                base_width: 2.5,
                points: vec![canvas_schema::InkPointDelta {
                    dx: 5.0,
                    dy: 4.0,
                    dt_ms: 4,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                }],
                ocr_text: None,
                ocr_confidence: None,
                ocr_lang: None,
                ocr_updated_at_ms: None,
            }),
            extra: std::collections::BTreeMap::new(),
        });
    }
    let msg = canvas_schema::SyncServerMsg::Snapshot {
        board_id: BoardId("bin-rt".to_owned()),
        server_seq: 42,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    };
    let Ok(encoded) = canvas_sync::encode_snapshot_bin(&msg) else {
        panic!("encode_snapshot_bin failed");
    };
    assert_eq!(src.receive_snapshot_bin(&encoded).ok(), Some(true));
    assert_eq!(src.last_seen_seq(), 42);
    assert_eq!(src.doc().nodes.len(), 64);
    assert_eq!(src.frame_overlay_flags(), 0);

    let Ok(re_exported) = src.export_snapshot_bin() else {
        panic!("export_snapshot_bin failed");
    };
    let mut dst = CanvasEngine::new(BoardId("bin-rt".to_owned()));
    assert_eq!(dst.receive_snapshot_bin(&re_exported).ok(), Some(true));
    assert_eq!(dst.last_seen_seq(), 42);
    assert_eq!(dst.doc().nodes.len(), 64);
}

#[test]
fn prepare_frame_stays_within_two_ms_budget_with_widgets_and_ocr_ink() {
    let mut engine = CanvasEngine::new(BoardId("perf".to_owned()));
    for i in 0..40 {
        let x = f64::from(i % 8) * 220.0;
        let y = f64::from(i / 8) * 200.0;
        let created = engine.create_widget(
            Rect::new(x, y, 180.0, 140.0),
            WidgetCreateSpec {
                bundle_id: format!("ai.w{i}"),
                title: Some(format!("Widget {i}")),
                html: Some("<div>ok</div>".to_owned()),
                state_json: r#"{"n":1}"#.to_owned(),
                summary: Some("ok".to_owned()),
            },
        );
        assert!(created.is_ok());
    }
    engine.set_tool_mode(ToolMode::Ink);
    for i in 0..30 {
        let base = f64::from(i) * 20.0;
        engine.handle_input(&InputEvent::PointerDown(sample(
            base,
            10.0,
            100 + i64::from(i),
        )));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(base + 15.0, 25.0, 105 + i64::from(i)),
            sample(base + 30.0, 15.0, 110 + i64::from(i)),
        ]));
        engine.handle_input(&InputEvent::PointerUp(sample(
            base + 40.0,
            20.0,
            115 + i64::from(i),
        )));
    }
    let vp = Vec2::new(1920.0, 1080.0);
    let _ = engine.prepare_frame(vp);
    #[expect(
        clippy::disallowed_methods,
        reason = "frame-budget benchmark test timing"
    )]
    let start = std::time::Instant::now();
    for _ in 0..50 {
        let frame = engine.prepare_frame(vp);
        // 60 idle widgets (4 card/badge rects each; contextual header pills stay hidden at rest).
        assert_eq!(frame.rect_count(), 240);
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0 / 50.0;
    assert!(
        elapsed_ms <= 2.0,
        "prepare_frame average {elapsed_ms:.3}ms exceeded 2.0ms budget"
    );
}
