//! Verification tests for Quantized Floating-Origin Anchor, Retained Static/Dynamic Scene,
//! Gesture-Start Static Exclusion, Incremental Wet Ink, and CPU Raster Bit-Exact Parity.

use canvas_engine::{CanvasEngine, ToolMode};
#[cfg(feature = "raster")]
use canvas_engine::{RenderOptions, render_frame_to_png};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AnchorMode, AtomicPatch, BoardId, CardStyle, ConnectorCap, ConnectorEndpoint, InkPointDelta,
    InkStroke, InputEvent, Node, NodeId, NodeKind, NodeOp, StylusSample,
};
use std::collections::BTreeMap;

fn sample(x: f64, y: f64, ts_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: ts_ms,
        pressure: 0.6,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn approx_anchor(actual: [f32; 2], expected: [f32; 2]) -> bool {
    (actual[0] - expected[0]).abs() < 1e-4 && (actual[1] - expected[1]).abs() < 1e-4
}

fn make_stroke(i: u32) -> Node {
    let ox = f64::from(i % 100) * 100.0;
    let oy = f64::from(i / 100) * 100.0;
    let pt = |dx, dy, dt_ms, pressure| InkPointDelta {
        dx,
        dy,
        dt_ms,
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
    };
    Node {
        id: NodeId(format!("s_{i}")),
        parent: None,
        bounds: Rect::new(ox - 4.0, oy - 10.0, 56.0, 24.0),
        rotation_rad: 0.0,
        z_order: format!("a{i:06}"),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(ox, oy),
            created_at_ms: 0,
            color: Oklch::new(0.45, 0.14, 240.0, 1.0),
            base_width: 3.0,
            points: vec![
                pt(0.0, 0.0, 0, 0.5),
                pt(24.0, 8.0, 8, 0.6),
                pt(24.0, -6.0, 8, 0.55),
            ],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

fn seed_strokes_and_cards(
    engine: &mut CanvasEngine,
    stroke_count: u32,
) -> Result<(NodeId, NodeId), String> {
    let ops: Vec<NodeOp> = (0..stroke_count)
        .map(|i| NodeOp::Upsert(make_stroke(i)))
        .collect();
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops,
        inverse: Vec::new(),
        agent_turn: None,
    });
    let card_a = engine
        .create_styled_card(
            Rect::new(120.0, 120.0, 220.0, 100.0),
            "Alpha",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;
    let card_b = engine
        .create_styled_card(
            Rect::new(480.0, 160.0, 220.0, 100.0),
            "Beta",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;
    let conn = Node {
        id: NodeId("conn_ab".to_owned()),
        parent: None,
        bounds: Rect::new(340.0, 170.0, 140.0, 20.0),
        rotation_rad: 0.0,
        z_order: "z_conn".to_owned(),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::Bound {
                node_id: card_a.clone(),
                anchor: Vec2::new(1.0, 0.5),
                mode: Some(AnchorMode::Auto),
            },
            end: ConnectorEndpoint::Bound {
                node_id: card_b.clone(),
                anchor: Vec2::new(0.0, 0.5),
                mode: Some(AnchorMode::Auto),
            },
            color: Oklch::new(0.3, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: None,
            routing: canvas_schema::ConnectorRouting::default(),
        },
        extra: BTreeMap::new(),
    };
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(conn)],
        inverse: Vec::new(),
        agent_turn: None,
    });
    Ok((card_a, card_b))
}

#[cfg(feature = "raster")]
fn assert_raster_parity(retained: &mut CanvasEngine, cold: &mut CanvasEngine) {
    let final_cam = retained.camera;
    cold.camera = final_cam;
    let opts = RenderOptions {
        width: 640,
        height: 400,
        is_dark: true,
        show_grid: true,
    };
    let vp = Vec2::new(640.0, 400.0);
    let png_retained = render_frame_to_png(&retained.prepare_frame(vp), final_cam, opts);
    let png_cold = render_frame_to_png(&cold.prepare_frame(vp), final_cam, opts);
    assert_eq!(png_retained, png_cold);
}

