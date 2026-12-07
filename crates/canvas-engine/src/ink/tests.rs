use super::smooth::{WetMotion, smooth_committed_deltas, smooth_wet_position};
use super::{
    InkLodTier, begin_wet_stroke, finalize_wet_stroke, finish_wet_sample, push_wet_sample,
    tessellate_world_segments,
};
use canvas_math::{Camera, Oklch, Vec2};
use canvas_schema::{InkPointDelta, InkStroke, NodeId, NodeKind, StylusSample};

fn sample(x: f64, y: f64, ts_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: ts_ms,
        is_predicted: false,
    }
}

fn delta_pt(dx: f32, dy: f32) -> InkPointDelta {
    InkPointDelta {
        dx,
        dy,
        dt_ms: 8,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
    }
}

#[test]
fn adaptive_wet_smoothing_dampens_slow_staircase_tracks_fast_and_snaps_sharp_turns() {
    let prev = Vec2::new(100.0, 100.0);
    // Slow 1px straight step at 60Hz (~62 px/s) is noticeably smoothed.
    let slow = smooth_wet_position(
        WetMotion {
            prev_raw: Vec2::new(99.0, 100.0),
            last_raw: prev,
            last_smooth: prev,
            raw: Vec2::new(101.0, 100.0),
        },
        16,
        1.0,
    );
    let slow_alpha = slow.x - prev.x;
    // Fast 40px sweep at 60Hz (~2500 px/s) tracks tightly with minimal lag.
    let fast = smooth_wet_position(
        WetMotion {
            prev_raw: Vec2::new(60.0, 100.0),
            last_raw: prev,
            last_smooth: prev,
            raw: Vec2::new(140.0, 100.0),
        },
        16,
        1.0,
    );
    let fast_alpha = (fast.x - prev.x) / 40.0;
    // Sharp 150-degree V-reversal boosts alpha toward 1.0 even at low speed.
    let reversal = smooth_wet_position(
        WetMotion {
            prev_raw: Vec2::new(96.0, 90.0),
            last_raw: prev,
            last_smooth: prev,
            raw: Vec2::new(101.0, 96.0),
        },
        16,
        1.0,
    );
    let rev_alpha = (reversal.x - prev.x) / 1.0;

    assert!(slow_alpha < 0.62, "slow alpha={slow_alpha}");
    assert!(fast_alpha > 0.85, "fast alpha={fast_alpha}");
    assert!(
        rev_alpha > 0.85,
        "sharp reversal must snap cleanly without EMA lag: rev_alpha={rev_alpha}"
    );
}

#[test]
fn stylus_strokes_bypass_mouse_ema_and_commit_mutation() {
    let cam = Camera::default();
    let mut wet = begin_wet_stroke(
        NodeId("ink-stylus".to_owned()),
        cam,
        sample(10.0, 20.0, 0),
        Oklch::new(0.6, 0.15, 250.0, 1.0),
        5.0,
    );
    wet.is_stylus = true;
    let raw_pts = [
        (12.0, 20.0, 4),
        (15.0, 23.0, 8),
        (18.0, 21.0, 12),
        (22.0, 25.0, 16),
    ];
    for (x, y, ts) in raw_pts {
        push_wet_sample(&mut wet, cam, sample(x, y, ts));
    }
    let node = finalize_wet_stroke(wet, "a0".to_owned());
    let NodeKind::Ink(stroke) = &node.kind else {
        panic!("expected ink node");
    };
    let mut cur = stroke.origin;
    let mut abs = Vec::new();
    for pt in &stroke.points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        abs.push(cur);
    }
    assert_eq!(abs.len(), 5);
    for (idx, (ex, ey, _)) in raw_pts.iter().enumerate() {
        let p = abs[idx + 1];
        assert!(
            (p.x - ex).abs() < 1e-4 && (p.y - ey).abs() < 1e-4,
            "stylus sample {idx} shifted: got {p:?}, expected ({ex}, {ey})"
        );
    }
}

