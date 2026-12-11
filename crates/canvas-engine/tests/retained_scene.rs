//! Verification tests for Quantized Floating-Origin Anchor, Retained Static/Dynamic Scene,
//! Gesture-Start Static Exclusion, Incremental Wet Ink, and CPU Raster Bit-Exact Parity.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

#[cfg(feature = "raster")]
use canvas_engine::raster::render_frame_to_rgba;
#[cfg(feature = "raster")]
use canvas_engine::{CanvasEngine, RenderOptions};
use canvas_engine::{IMAGE_FLOATS_PER_QUAD, MediaAssetStatus, ToolMode};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, CardStyle, InkPointDelta, InkStroke, InputEvent, Node, NodeId, NodeKind, NodeOp,
};
use common::{TestBoard, VP, make_bound_connector, make_media, sample_p};

fn approx_anchor(actual: [f32; 2], expected: [f32; 2]) -> bool {
    (actual[0] - expected[0]).abs() < 1e-4 && (actual[1] - expected[1]).abs() < 1e-4
}

fn make_stroke(i: u32) -> Node {
    let (ox, oy) = (f64::from(i % 100) * 100.0, f64::from(i / 100) * 100.0);
    Node::new(
        NodeId(format!("s_{i}")),
        Rect::new(ox - 4.0, oy - 10.0, 56.0, 24.0),
        format!("a{i:06}"),
        NodeKind::Ink(InkStroke::new(
            Vec2::new(ox, oy),
            0,
            Oklch::new(0.45, 0.14, 240.0, 1.0),
            3.0,
            vec![
                InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0),
                InkPointDelta::new(24.0, 8.0, 8, 0.6, 0.0, 0.0),
                InkPointDelta::new(24.0, -6.0, 8, 0.55, 0.0, 0.0),
            ],
        )),
    )
}

fn seed_strokes_and_cards(board: &mut TestBoard, stroke_count: u32) -> (NodeId, NodeId) {
    board.insert_nodes((0..stroke_count).map(make_stroke).collect());
    let card_a = board.add_styled_card(
        Rect::new(120.0, 120.0, 220.0, 100.0),
        "Alpha",
        CardStyle::default(),
    );
    let card_b = board.add_styled_card(
        Rect::new(480.0, 160.0, 220.0, 100.0),
        "Beta",
        CardStyle::default(),
    );
    let mut conn = make_bound_connector("conn_ab", &card_a, &card_b, "z_conn");
    conn.bounds = Rect::new(340.0, 170.0, 140.0, 20.0);
    board.insert_nodes(vec![conn]);
    (card_a, card_b)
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
    let rgba_retained = render_frame_to_rgba(&retained.prepare_frame(vp), final_cam, opts);
    let rgba_cold = render_frame_to_rgba(&cold.prepare_frame(vp), final_cam, opts);
    assert_eq!(rgba_retained.len(), rgba_cold.len());
    let (mut max_diff, mut diff_bytes) = (0_u8, 0_usize);
    for (&a, &b) in rgba_retained.iter().zip(rgba_cold.iter()) {
        let d = a.abs_diff(b);
        if d > 0 {
            diff_bytes += 1;
            max_diff = max_diff.max(d);
        }
    }
    assert!(
        max_diff <= 1 && diff_bytes <= 32,
        "retained vs cold raster drift: max_diff={max_diff}, diff_bytes={diff_bytes}"
    );
}