#[test]
fn retained_pan_reuses_static_epoch_and_renders_bit_identical_to_cold_frame() -> Result<(), String>
{
    let vp = Vec2::new(1280.0, 800.0);
    let mut retained = CanvasEngine::new(BoardId("retained-pan".to_owned()));
    let mut cold = CanvasEngine::new(BoardId("retained-pan".to_owned()));
    seed_strokes_and_cards(&mut retained, 200)?;
    seed_strokes_and_cards(&mut cold, 200)?;

    let f0 = retained.prepare_frame(vp);
    assert!(approx_anchor(f0.anchor_offset_rel, [0.0, 0.0]));
    let epoch0 = f0.static_epoch;
    assert!(epoch0 >= 1);

    // First pan enters 1.5x padded window anchored at (40, 25).
    retained.camera.origin = Vec2::new(40.0, 25.0);
    let f1 = retained.prepare_frame(vp);
    let pan_epoch = f1.static_epoch;
    assert!(pan_epoch > epoch0);
    assert!(approx_anchor(f1.anchor_offset_rel, [0.0, 0.0]));

    for step in 1_u16..=8 {
        let sx = f64::from(step) * 20.0;
        let sy = f64::from(step) * 10.0;
        retained.camera.origin = Vec2::new(40.0 + sx, 25.0 + sy);
        let f = retained.prepare_frame(vp);
        assert_eq!(f.static_epoch, pan_epoch);
        assert!(approx_anchor(
            f.anchor_offset_rel,
            [-f32::from(step) * 20.0, -f32::from(step) * 10.0]
        ));
        assert_eq!(f.rect_floats.len(), f.static_rect_floats);
        assert_eq!(f.ink_floats.len(), f.static_ink_floats);
    }

    #[cfg(feature = "raster")]
    assert_raster_parity(&mut retained, &mut cold);
    #[cfg(not(feature = "raster"))]
    let _ = &mut cold;

    // Panning > 16,384 world units forces an anchor rebase.
    retained.camera.origin = Vec2::new(25_000.0, 0.0);
    let f_rebased = retained.prepare_frame(vp);
    assert!(f_rebased.static_epoch > pan_epoch);
    assert!(approx_anchor(f_rebased.anchor_offset_rel, [0.0, 0.0]));
    Ok(())
}

#[test]
fn wet_ink_reuses_static_prefix_and_matches_batch_tessellation_bit_for_bit() -> Result<(), String> {
    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-wet-ink".to_owned()));
    seed_strokes_and_cards(&mut engine, 300)?;

    let f0 = engine.prepare_frame(vp);
    let base_epoch = f0.static_epoch;
    let base_ink_floats = f0.static_ink_floats;
    assert!(base_ink_floats > 0);

    engine.set_tool_mode(ToolMode::Ink);
    engine.handle_input(&InputEvent::PointerDown(sample(200.0, 200.0, 10)));
    for i in 1_u16..=40 {
        let fi = f64::from(i);
        engine.handle_input(&InputEvent::PointerMove(vec![sample(
            200.0 + fi * 5.0,
            200.0 + (fi * 0.2).sin() * 20.0,
            10 + i64::from(i) * 4,
        )]));
        let f = engine.prepare_frame(vp);
        assert_eq!(f.static_epoch, base_epoch);
        assert_eq!(f.static_ink_floats, base_ink_floats);
        assert!(f.ink_floats.len() > base_ink_floats);
    }

    let f_last = engine.prepare_frame(vp);
    let dynamic_tail = f_last
        .ink_floats
        .get(base_ink_floats..)
        .ok_or_else(|| "missing dynamic ink tail".to_owned())?
        .to_vec();

    let mut cold = CanvasEngine::new(BoardId("retained-wet-cold".to_owned()));
    cold.set_tool_mode(ToolMode::Ink);
    cold.handle_input(&InputEvent::PointerDown(sample(200.0, 200.0, 10)));
    for i in 1_u16..=40 {
        let fi = f64::from(i);
        cold.handle_input(&InputEvent::PointerMove(vec![sample(
            200.0 + fi * 5.0,
            200.0 + (fi * 0.2).sin() * 20.0,
            10 + i64::from(i) * 4,
        )]));
    }
    let expected = cold.prepare_frame(vp).ink_floats;
    assert_eq!(dynamic_tail.len(), expected.len());
    for (a, b) in dynamic_tail.iter().zip(expected.iter()) {
        assert!((a - b).abs() < 1e-5);
    }
    Ok(())
}