#[test]
fn commit_smoothing_preserves_endpoints_and_sharp_corners_while_softening_jitter() {
    let origin = Vec2::new(0.0, 0.0);
    // Sharp 90-degree corner at (50, 0) -> (50, 50) must stay crisp.
    let mut corner = vec![
        delta_pt(0.0, 0.0),
        delta_pt(25.0, 0.0),
        delta_pt(25.0, 0.0),
        delta_pt(0.0, 25.0),
        delta_pt(0.0, 25.0),
    ];
    smooth_committed_deltas(origin, &mut corner);
    let mut cur = origin;
    let mut abs = Vec::new();
    for pt in &corner {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        abs.push(cur);
    }
    assert!((abs[0].x - 0.0).abs() < 1e-5 && (abs[0].y - 0.0).abs() < 1e-5);
    assert!((abs[2].x - 50.0).abs() < 1e-4 && (abs[2].y - 0.0).abs() < 1e-4);
    assert!((abs[4].x - 50.0).abs() < 1e-4 && (abs[4].y - 50.0).abs() < 1e-4);

    // Gentle noisy wave should have strictly lower interior jitter while pinning endpoints.
    let mut noisy = vec![
        delta_pt(0.0, 0.0),
        delta_pt(10.0, 2.0),
        delta_pt(10.0, -4.0),
        delta_pt(10.0, 4.0),
        delta_pt(10.0, -2.0),
    ];
    smooth_committed_deltas(origin, &mut noisy);
    let mut cur2 = origin;
    let mut ys = Vec::new();
    for pt in &noisy {
        cur2 = Vec2::new(cur2.x + f64::from(pt.dx), cur2.y + f64::from(pt.dy));
        ys.push(cur2.y);
    }
    assert!(ys[0].abs() < 1e-5);
    assert!(ys[4].abs() < 1e-4);
    assert!(ys[1].abs() < 1.8, "interior jitter should dampen: {ys:?}");
    assert!(ys[2].abs() < 1.8, "interior jitter should dampen: {ys:?}");
}

#[test]
fn quadratic_beziers_are_c1_continuous_and_mark_interior_joins_via_radius_signs() {
    let cam = Camera::default();
    let mut wet = begin_wet_stroke(
        NodeId("ink-arc".to_owned()),
        cam,
        sample(0.0, 100.0, 0),
        Oklch::new(0.6, 0.15, 250.0, 1.0),
        6.0,
    );
    for i in 1..=7 {
        let angle = core::f64::consts::FRAC_PI_2 * (f64::from(i) / 8.0);
        let x = 100.0 * (1.0 - angle.cos());
        let y = 100.0 * (1.0 - angle.sin());
        push_wet_sample(&mut wet, cam, sample(x, y, i64::from(i) * 16));
    }
    finish_wet_sample(&mut wet, cam, sample(100.0, 0.0, 128));
    let node = finalize_wet_stroke(wet, "a0".to_owned());
    let NodeKind::Ink(stroke) = &node.kind else {
        panic!("expected ink node");
    };
    let segs = tessellate_world_segments(stroke, InkLodTier::High);
    assert_eq!(segs.len(), stroke.points.len().saturating_sub(2));

    // Outer caps stay positive (round), interior joins carry negative radii for zero-overlap clipping.
    assert_interior_join_signs(&segs);
    let first = segs.first().expect("first seg");
    let last = segs.last().expect("last seg");
    assert!((first.x0 - 0.0).abs() < 1e-4 && (first.y0 - 100.0).abs() < 1e-4);
    assert!((last.x1 - 100.0).abs() < 1e-4 && (last.y1 - 0.0).abs() < 1e-4);
    assert!(
        last.cx.hypot(last.cy) > 0.05,
        "final span must curve smoothly rather than ending in a straight chord"
    );

    // Every interior join between consecutive quadratic Beziers has exact C1 tangent continuity.
    for win in segs.windows(2) {
        if let [a, b] = *win {
            assert!((a.x1 - b.x0).abs() < 1e-9 && (a.y1 - b.y0).abs() < 1e-9);
            let a_ctrl = Vec2::new((a.x0 + a.x1) * 0.5 + a.cx, (a.y0 + a.y1) * 0.5 + a.cy);
            let b_ctrl = Vec2::new((b.x0 + b.x1) * 0.5 + b.cx, (b.y0 + b.y1) * 0.5 + b.cy);
            let t_out = Vec2::new(a.x1 - a_ctrl.x, a.y1 - a_ctrl.y);
            let t_in = Vec2::new(b_ctrl.x - b.x0, b_ctrl.y - b.y0);
            let cross = (t_out.x * t_in.y - t_out.y * t_in.x).abs();
            let dot = t_out.x * t_in.x + t_out.y * t_in.y;
            let angle = cross.atan2(dot);
            assert!(
                angle < 1e-6,
                "expected exact C1 tangent match at midpoint knot, got {angle} rad"
            );
        }
    }
}

fn assert_interior_join_signs(segs: &[super::CachedInkSeg]) {
    let first = segs.first().expect("first seg");
    let last = segs.last().expect("last seg");
    assert!(first.r0 > 0.0 && first.r1 < 0.0);
    assert!(last.r0 < 0.0 && last.r1 > 0.0);
    for mid in &segs[1..segs.len().saturating_sub(1)] {
        assert!(mid.r0 < 0.0 && mid.r1 < 0.0);
    }
}

