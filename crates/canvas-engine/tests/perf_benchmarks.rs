use canvas_engine::{CanvasEngine, ResizeHandle, ToolMode};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BoardId, CardChrome, CardStyle, ClientId, ConnectorCap, ConnectorEndpoint,
    InkPointDelta, InkStroke, Node, NodeId, NodeKind, NodeOp, OpId, StylusSample, SyncServerMsg,
    TextAlign, TextFont, TextSizing,
};
use canvas_sync::Utf16Splice;
use std::collections::BTreeMap;
use std::time::Instant;

fn sample(x: f64, y: f64, pressure: f32, timestamp_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms,
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn make_stroke(idx: u32, x: f64, y: f64, pts: u32) -> Node {
    let mut points = Vec::with_capacity(pts as usize);
    for j in 0..pts {
        let phase = f32::from(u16::try_from(j).unwrap_or(0)) * 0.28;
        points.push(InkPointDelta {
            dx: if j == 0 { 0.0 } else { 2.4 },
            dy: if j == 0 { 0.0 } else { phase.sin() * 1.8 },
            dt_ms: 8,
            pressure: 0.55,
            tilt_x: 0.0,
            tilt_y: 0.0,
        });
    }
    let stroke = InkStroke {
        origin: Vec2::new(x, y),
        created_at_ms: 1_700_000_000_000 + i64::from(idx),
        color: Oklch::new(
            0.25,
            0.08,
            f32::from(u16::try_from(idx % 360).unwrap_or(0)),
            1.0,
        ),
        base_width: 3.0,
        points,
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    Node {
        id: NodeId(format!("ink_{idx:05}")),
        parent: None,
        bounds: Rect::new(x - 2.0, y - 6.0, f64::from(pts) * 2.5 + 4.0, 12.0),
        rotation_rad: 0.0,
        z_order: format!("z_{idx:05}"),
        kind: NodeKind::Ink(stroke),
        extra: BTreeMap::new(),
    }
}

fn make_card(id: &str, x: f64, y: f64, parent: Option<NodeId>, sizing: TextSizing) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent,
        bounds: Rect::new(x, y, 220.0, 96.0),
        rotation_rad: 0.0,
        z_order: format!("zc_{id}"),
        kind: NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.98, 0.0, 0.0, 1.0),
            style: CardStyle {
                chrome: CardChrome::Card,
                sizing,
                align: TextAlign::Left,
                font: TextFont::Sans,
                base_font_size: 15.0,
                text_color: None,
                ..CardStyle::default()
            },
        },
        extra: BTreeMap::new(),
    }
}

fn make_section(id: &str, x: f64, y: f64) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(x, y, 1600.0, 1200.0),
        rotation_rad: 0.0,
        z_order: format!("a_{id}"),
        kind: NodeKind::Section {
            title: format!("Section {id}"),
            fill: Oklch::new(0.85, 0.04, 210.0, 0.16),
            is_hidden: false,
        },
        extra: BTreeMap::new(),
    }
}

fn make_connector(id: &str, from: &str, to: &str, label: Option<&str>) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 100.0, 20.0),
        rotation_rad: 0.0,
        z_order: format!("zd_{id}"),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(NodeId(from.to_owned()), Vec2::new(1.0, 0.5)),
            end: ConnectorEndpoint::bound_fixed(NodeId(to.to_owned()), Vec2::new(0.0, 0.5)),
            color: Oklch::new(0.35, 0.02, 240.0, 0.9),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: label.map(ToOwned::to_owned),
            routing: canvas_schema::ConnectorRouting::default(),
        },
        extra: BTreeMap::new(),
    }
}

fn build_stroke_engine(count: u32) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId("b-bench-strokes".to_owned()));
    let mut nodes = Vec::with_capacity(count as usize);
    for i in 0..count {
        let x = f64::from(i % 100) * 180.0;
        let y = f64::from(i / 100) * 140.0;
        nodes.push(make_stroke(i, x, y, 25));
    }
    let _ = engine.receive_sync_msg(SyncServerMsg::Snapshot {
        board_id: BoardId("b-bench-strokes".to_owned()),
        server_seq: 1,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    });
    engine.camera = Camera {
        origin: Vec2::new(1800.0, 1800.0),
        zoom: 1.0,
    };
    let _ = engine.prepare_frame(Vec2::new(1440.0, 900.0));
    engine
}