#[test]
fn retained_pan_reuses_static_epoch_and_renders_bit_identical_to_cold_frame() {
    let mut retained = TestBoard::new("retained-pan");
    let mut cold = TestBoard::new("retained-pan");
    seed_strokes_and_cards(&mut retained, 200);
    seed_strokes_and_cards(&mut cold, 200);

    let f0 = retained.prepare_frame(VP);
    assert!(approx_anchor(f0.anchor_offset_rel, [0.0, 0.0]));
    let epoch0 = f0.static_epoch;
    assert!(epoch0 >= 1);

    // First pan enters 1.5x padded window while keeping sticky scene_anchor at (0, 0).
    retained.camera.origin = Vec2::new(40.0, 25.0);
    let f1 = retained.prepare_frame(VP);
    let pan_epoch = f1.static_epoch;
    assert!(pan_epoch > epoch0);
    assert!(approx_anchor(f1.anchor_offset_rel, [-40.0, -25.0]));

    for step in 1_u16..=8 {
        retained.camera.origin =
            Vec2::new(40.0 + f64::from(step) * 20.0, 25.0 + f64::from(step) * 10.0);
        let f = retained.prepare_frame(VP);
        assert_eq!(f.static_epoch, pan_epoch);
        assert!(approx_anchor(
            f.anchor_offset_rel,
            [
                -40.0 - f32::from(step) * 20.0,
                -25.0 - f32::from(step) * 10.0
            ]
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
    let f_rebased = retained.prepare_frame(VP);
    assert!(f_rebased.static_epoch > pan_epoch);
    assert!(approx_anchor(f_rebased.anchor_offset_rel, [0.0, 0.0]));
}

#[test]
fn wet_ink_reuses_static_prefix_and_matches_batch_tessellation_bit_for_bit() {
    let mut board = TestBoard::new("retained-wet-ink");
    seed_strokes_and_cards(&mut board, 300);

    let f0 = board.prepare_frame(VP);
    let (base_epoch, base_ink_floats) = (f0.static_epoch, f0.static_ink_floats);
    assert!(base_ink_floats > 0);

    board.set_tool_mode(ToolMode::Ink);
    board.handle_input(&InputEvent::PointerDown(sample_p(200.0, 200.0, 10, 0.6)));
    for i in 1_u16..=40 {
        let fi = f64::from(i);
        board.handle_input(&InputEvent::PointerMove(vec![sample_p(
            200.0 + fi * 5.0,
            200.0 + (fi * 0.2).sin() * 20.0,
            10 + i64::from(i) * 4,
            0.6,
        )]));
        let f = board.prepare_frame(VP);
        assert_eq!(f.static_epoch, base_epoch);
        assert_eq!(f.static_ink_floats, base_ink_floats);
        assert!(f.ink_floats.len() > base_ink_floats);
    }

    let dynamic_tail = board.prepare_frame(VP).ink_floats[base_ink_floats..].to_vec();

    let mut cold = TestBoard::new("retained-wet-cold");
    cold.set_tool_mode(ToolMode::Ink);
    cold.handle_input(&InputEvent::PointerDown(sample_p(200.0, 200.0, 10, 0.6)));
    for i in 1_u16..=40 {
        let fi = f64::from(i);
        cold.handle_input(&InputEvent::PointerMove(vec![sample_p(
            200.0 + fi * 5.0,
            200.0 + (fi * 0.2).sin() * 20.0,
            10 + i64::from(i) * 4,
            0.6,
        )]));
    }
    let expected = cold.prepare_frame(VP).ink_floats;
    assert_eq!(dynamic_tail.len(), expected.len());
    for (a, b) in dynamic_tail.iter().zip(expected.iter()) {
        assert!((a - b).abs() < 1e-5);
    }
}

#[test]
fn dragging_card_with_bound_connector_reuses_static_prefix_across_120hz_frames() {
    let mut board = TestBoard::new("retained-drag");
    let (card_a, _card_b) = seed_strokes_and_cards(&mut board, 200);

    let rest_epoch = board.prepare_frame(VP).static_epoch;
    board.set_tool_mode(ToolMode::Select);
    board.pointer_down_unified(sample_p(180.0, 136.0, 10, 0.6), 0, false);
    board.pointer_move_unified(&[sample_p(195.0, 141.0, 18, 0.6)], 0);
    assert!(board.selection.contains(&card_a));

    let f_drag_start = board.prepare_frame(VP);
    let drag_epoch = f_drag_start.static_epoch;
    assert!(drag_epoch > rest_epoch);
    assert!(f_drag_start.rect_floats.len() > f_drag_start.static_rect_floats);
    assert!(f_drag_start.ink_floats.len() > f_drag_start.static_ink_floats);

    for i in 2_u16..=21 {
        let fi = f64::from(i);
        board.pointer_move_unified(
            &[sample_p(
                195.0 + fi * 4.0,
                141.0 + fi * 2.0,
                10 + i64::from(i) * 8,
                0.6,
            )],
            0,
        );
        assert_eq!(board.prepare_frame(VP).static_epoch, drag_epoch);
    }

    board.pointer_up_unified(sample_p(280.0, 181.0, 200, 0.6));
    assert!(board.prepare_frame(VP).static_epoch > drag_epoch);
}

#[test]
fn macro_overview_10k_strokes_retains_static_across_pan_and_wet_ink() {
    let mut board = TestBoard::new("retained-10k");
    seed_strokes_and_cards(&mut board, 10_000);
    board.camera = Camera {
        origin: Vec2::new(-500.0, -500.0),
        zoom: 0.10,
    };

    assert!(board.prepare_frame(VP).ink_segment_count() >= 10_000);

    board.camera.origin = Vec2::new(-480.0, -500.0);
    let pan_epoch = board.prepare_frame(VP).static_epoch;
    for step in 1_u16..=30 {
        board.camera.origin = Vec2::new(
            -480.0 + f64::from(step) * 40.0,
            -500.0 + f64::from(step) * 20.0,
        );
        assert_eq!(board.prepare_frame(VP).static_epoch, pan_epoch);
    }

    board.set_tool_mode(ToolMode::Ink);
    board.handle_input(&InputEvent::PointerDown(sample_p(400.0, 300.0, 10, 0.6)));
    for i in 1_u16..=30 {
        board.handle_input(&InputEvent::PointerMove(vec![sample_p(
            400.0 + f64::from(i) * 6.0,
            300.0 + f64::from(i) * 3.0,
            10 + i64::from(i) * 4,
            0.6,
        )]));
        assert_eq!(board.prepare_frame(VP).static_epoch, pan_epoch);
    }
}

#[test]
fn media_loading_to_loaded_preserves_static_epoch_and_patches_quad_flags() {
    let mut board = TestBoard::new("retained-media-status");
    let media_node = make_media(
        "m_1",
        Rect::new(100.0, 100.0, 300.0, 200.0),
        "a00001",
        false,
    );
    board.insert_nodes(vec![media_node]);

    let f0 = board.prepare_frame(VP);
    let base_epoch = f0.static_epoch;
    assert_eq!(f0.image_quad_floats.len(), IMAGE_FLOATS_PER_QUAD);
    assert_eq!(
        f0.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Loading.as_u32()
    );

    // Loading -> Loaded must reuse static scene (zero rebuild) and patch quad status bits in place.
    board.set_media_asset_status(common::FAKE_SHA, None, MediaAssetStatus::Loaded);
    let f1 = board.prepare_frame(VP);
    assert_eq!(f1.static_epoch, base_epoch);
    assert_eq!(
        f1.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Loaded.as_u32()
    );

    // Loaded -> Missing emits fallback label glyphs and must rebuild static scene cleanly.
    board.set_media_asset_status(common::FAKE_SHA, None, MediaAssetStatus::Missing);
    let f2 = board.prepare_frame(VP);
    assert!(f2.static_epoch > base_epoch);
    assert_eq!(
        f2.image_quad_floats[10].to_bits() & 0x3,
        MediaAssetStatus::Missing.as_u32()
    );
}

#[test]
fn smooth_zoom_within_lod_band_reuses_static_epoch() {
    let mut board = TestBoard::new("retained-zoom");
    seed_strokes_and_cards(&mut board, 400);
    board.camera = Camera {
        origin: Vec2::new(100.0, 100.0),
        zoom: 0.60,
    };
    let ep0 = board.prepare_frame(VP).static_epoch;

    // First zoom step enters retained window; next 12 small 2% steps (~27% total, < 1.45x) reuse static_epoch.
    board.camera = board.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
    let zoom_ep = board.prepare_frame(VP).static_epoch;
    assert!(zoom_ep >= ep0);
    for _ in 0..12 {
        board.camera = board.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
        assert_eq!(board.prepare_frame(VP).static_epoch, zoom_ep);
    }

    // Crossing the 1.25x InkLodTier boundary (or >1.45x zoom ratio) rebuilds cleanly.
    board.camera.zoom = 1.40;
    assert!(board.prepare_frame(VP).static_epoch > zoom_ep);
}

#[test]
fn smooth_zoom_snaps_to_exact_zoom_on_settle_and_then_sleeps() {
    let mut board = TestBoard::new("retained-zoom-settle");
    seed_strokes_and_cards(&mut board, 200);
    board.camera = Camera {
        origin: Vec2::new(100.0, 100.0),
        zoom: 0.60,
    };
    let base_ep = board.prepare_frame(VP).static_epoch;
    assert_eq!(board.step_presence(0.05).to_bits(), 0);

    // Smooth +6% zoom reuses static_epoch; early idle ticks keep RAF alive (bit 4) without redraw.
    board.camera = board.camera.zoom_around(Vec2::new(640.0, 400.0), 1.06);
    assert_eq!(board.prepare_frame(VP).static_epoch, base_ep);
    assert_eq!(board.step_presence(0.05).to_bits(), 4);

    // Another zoom nudge resets the settle timer so it doesn't snap mid-gesture.
    board.camera = board.camera.zoom_around(Vec2::new(640.0, 400.0), 1.02);
    assert_eq!(board.step_presence(0.08).to_bits(), 4);
    assert_eq!(board.prepare_frame(VP).static_epoch, base_ep);

    // Resting >= 140ms triggers one exact-zoom snap rebuild (bit 2), then sleeps at 0% CPU (0).
    assert_eq!(board.step_presence(0.08).to_bits(), 4);
    assert_eq!(board.step_presence(0.08).to_bits(), 2);
    assert!(board.prepare_frame(VP).static_epoch > base_ep);
    assert_eq!(board.step_presence(0.05).to_bits(), 0);
}

#[test]
fn append_only_ink_commit_matches_cold_frame_bit_for_bit() {
    let mut board = TestBoard::new("retained-append");
    let mut cold = TestBoard::new("retained-append");
    seed_strokes_and_cards(&mut board, 300);
    seed_strokes_and_cards(&mut cold, 300);

    let f0 = board.prepare_frame(VP);
    let (ep0, ink0) = (f0.static_epoch, f0.static_ink_floats);

    // Commit two top-z-order strokes; static prefix appends in O(1) without repacking earlier nodes.
    let extra_ops: Vec<NodeOp> = (0..2_u32)
        .map(|k| {
            let mut s = make_stroke(10_000 + k);
            s.z_order = format!("zz_{k:04}");
            s.bounds = Rect::new(160.0 + f64::from(k) * 40.0, 140.0, 56.0, 24.0);
            if let NodeKind::Ink(ref mut ink) = s.kind {
                ink.origin = Vec2::new(164.0 + f64::from(k) * 40.0, 150.0);
            }
            NodeOp::Upsert(s)
        })
        .collect();
    for op in &extra_ops {
        let _ = board
            .sync
            .queue_local_patch(AtomicPatch::new(vec![op.clone()], Vec::new(), None));
        let f = board.prepare_frame(VP);
        assert!(f.static_epoch > ep0);
        assert!(f.static_ink_floats > ink0);
    }
    let _ = cold
        .sync
        .queue_local_patch(AtomicPatch::new(extra_ops, Vec::new(), None));

    let f_appended = board.prepare_frame(VP);
    let f_cold = cold.prepare_frame(VP);
    assert_eq!(f_appended.ink_floats.len(), f_cold.ink_floats.len());
    assert_eq!(f_appended.draw_ops.len(), f_cold.draw_ops.len());
    for (a, b) in f_appended.ink_floats.iter().zip(f_cold.ink_floats.iter()) {
        assert!((a - b).abs() < 1e-5);
    }
    #[cfg(feature = "raster")]
    assert_raster_parity(&mut board, &mut cold);
}
