//! Tests for the Rust-planned Sparse Quadtree Tile Pyramid:
//! complexity-driven activation, budgeted center-first baking, progressive ancestor mip fallback,
//! LSM hot-stroke buffering + settle compaction, and CPU raster compositing parity.

use canvas_engine::CanvasEngine;
use canvas_engine::frame::tile_pyramid::{MAX_BAKE_TILES_PER_FRAME, TILE_PX};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BoardId, InkPointDelta, InkStroke, Node, NodeId, NodeKind, NodeOp, SyncServerMsg,
};
use std::collections::BTreeMap;

fn make_stroke(idx: u32, x: f64, y: f64, pts: u32) -> Node {
    let mut points = Vec::with_capacity(pts as usize);
    for j in 0..pts {
        let phase = f32::from(u16::try_from(j).unwrap_or(0)) * 0.3;
        points.push(InkPointDelta {
            dx: if j == 0 { 0.0 } else { 4.0 },
            dy: if j == 0 { 0.0 } else { phase.sin() * 3.0 },
            dt_ms: 8,
            pressure: 0.6,
            tilt_x: 0.0,
            tilt_y: 0.0,
        });
    }
    Node {
        id: NodeId(format!("tp_{idx:05}")),
        parent: None,
        bounds: Rect::new(x - 4.0, y - 10.0, f64::from(pts) * 4.0 + 8.0, 20.0),
        rotation_rad: 0.0,
        z_order: format!("a_{idx:05}"),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(x, y),
            created_at_ms: i64::from(idx),
            color: Oklch::new(
                0.35,
                0.12,
                f32::from(u16::try_from((idx * 37) % 360).unwrap_or(0)),
                1.0,
            ),
            base_width: 4.0,
            points,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

fn seed_dense_board(stroke_count: u32) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId("tile-pyramid-dense".to_owned()));
    let mut nodes = Vec::with_capacity(stroke_count as usize);
    for i in 0..stroke_count {
        let x = f64::from(i % 100) * 40.0;
        let y = f64::from(i / 100) * 52.0;
        nodes.push(make_stroke(i, x, y, 10));
    }
    let _ = engine.receive_sync_msg(SyncServerMsg::Snapshot {
        board_id: BoardId("tile-pyramid-dense".to_owned()),
        server_seq: 1,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    });
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.125,
    };
    engine.set_tile_pool_capacity(64);
    engine
}

#[test]
fn sparse_board_stays_direct_vector_with_zero_tiles_baked() {
    let mut engine = seed_dense_board(80);
    let vp = Vec2::new(1024.0, 768.0);
    let (quads, segs) = {
        let f = engine.prepare_frame(vp);
        (f.tile_composite_quad_count(), f.ink_segment_count())
    };
    assert_eq!(quads, 0);
    assert_eq!(engine.pending_tile_bake_count(), 0);
    assert!(segs > 0);
}

fn bake_until_tiled(engine: &mut CanvasEngine, vp: Vec2) -> (usize, usize) {
    let mut total_bakes = 0_usize;
    for _ in 0..16 {
        let (quads, segs, static_ink) = {
            let f = engine.prepare_frame(vp);
            (
                f.tile_composite_quad_count(),
                f.ink_segment_count(),
                f.static_ink_floats,
            )
        };
        let bakes = engine.pending_tile_bake_count();
        assert!(bakes <= MAX_BAKE_TILES_PER_FRAME);
        for b in 0..bakes {
            let job = engine.prepare_tile_bake_frame(b);
            assert!(job.is_some());
            if let Some(j) = job {
                assert_eq!(j.tile_px, TILE_PX);
            }
            total_bakes += 1;
        }
        if quads > 0 {
            assert_eq!(segs, 0);
            assert_eq!(static_ink, 0);
            return (quads, total_bakes);
        }
        assert!(engine.needs_redraw());
        assert!(engine.step_presence(0.016).scene_moved);
    }
    (0, total_bakes)
}