#[test]
fn three_point_stroke_emits_single_exact_quadratic_bezier_with_round_caps() {
    let stroke = InkStroke {
        origin: Vec2::new(0.0, 0.0),
        created_at_ms: 0,
        color: Oklch::new(0.6, 0.15, 250.0, 1.0),
        base_width: 6.0,
        points: vec![
            delta_pt(0.0, 0.0),
            delta_pt(30.0, -20.0),
            delta_pt(30.0, 20.0),
        ],
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let segs = tessellate_world_segments(&stroke, InkLodTier::High);
    assert_eq!(segs.len(), 1);
    assert!(segs[0].r0 > 0.0 && segs[0].r1 > 0.0);
    assert!((segs[0].x0 - 0.0).abs() < 1e-6 && (segs[0].y0 - 0.0).abs() < 1e-6);
    assert!((segs[0].x1 - 60.0).abs() < 1e-6 && (segs[0].y1 - 0.0).abs() < 1e-6);
    assert!((segs[0].cx - 0.0).abs() < 1e-6 && (segs[0].cy - (-20.0)).abs() < 1e-6);
}

#[test]
fn sharp_corners_split_spline_at_exact_vertices_while_gentle_curves_stay_c1() {
    // 90-degree right angle (T / L corner) splits cleanly at (20, 0) with zero inward drift.
    let corner_stroke = InkStroke {
        origin: Vec2::new(0.0, 0.0),
        created_at_ms: 0,
        color: Oklch::new(0.6, 0.15, 250.0, 1.0),
        base_width: 4.0,
        points: vec![delta_pt(0.0, 0.0), delta_pt(20.0, 0.0), delta_pt(0.0, 30.0)],
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let corner_segs = tessellate_world_segments(&corner_stroke, InkLodTier::High);
    assert_eq!(corner_segs.len(), 2);
    assert!((corner_segs[0].x1 - 20.0).abs() < 1e-6 && (corner_segs[0].y1 - 0.0).abs() < 1e-6);
    assert!((corner_segs[1].x0 - 20.0).abs() < 1e-6 && (corner_segs[1].y0 - 0.0).abs() < 1e-6);
    assert!((corner_segs[1].x1 - 20.0).abs() < 1e-6 && (corner_segs[1].y1 - 30.0).abs() < 1e-6);

    // Sharp 5-point W hits every peak/valley exactly.
    let w_stroke = InkStroke {
        origin: Vec2::new(0.0, 0.0),
        created_at_ms: 0,
        color: Oklch::new(0.6, 0.15, 250.0, 1.0),
        base_width: 3.0,
        points: vec![
            delta_pt(0.0, 0.0),
            delta_pt(10.0, 35.0),
            delta_pt(10.0, -30.0),
            delta_pt(10.0, 30.0),
            delta_pt(10.0, -35.0),
        ],
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let w_segs = tessellate_world_segments(&w_stroke, InkLodTier::High);
    assert_eq!(w_segs.len(), 4);
    assert!((w_segs[0].x1 - 10.0).abs() < 1e-6 && (w_segs[0].y1 - 35.0).abs() < 1e-6);
    assert!((w_segs[1].x1 - 20.0).abs() < 1e-6 && (w_segs[1].y1 - 5.0).abs() < 1e-6);
    assert!((w_segs[2].x1 - 30.0).abs() < 1e-6 && (w_segs[2].y1 - 35.0).abs() < 1e-6);
}

fn make_cached_ink_node(id: &str, x: f64, hue: f32, alpha: f32) -> canvas_schema::Node {
    canvas_schema::Node {
        id: canvas_schema::NodeId(id.to_owned()),
        parent: None,
        bounds: canvas_math::Rect::new(x - 4.0, -10.0, 48.0, 24.0),
        rotation_rad: 0.0,
        z_order: format!("z_{id}"),
        kind: canvas_schema::NodeKind::Ink(InkStroke {
            origin: Vec2::new(x, 0.0),
            created_at_ms: 0,
            color: Oklch::new(0.55, 0.14, hue, alpha),
            base_width: 3.5,
            points: vec![
                delta_pt(0.0, 0.0),
                delta_pt(18.0, 6.0),
                delta_pt(18.0, -4.0),
            ],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: std::collections::BTreeMap::new(),
    }
}

fn ink_stroke_ref<'a>(doc: &'a canvas_sync::BoardDoc, id: &str) -> Option<&'a InkStroke> {
    let key = canvas_schema::NodeId(id.to_owned());
    match doc.nodes.get(&key) {
        Some(canvas_schema::Node {
            kind: canvas_schema::NodeKind::Ink(s),
            ..
        }) => Some(s),
        _ => None,
    }
}

#[test]
fn dense_ink_cache_anchor_shift_matches_cold_packing() -> Result<(), String> {
    use crate::spatial::SpatialIndex;
    use canvas_schema::{AtomicPatch, BoardId, NodeId, NodeOp};
    use canvas_sync::BoardDoc;

    let mut doc = BoardDoc::new(BoardId("dense-shift".to_owned()));
    doc.apply_patch(&AtomicPatch {
        ops: vec![NodeOp::Upsert(make_cached_ink_node("a", 100.0, 30.0, 1.0))],
        inverse: Vec::new(),
        agent_turn: None,
    });
    let mut spatial = SpatialIndex::default();
    spatial.sync(&doc);
    let mut cache = super::InkTessCache::default();
    cache.sync_doc(&doc, &spatial);

    let rank_a = spatial.rank_of(&NodeId("a".to_owned())).unwrap_or(u32::MAX);
    let stroke_a = ink_stroke_ref(&doc, "a").ok_or("missing stroke a")?;
    let cam0 = Camera {
        origin: Vec2::new(50.0, -20.0),
        zoom: 1.0,
    };
    let mut out0 = Vec::new();
    let op = cache.populate_and_emit(
        rank_a,
        stroke_a,
        (InkLodTier::Medium, cam0, false),
        &mut out0,
    );
    assert!((op - 1.0).abs() < 1e-6);

    let cam_shifted = Camera {
        origin: Vec2::new(1_250.0, 880.0),
        zoom: 1.0,
    };
    let mut shifted_out = Vec::new();
    assert!(
        cache
            .emit_cached_hit(rank_a, InkLodTier::Medium, cam_shifted, &mut shifted_out)
            .is_some()
    );
    let mut cold_out = Vec::new();
    let mut cold_cache = super::InkTessCache::default();
    let _ = cold_cache.populate_and_emit(
        rank_a,
        stroke_a,
        (InkLodTier::Medium, cam_shifted, false),
        &mut cold_out,
    );
    assert_eq!(shifted_out.len(), cold_out.len());
    for (a, b) in shifted_out.iter().zip(cold_out.iter()) {
        assert!((a - b).abs() < 1e-4, "mismatch {a} vs {b}");
    }
    Ok(())
}

#[test]
fn dense_ink_cache_delta_invalidation_and_teleport_rebase() -> Result<(), String> {
    use crate::spatial::SpatialIndex;
    use canvas_schema::{AtomicPatch, BoardId, NodeId, NodeOp};
    use canvas_sync::BoardDoc;

    let mut doc = BoardDoc::new(BoardId("dense-delta".to_owned()));
    doc.apply_patch(&AtomicPatch {
        ops: vec![
            NodeOp::Upsert(make_cached_ink_node("a", 100.0, 30.0, 1.0)),
            NodeOp::Upsert(make_cached_ink_node("b", 400.0, 220.0, 0.45)),
        ],
        inverse: Vec::new(),
        agent_turn: None,
    });
    let mut spatial = SpatialIndex::default();
    spatial.sync(&doc);
    let mut cache = super::InkTessCache::default();
    cache.sync_doc(&doc, &spatial);

    let rank_a = spatial.rank_of(&NodeId("a".to_owned())).unwrap_or(u32::MAX);
    let rank_b = spatial.rank_of(&NodeId("b".to_owned())).unwrap_or(u32::MAX);
    let cam0 = Camera {
        origin: Vec2::new(50.0, -20.0),
        zoom: 1.0,
    };
    let mut out = Vec::new();
    let stroke_a = ink_stroke_ref(&doc, "a").ok_or("missing stroke a")?;
    let stroke_b = ink_stroke_ref(&doc, "b").ok_or("missing stroke b")?;
    let _ = cache.populate_and_emit(
        rank_a,
        stroke_a,
        (InkLodTier::Medium, cam0, false),
        &mut out,
    );
    let op_b = cache.populate_and_emit(
        rank_b,
        stroke_b,
        (InkLodTier::Medium, cam0, false),
        &mut out,
    );
    assert!((op_b - 0.45).abs() < 1e-4);

    doc.apply_patch(&AtomicPatch {
        ops: vec![NodeOp::Upsert(make_cached_ink_node("a", 120.0, 140.0, 1.0))],
        inverse: Vec::new(),
        agent_turn: None,
    });
    spatial.sync(&doc);
    cache.sync_doc(&doc, &spatial);
    assert!(!cache.has_cached(rank_a, InkLodTier::Medium));
    assert!(cache.has_cached(rank_b, InkLodTier::Medium));

    cache.ensure_anchor(Camera {
        origin: Vec2::new(500_000.0, -400_000.0),
        zoom: 1.0,
    });
    assert!(!cache.has_cached(rank_b, InkLodTier::Medium));
    Ok(())
}