fn build_mixed_card_engine(card_count: u32, connector_count: u32) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId("b-bench-mixed".to_owned()));
    let mut ops = Vec::with_capacity((card_count + connector_count + 4) as usize);
    for s in 0..4_u32 {
        ops.push(NodeOp::Upsert(make_section(
            &format!("sec_{s}"),
            f64::from(s % 2) * 1800.0,
            f64::from(s / 2) * 1400.0,
        )));
    }
    for i in 0..card_count {
        let col = i % 16;
        let row = i / 16;
        let sec = NodeId(format!("sec_{}", (row / 7).min(1) * 2 + (col / 8).min(1)));
        let id = format!("card_{i:04}");
        ops.push(NodeOp::Upsert(make_card(
            &id,
            40.0 + f64::from(col) * 240.0,
            40.0 + f64::from(row) * 130.0,
            Some(sec),
            TextSizing::AutoHeight,
        )));
    }
    for c in 0..connector_count {
        let a = format!("card_{:04}", c * 2);
        let b = format!("card_{:04}", c * 2 + 1);
        ops.push(NodeOp::Upsert(make_connector(
            &format!("conn_{c:04}"),
            &a,
            &b,
            Some("flow"),
        )));
    }
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops,
        inverse: Vec::new(),
        agent_turn: None,
    });
    for i in 0..card_count {
        let id = format!("card_{i:04}");
        engine.apply_text_splice(
            &NodeId(id),
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: format!("## Card {i}\nBody with math $x^2 + y^2 = z^2$ and prose."),
            },
            0,
        );
    }
    engine.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 0.35,
    };
    let _ = engine.prepare_frame(Vec2::new(1440.0, 900.0));
    engine
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
#[expect(clippy::disallowed_macros, reason = "benchmark test output")]
#[test]
fn bench_sync_commit_and_ack_10k_board() {
    let mut engine = build_stroke_engine(10_000);
    let t0 = Instant::now();
    for step in 0..20_u32 {
        let stroke = make_stroke(20_000 + step, 2000.0 + f64::from(step) * 10.0, 2000.0, 25);
        let op_id = engine.sync.queue_local_patch(AtomicPatch {
            ops: vec![NodeOp::Upsert(stroke.clone())],
            inverse: vec![NodeOp::Remove(stroke.id.clone())],
            agent_turn: None,
        });
        let _ = engine.prepare_frame(Vec2::new(1440.0, 900.0));
        let _ = engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 2 + u64::from(step),
            op_id,
            ops: vec![NodeOp::Upsert(stroke)],
            agent_turn: None,
        });
        let _ = engine.prepare_frame(Vec2::new(1440.0, 900.0));
    }
    let avg_ms = t0.elapsed().as_secs_f64() * 1000.0 / 20.0;
    eprintln!("[perf-bench] sync_commit+ack+2x_prepare (10k strokes): {avg_ms:.3} ms/stroke");

    // Remote op commit on 10k board
    let t1 = Instant::now();
    for step in 0..20_u32 {
        let stroke = make_stroke(30_000 + step, 2200.0 + f64::from(step) * 10.0, 2200.0, 25);
        let _ = engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 22 + u64::from(step),
            op_id: OpId {
                client: ClientId("remote".to_owned()),
                seq: u64::from(step) + 1,
            },
            ops: vec![NodeOp::Upsert(stroke)],
            agent_turn: None,
        });
    }
    let remote_ms = t1.elapsed().as_secs_f64() * 1000.0 / 20.0;
    eprintln!("[perf-bench] remote_commit_only (10k strokes): {remote_ms:.3} ms/commit");
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
fn measure_hover_ms(engine: &mut CanvasEngine) -> f64 {
    engine.set_tool_mode(ToolMode::Select);
    let t = Instant::now();
    for i in 0..30_u32 {
        engine.pointer_hover_unified(Vec2::new(200.0 + f64::from(i) * 8.0, 220.0));
    }
    t.elapsed().as_secs_f64() * 1000.0 / 30.0
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
fn measure_lasso_ms(engine: &mut CanvasEngine) -> f64 {
    engine.set_tool_mode(ToolMode::Lasso);
    engine.pointer_down_unified(sample(300.0, 300.0, 0.5, 0), 0, false);
    let t = Instant::now();
    for step in 0..10_u32 {
        let mut batch = Vec::with_capacity(5);
        for k in 0..5_u32 {
            let a = f64::from(step * 5 + k) * 0.12;
            batch.push(sample(
                400.0 + a.cos() * 120.0,
                400.0 + a.sin() * 120.0,
                0.5,
                i64::from(step * 5 + k) * 8,
            ));
        }
        engine.pointer_move_unified(&batch, 0);
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / 10.0;
    engine.pointer_up_unified(sample(400.0, 400.0, 0.0, 500));
    ms
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
fn measure_handle_drag(engine: &mut CanvasEngine, start: Vec2, step_x: f64, step_y: f64) -> f64 {
    engine.select_pointer_down(start, false);
    let t = Instant::now();
    for i in 1..=20_u32 {
        engine.select_pointer_move(
            Vec2::new(
                start.x + f64::from(i) * step_x,
                start.y + f64::from(i) * step_y,
            ),
            false,
        );
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / 20.0;
    engine.select_pointer_up(Vec2::new(start.x + 20.0 * step_x, start.y + 20.0 * step_y));
    ms
}

fn measure_resize_rotate_drag_ms(engine: &mut CanvasEngine) -> (f64, f64, f64) {
    engine.set_tool_mode(ToolMode::Select);
    engine.selection.clear();
    engine.selection.insert(NodeId("ink_01110".to_owned()));
    engine.selection.insert(NodeId("ink_01111".to_owned()));

    let resize_ms = engine
        .selection_overlay()
        .handles
        .iter()
        .find(|h| h.kind == ResizeHandle::Se)
        .map_or(0.0, |h| {
            measure_handle_drag(engine, Vec2::new(h.x, h.y), 3.0, 2.0)
        });
    let ov = engine.selection_overlay();
    let rot_pt = ov.rotate_handle.or_else(|| {
        ov.handles
            .iter()
            .find(|h| h.kind == ResizeHandle::Nw)
            .map(|h| Vec2::new(h.x - 10.0, h.y - 10.0))
    });
    let rotate_ms = rot_pt.map_or(0.0, |p| measure_handle_drag(engine, p, 4.0, 1.0));
    let drag_ms = engine.selection_overlay().selection_box.map_or(0.0, |sb| {
        let c = Vec2::new(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);
        measure_handle_drag(engine, c, 3.0, 2.0)
    });
    (resize_ms, rotate_ms, drag_ms)
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
fn measure_eraser_ms(engine: &mut CanvasEngine) -> f64 {
    engine.set_tool_mode(ToolMode::Eraser);
    engine.pointer_down_unified(sample(100.0, 100.0, 0.5, 0), 0, false);
    let t = Instant::now();
    for i in 1..=30_u32 {
        let samples = [
            sample(
                100.0 + f64::from(i) * 12.0,
                100.0 + f64::from(i) * 4.0,
                0.5,
                i64::from(i) * 4,
            ),
            sample(
                106.0 + f64::from(i) * 12.0,
                102.0 + f64::from(i) * 4.0,
                0.5,
                i64::from(i) * 4 + 2,
            ),
        ];
        engine.pointer_move_unified(&samples, 0);
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / 30.0;
    engine.pointer_up_unified(sample(460.0, 220.0, 0.0, 200));
    ms
}

#[expect(clippy::disallowed_macros, reason = "benchmark test output")]
#[test]
fn bench_interactive_gestures_5k_board() {
    let mut engine = build_stroke_engine(5_000);
    let hover_ms = measure_hover_ms(&mut engine);
    let lasso_ms = measure_lasso_ms(&mut engine);
    let (resize_ms, rotate_ms, drag_ms) = measure_resize_rotate_drag_ms(&mut engine);
    let erase_ms = measure_eraser_ms(&mut engine);
    eprintln!(
        "[perf-bench] interactive (5k strokes): hover={hover_ms:.3}ms, lasso_batch={lasso_ms:.3}ms, multi_resize={resize_ms:.3}ms, rotate={rotate_ms:.3}ms, drag_snap={drag_ms:.3}ms, eraser_sweep={erase_ms:.3}ms"
    );
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
#[expect(clippy::disallowed_macros, reason = "benchmark test output")]
#[test]
fn bench_mixed_cards_semantic_and_draw_ops() {
    let mut engine = build_mixed_card_engine(160, 40);

    // 1. semantic_tree_hash (160 parented cards in 4 sections)
    let t_sem = Instant::now();
    let mut h = 0_u64;
    for _ in 0..10 {
        h ^= engine.semantic_tree_hash();
    }
    let sem_ms = t_sem.elapsed().as_secs_f64() * 1000.0 / 10.0;

    // 2. frame_overlay_flags
    let t_flags = Instant::now();
    let mut fl = 0_u32;
    for _ in 0..1000 {
        fl ^= engine.frame_overlay_flags();
    }
    let flags_us = t_flags.elapsed().as_secs_f64() * 1_000_000.0 / 1000.0;

    // 3. prepare_frame pan + draw_op_count
    let t_frame = Instant::now();
    let mut draw_ops = 0_usize;
    let mut glyphs = 0_usize;
    for step in 0..20_u32 {
        engine.camera.origin.x = f64::from(step) * 8.0;
        let f = engine.prepare_frame(Vec2::new(1440.0, 900.0));
        draw_ops = f.draw_op_count();
        glyphs = f.glyph_count();
    }
    let frame_ms = t_frame.elapsed().as_secs_f64() * 1000.0 / 20.0;

    assert!(draw_ops > 0 && (h != 0 || fl == 0));
    eprintln!(
        "[perf-bench] mixed (160 cards + 40 conns): semantic_hash={sem_ms:.3}ms, overlay_flags={flags_us:.2}us, prepare_frame={frame_ms:.3}ms (draw_ops={draw_ops}, glyphs={glyphs})"
    );
}

#[cfg(feature = "raster")]
#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
#[expect(clippy::disallowed_macros, reason = "benchmark test output")]
#[test]
fn bench_headless_raster_and_png() {
    let mut engine = build_mixed_card_engine(40, 12);
    let cam = engine.camera;
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let opts = canvas_engine::RenderOptions {
        width: 1280,
        height: 800,
        is_dark: false,
        show_grid: true,
    };
    let t0 = Instant::now();
    let png = canvas_engine::render_frame_to_png(&frame, cam, opts);
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert!(png.len() > 100);
    eprintln!(
        "[perf-bench] headless_raster_png (1280x800, 40 cards + 12 conns): {ms:.2}ms ({} KB)",
        png.len() / 1024
    );
}

#[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
#[expect(clippy::disallowed_macros, reason = "benchmark test output")]
#[test]
fn bench_macro_25k_rebuilds_and_commit() {
    let mut engine = build_stroke_engine(25_000);
    let vp = Vec2::new(1440.0, 900.0);
    engine.camera = Camera {
        origin: Vec2::new(-1000.0, -1000.0),
        zoom: 0.08,
    };

    let t_cold = Instant::now();
    let cold_frame = engine.prepare_frame(vp);
    let cold_ms = t_cold.elapsed().as_secs_f64() * 1000.0;
    let cold_segs = cold_frame.ink_segment_count();

    // Warm pan-boundary rebuilds (jump outside 1.5x window each step so static rebuild triggers).
    let t_rebuild = Instant::now();
    let rebuild_iters = 10_u32;
    let mut last_epoch = 0_u64;
    for step in 0..rebuild_iters {
        let sign = if step % 2 == 0 { 1.0 } else { -1.0 };
        engine.camera.origin = Vec2::new(-1000.0 + sign * 8000.0, -1000.0);
        let f = engine.prepare_frame(vp);
        assert_ne!(f.static_epoch, last_epoch);
        last_epoch = f.static_epoch;
    }
    let rebuild_ms = t_rebuild.elapsed().as_secs_f64() * 1000.0 / f64::from(rebuild_iters);

    // Steady pan inside the 1.5x window.
    engine.camera.origin = Vec2::new(-1000.0, -1000.0);
    let _ = engine.prepare_frame(vp);
    engine.camera.origin = Vec2::new(-900.0, -1000.0);
    let _ = engine.prepare_frame(vp);
    let t_pan = Instant::now();
    for step in 0..20_u32 {
        engine.camera.origin = Vec2::new(-900.0 + f64::from(step) * 20.0, -1000.0);
        let _ = engine.prepare_frame(vp);
    }
    let pan_ms = t_pan.elapsed().as_secs_f64() * 1000.0 / 20.0;

    // Single top-z-order stroke commit + prepare_frame on the 25k macro board.
    let t_commit = Instant::now();
    let commit_iters = 10_u32;
    for step in 0..commit_iters {
        let stroke = make_stroke(40_000 + step, 2000.0 + f64::from(step) * 20.0, 2000.0, 25);
        let _ = engine.sync.queue_local_patch(AtomicPatch {
            ops: vec![NodeOp::Upsert(stroke.clone())],
            inverse: vec![NodeOp::Remove(stroke.id)],
            agent_turn: None,
        });
        let _ = engine.prepare_frame(vp);
    }
    let commit_ms = t_commit.elapsed().as_secs_f64() * 1000.0 / f64::from(commit_iters);

    eprintln!(
        "[perf-bench] macro_25k (z=0.08, segs={cold_segs}): cold={cold_ms:.2}ms, warm_rebuild={rebuild_ms:.2}ms, steady_pan={pan_ms:.4}ms, commit_stroke={commit_ms:.2}ms"
    );
}