#[test]
fn dense_board_bakes_progressively_then_composites_with_zero_static_swapchain_ink() {
    let mut engine = seed_dense_board(6_000);
    // Add 3 sparse clusters in adjacent level-3 tiles (1,0), (0,1), (1,1) while leaving
    // column x=2 empty — verifies progressive baking of only the 4 non-empty tiles (skipping empty margins).
    let extra = vec![
        make_stroke(7_001, 4_500.0, 400.0, 10),
        make_stroke(7_002, 400.0, 4_500.0, 10),
        make_stroke(7_003, 4_500.0, 4_500.0, 10),
    ];
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: extra.iter().cloned().map(NodeOp::Upsert).collect(),
        inverse: extra.into_iter().map(|n| NodeOp::Remove(n.id)).collect(),
        agent_turn: None,
    });
    engine.camera.origin = Vec2::new(200.0, 200.0);
    let vp = Vec2::new(1024.0, 512.0);

    let (quads, total_bakes) = bake_until_tiled(&mut engine, vp);
    assert_eq!(quads, 4);
    assert_eq!(total_bakes, 4);

    // Steady pan inside already-baked tiles requires 0 bakes and 0 swapchain ink segments!
    engine.camera.origin = Vec2::new(260.0, 240.0);
    let (pan_quads, pan_segs) = {
        let f_pan = engine.prepare_frame(vp);
        (f_pan.tile_composite_quad_count(), f_pan.ink_segment_count())
    };
    assert_eq!(pan_quads, 4);
    assert_eq!(pan_segs, 0);
    assert_eq!(engine.pending_tile_bake_count(), 0);

    // Zooming in 2x immediately keeps 100% coverage via ancestor mip fallback while baking sharp children!
    engine.camera.zoom = 0.25;
    let (zoom_quads, zoom_segs) = {
        let f_zoom = engine.prepare_frame(vp);
        (
            f_zoom.tile_composite_quad_count(),
            f_zoom.ink_segment_count(),
        )
    };
    assert!(zoom_quads > 0);
    assert_eq!(zoom_segs, 0);
    assert!(engine.pending_tile_bake_count() > 0);
}

#[test]
fn lsm_hot_ink_renders_live_above_tiles_then_compacts_on_idle_settle() {
    let mut engine = seed_dense_board(6_000);
    let vp = Vec2::new(1024.0, 512.0);
    for _ in 0..16 {
        let quads = engine.prepare_frame(vp).tile_composite_quad_count();
        for b in 0..engine.pending_tile_bake_count() {
            let _ = engine.prepare_tile_bake_frame(b);
        }
        if quads > 0 {
            break;
        }
    }

    // Commit a new stroke: renders immediately in the hot vector overlay with ZERO tile re-bakes!
    let mut hot = make_stroke(99_001, 400.0, 400.0, 12);
    hot.z_order = "zz_99001".to_owned();
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(hot.clone())],
        inverse: vec![NodeOp::Remove(hot.id)],
        agent_turn: None,
    });
    let (hot_quads, hot_segs) = {
        let f_hot = engine.prepare_frame(vp);
        (f_hot.tile_composite_quad_count(), f_hot.ink_segment_count())
    };
    assert!(hot_quads > 0);
    assert!(hot_segs > 0);
    assert_eq!(engine.pending_tile_bake_count(), 0);

    // Advance idle settle timer (> 0.35s): first tick keeps loop alive via `zoom_settling`,
    // second tick crosses settle threshold and requests compaction via `scene_moved`.
    let step1 = engine.step_presence(0.20);
    assert!(step1.zoom_settling && !step1.scene_moved);
    let step2 = engine.step_presence(0.20);
    assert!(step2.scene_moved);
    let (comp_quads, comp_segs) = {
        let f_compacted = engine.prepare_frame(vp);
        (
            f_compacted.tile_composite_quad_count(),
            f_compacted.ink_segment_count(),
        )
    };
    assert!(comp_quads > 0);
    assert_eq!(comp_segs, 0);
    assert!(engine.pending_tile_bake_count() >= 1);
}