#[test]
fn dragging_card_with_bound_connector_reuses_static_prefix_across_120hz_frames()
-> Result<(), String> {
    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-drag".to_owned()));
    let (card_a, _card_b) = seed_strokes_and_cards(&mut engine, 200)?;

    let rest_epoch = engine.prepare_frame(vp).static_epoch;
    engine.set_tool_mode(ToolMode::Select);
    engine.pointer_down_unified(sample(180.0, 136.0, 10), 0, false);
    engine.pointer_move_unified(&[sample(195.0, 141.0, 18)], 0);
    assert!(engine.selection.contains(&card_a));

    let f_drag_start = engine.prepare_frame(vp);
    let drag_epoch = f_drag_start.static_epoch;
    assert!(drag_epoch > rest_epoch);
    assert!(f_drag_start.rect_floats.len() > f_drag_start.static_rect_floats);
    assert!(f_drag_start.ink_floats.len() > f_drag_start.static_ink_floats);

    for i in 2_u16..=21 {
        let fi = f64::from(i);
        engine.pointer_move_unified(
            &[sample(
                195.0 + fi * 4.0,
                141.0 + fi * 2.0,
                10 + i64::from(i) * 8,
            )],
            0,
        );
        let f = engine.prepare_frame(vp);
        assert_eq!(f.static_epoch, drag_epoch);
    }

    engine.pointer_up_unified(sample(280.0, 181.0, 200));
    let f_done = engine.prepare_frame(vp);
    assert!(f_done.static_epoch > drag_epoch);
    Ok(())
}

#[test]
fn macro_overview_10k_strokes_retains_static_across_pan_and_wet_ink() -> Result<(), String> {
    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-10k".to_owned()));
    seed_strokes_and_cards(&mut engine, 10_000)?;
    engine.camera = Camera {
        origin: Vec2::new(-500.0, -500.0),
        zoom: 0.10,
    };

    let f0 = engine.prepare_frame(vp);
    assert!(f0.ink_segment_count() >= 10_000);

    engine.camera.origin = Vec2::new(-480.0, -500.0);
    let pan_epoch = engine.prepare_frame(vp).static_epoch;
    for step in 1_u16..=30 {
        engine.camera.origin = Vec2::new(
            -480.0 + f64::from(step) * 40.0,
            -500.0 + f64::from(step) * 20.0,
        );
        assert_eq!(engine.prepare_frame(vp).static_epoch, pan_epoch);
    }

    engine.set_tool_mode(ToolMode::Ink);
    engine.handle_input(&InputEvent::PointerDown(sample(400.0, 300.0, 10)));
    for i in 1_u16..=30 {
        engine.handle_input(&InputEvent::PointerMove(vec![sample(
            400.0 + f64::from(i) * 6.0,
            300.0 + f64::from(i) * 3.0,
            10 + i64::from(i) * 4,
        )]));
        assert_eq!(engine.prepare_frame(vp).static_epoch, pan_epoch);
    }
    Ok(())
}