#[cfg(feature = "raster")]
#[test]
fn tiled_composite_matches_direct_cpu_raster_parity() {
    use canvas_engine::RenderOptions;
    use canvas_engine::frame::tile_pyramid::TILE_QUAD_FLOATS;
    use canvas_engine::raster::render_frame_to_rgba;

    let vp = Vec2::new(512.0, 512.0);
    let mut tiled = seed_dense_board(6_000);
    let mut direct = seed_dense_board(6_000);
    direct.set_tile_pool_capacity(0);
    tiled.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.125,
    };
    direct.camera = tiled.camera;

    // Bake tiles into a simulated 64-layer CPU RGBA pool.
    let mut pool: Vec<Vec<u8>> = vec![vec![0; (TILE_PX * TILE_PX * 4) as usize]; 64];
    for _ in 0..8 {
        let quads = tiled.prepare_frame(vp).tile_composite_quad_count();
        let bakes = tiled.pending_tile_bake_count();
        for b in 0..bakes {
            if let Some(job) = tiled.prepare_tile_bake_frame(b) {
                let tile_cam = Camera {
                    origin: Vec2::new(job.origin_x, job.origin_y),
                    zoom: f64::from(job.zoom),
                };
                let rgba = render_frame_to_rgba(
                    &job.as_gpu_frame(),
                    tile_cam,
                    RenderOptions {
                        width: job.tile_px,
                        height: job.tile_px,
                        is_dark: false,
                        show_grid: false,
                    },
                );
                if let Some(slot) = pool.get_mut(usize::from(job.layer)) {
                    *slot = rgba;
                }
            }
        }
        if quads > 0 && bakes == 0 {
            break;
        }
    }

    let f_tiled = tiled.prepare_frame(vp);
    assert_eq!(f_tiled.tile_composite_quad_count(), 1);
    let quad = f_tiled.tile_composite_floats;
    assert_eq!(quad.len(), TILE_QUAD_FLOATS);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "tile layer index packed as non-negative integer f32"
    )]
    let layer = quad.get(8).copied().unwrap_or(0.0).max(0.0) as usize;
    let tile_rgba = pool.get(layer).map_or(&[][..], Vec::as_slice);

    let direct_cam = direct.camera;
    let direct_rgba = render_frame_to_rgba(
        &direct.prepare_frame(vp),
        direct_cam,
        RenderOptions {
            width: 512,
            height: 512,
            is_dark: false,
            show_grid: false,
        },
    );
    assert_eq!(tile_rgba.len(), direct_rgba.len());
    let mut max_diff = 0_u8;
    for (&a, &b) in tile_rgba.iter().zip(direct_rgba.iter()) {
        max_diff = max_diff.max(a.abs_diff(b));
    }
    assert!(
        max_diff <= 1,
        "baked 512x512 tile must match direct CPU raster (max_diff={max_diff})"
    );
}

#[test]
fn media_loading_keeps_tiling_active_and_invalidates_only_intersecting_tile() {
    use canvas_schema::{BlobHash, MediaFrame, MediaSource};

    let mut engine = seed_dense_board(6_000);
    let make_media = |id: &str, x: f64, sha: String, z: &str| Node {
        id: NodeId(id.to_owned()),
        bounds: Rect::new(x, 200.0, 180.0, 120.0),
        z_order: z.to_owned(),
        parent: None,
        rotation_rad: 0.0,
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash(sha),
                mime: "image/png".to_owned(),
            },
            is_locked: false,
            crop: None,
            frame: MediaFrame::default(),
        },
        extra: BTreeMap::new(),
    };
    let sha_a = "a".repeat(64);
    let sha_b = "b".repeat(64);
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![
            NodeOp::Upsert(make_media("media_a", 200.0, sha_a.clone(), "z1")),
            NodeOp::Upsert(make_media("media_b", 4_500.0, sha_b.clone(), "z2")),
        ],
        inverse: vec![],
        agent_turn: None,
    });

    engine.set_media_asset_status(&sha_a, None, canvas_engine::MediaAssetStatus::Loading);
    engine.set_media_asset_status(&sha_b, None, canvas_engine::MediaAssetStatus::Loading);

    let vp = Vec2::new(1280.0, 800.0);
    let (quads, initial_bakes) = bake_until_tiled(&mut engine, vp);
    assert!(quads >= 2 && initial_bakes >= 2);
    // Steady frame after bakes finish schedules zero additional bakes.
    let f_steady = engine.prepare_frame(vp);
    assert_eq!(f_steady.tile_composite_quad_count(), quads);
    assert_eq!(engine.pending_tile_bake_count(), 0);

    // Transition ONLY media_a from Loading -> Loaded: ONLY the single tile intersecting media_a re-bakes.
    engine.set_media_asset_status(&sha_a, None, canvas_engine::MediaAssetStatus::Loaded);
    let _ = engine.prepare_frame(vp);
    assert_eq!(
        engine.pending_tile_bake_count(),
        1,
        "only the single tile intersecting media_a should re-bake"
    );
    assert!(engine.prepare_tile_bake_frame(0).is_some());
    let f_settled = engine.prepare_frame(vp);
    assert_eq!(f_settled.tile_composite_quad_count(), quads);
    assert_eq!(engine.pending_tile_bake_count(), 0);
}

#[test]
fn zooming_in_to_sparse_closeup_exits_tiling_cleanly() {
    let mut engine = seed_dense_board(6_000);
    let vp = Vec2::new(1280.0, 800.0);
    let (quads, _) = bake_until_tiled(&mut engine, vp);
    assert!(quads > 0);

    // Zoom in to 1.6x over a sparse corner (few visible strokes -> < TILE_EXIT_PRIMITIVES).
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 1.6,
    };
    let f_close = engine.prepare_frame(vp);
    assert_eq!(
        f_close.tile_composite_quad_count(),
        0,
        "sparse closeup should exit tiling into crisp direct vector"
    );
    assert!(f_close.ink_segment_count() > 0);
    assert_eq!(engine.pending_tile_bake_count(), 0);
}

#[test]
fn cancelled_or_unprepared_pending_bake_never_composites_unbaked_layer() {
    let mut engine = seed_dense_board(6_000);
    let vp = Vec2::new(1280.0, 800.0);

    // Frame 1 enters tiling and schedules tile (0,0), but we intentionally DO NOT call prepare_tile_bake_frame.
    let _ = engine.prepare_frame(vp);
    assert_eq!(engine.pending_tile_bake_count(), 1);

    // Frame 2 must revert the unprepared slot back to unready and RE-SCHEDULE its bake (not 0 bakes!).
    let _ = engine.prepare_frame(vp);
    assert_eq!(
        engine.pending_tile_bake_count(),
        1,
        "unprepared tile slot must revert to unready and re-schedule baking instead of compositing a blank layer"
    );

    // Once prepared, Frame 3 settles with 0 pending bakes and composites the baked layer.
    assert!(engine.prepare_tile_bake_frame(0).is_some());
    let f3 = engine.prepare_frame(vp);
    assert_eq!(f3.tile_composite_quad_count(), 1);
    assert_eq!(engine.pending_tile_bake_count(), 0);
}

#[test]
#[ignore = "release-mode scalability benchmark"]
#[expect(
    clippy::disallowed_methods,
    clippy::disallowed_macros,
    reason = "release benchmark timing and stdout/stderr reporting"
)]
fn bench_tile_pyramid_25k_pan_zoom_and_hot_ink() {
    use std::time::Instant;

    let mut engine = seed_dense_board(25_000);
    engine.camera = Camera {
        origin: Vec2::new(200.0, 200.0),
        zoom: 0.08,
    };
    let vp = Vec2::new(1440.0, 900.0);
    let (quads, bakes) = bake_until_tiled(&mut engine, vp);
    assert!(quads > 0 && bakes > 0);

    // 1. Steady pan inside tiled pyramid (60 frames)
    let t_pan = Instant::now();
    let mut pan_segs = 0_usize;
    for i in 0..60_u32 {
        engine.camera.origin = Vec2::new(200.0 + f64::from(i) * 4.0, 200.0 + f64::from(i) * 2.0);
        let f = engine.prepare_frame(vp);
        pan_segs += f.ink_segment_count();
    }
    let pan_ms = t_pan.elapsed().as_secs_f64() * 1000.0 / 60.0;

    // 2. Continuous 2x zoom sweep with ancestor mip fallback + budgeted tile bake (12 frames)
    let t_zoom = Instant::now();
    let mut zoom_bakes = 0_usize;
    let mut zoom_segs = 0_usize;
    for i in 1..=12_u32 {
        engine.camera.zoom = 0.08 * (1.0 + f64::from(i) * 0.08);
        let f = engine.prepare_frame(vp);
        zoom_segs += f.ink_segment_count();
        let n = engine.pending_tile_bake_count();
        for b in 0..n {
            let _ = engine.prepare_tile_bake_frame(b);
            zoom_bakes += 1;
        }
    }
    let zoom_ms = t_zoom.elapsed().as_secs_f64() * 1000.0 / 12.0;

    // 3. Hot stroke commit directly onto tiled 25k board (10 strokes, 0 tile re-bakes)
    let t_hot = Instant::now();
    for s in 0..10_u32 {
        let mut hot = make_stroke(90_000 + s, 500.0 + f64::from(s) * 20.0, 500.0, 12);
        hot.z_order = format!("zz_{s:05}");
        let _ = engine.sync.queue_local_patch(AtomicPatch {
            ops: vec![NodeOp::Upsert(hot.clone())],
            inverse: vec![NodeOp::Remove(hot.id)],
            agent_turn: None,
        });
        let _ = engine.prepare_frame(vp);
    }
    let hot_ms = t_hot.elapsed().as_secs_f64() * 1000.0 / 10.0;

    eprintln!(
        "[tile-bench] 25k strokes (quads={quads}, warmup_bakes={bakes}): pan={pan_ms:.4}ms (swapchain_segs={pan_segs}), zoom_sweep={zoom_ms:.3}ms (bakes={zoom_bakes}, swapchain_segs={zoom_segs}), hot_commit={hot_ms:.3}ms"
    );
}