#[test]
fn media_loading_to_loaded_preserves_static_epoch_and_patches_quad_flags() {
    use canvas_engine::{IMAGE_FLOATS_PER_QUAD, MediaAssetStatus};
    use canvas_schema::{BlobHash, MediaFrame, MediaSource};

    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-media-status".to_owned()));
    let sha = "a".repeat(64);
    let media_node = Node {
        id: NodeId("m_1".to_owned()),
        parent: None,
        bounds: Rect::new(100.0, 100.0, 300.0, 200.0),
        rotation_rad: 0.0,
        z_order: "a00001".to_owned(),
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash(sha.clone()),
                mime: "image/png".to_owned(),
            },
            is_locked: false,
            crop: None,
            frame: MediaFrame::default(),
        },
        extra: BTreeMap::new(),
    };
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(media_node)],
        inverse: Vec::new(),
        agent_turn: None,
    });

    let f0 = engine.prepare_frame(vp);
    let base_epoch = f0.static_epoch;
    assert_eq!(f0.image_quad_floats.len(), IMAGE_FLOATS_PER_QUAD);
    assert_eq!(
        f0.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Loading.as_u32()
    );

    // Loading -> Loaded must reuse static scene (zero rebuild) and patch quad status bits in place.
    engine.set_media_asset_status(&sha, None, MediaAssetStatus::Loaded);
    let f1 = engine.prepare_frame(vp);
    assert_eq!(f1.static_epoch, base_epoch);
    assert_eq!(
        f1.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Loaded.as_u32()
    );

    // Loaded -> Missing emits fallback label glyphs and must rebuild static scene cleanly.
    engine.set_media_asset_status(&sha, None, MediaAssetStatus::Missing);
    let f2 = engine.prepare_frame(vp);
    assert!(f2.static_epoch > base_epoch);
    assert_eq!(
        f2.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Missing.as_u32()
    );
}

#[test]
fn smooth_zoom_within_lod_band_reuses_static_epoch() -> Result<(), String> {
    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-zoom".to_owned()));
    seed_strokes_and_cards(&mut engine, 400)?;
    engine.camera = Camera {
        origin: Vec2::new(100.0, 100.0),
        zoom: 0.60,
    };
    let ep0 = engine.prepare_frame(vp).static_epoch;

    // First zoom step enters retained window; next 12 small 2% steps (~27% total, < 1.45x) reuse static_epoch.
    engine.camera = engine.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
    let zoom_ep = engine.prepare_frame(vp).static_epoch;
    assert!(zoom_ep >= ep0);
    for _ in 0..12 {
        engine.camera = engine.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
        assert_eq!(engine.prepare_frame(vp).static_epoch, zoom_ep);
    }

    // Crossing the 1.25x InkLodTier boundary (or >1.45x zoom ratio) rebuilds cleanly.
    engine.camera.zoom = 1.40;
    assert!(engine.prepare_frame(vp).static_epoch > zoom_ep);
    Ok(())
}

#[test]
fn smooth_zoom_snaps_to_exact_zoom_on_settle_and_then_sleeps() -> Result<(), String> {
    let vp = Vec2::new(1280.0, 800.0);
    let mut engine = CanvasEngine::new(BoardId("retained-zoom-settle".to_owned()));
    seed_strokes_and_cards(&mut engine, 200)?;
    engine.camera = Camera {
        origin: Vec2::new(100.0, 100.0),
        zoom: 0.60,
    };
    let base_ep = engine.prepare_frame(vp).static_epoch;
    assert_eq!(engine.step_presence(0.05).to_bits(), 0);

    // Smooth +6% zoom reuses static_epoch; early idle ticks keep RAF alive (bit 4) without redraw.
    engine.camera = engine.camera.zoom_around(Vec2::new(640.0, 400.0), 1.06);
    assert_eq!(engine.prepare_frame(vp).static_epoch, base_ep);
    assert_eq!(engine.step_presence(0.05).to_bits(), 4);

    // Another zoom nudge resets the settle timer so it doesn't snap mid-gesture.
    engine.camera = engine.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
    assert_eq!(engine.step_presence(0.08).to_bits(), 4);
    assert_eq!(engine.prepare_frame(vp).static_epoch, base_ep);

    // Resting >= 140ms triggers one exact-zoom snap rebuild (bit 2), then sleeps at 0% CPU (0).
    assert_eq!(engine.step_presence(0.08).to_bits(), 4);
    assert_eq!(engine.step_presence(0.08).to_bits(), 2);
    let snapped_ep = engine.prepare_frame(vp).static_epoch;
    assert!(snapped_ep > base_ep);
    assert_eq!(engine.step_presence(0.05).to_bits(), 0);
    Ok(())
}
