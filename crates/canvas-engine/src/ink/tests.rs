use super::smooth::{smooth_committed_deltas, smooth_wet_position};
use super::tessellate::quad_subdiv_steps;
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

#[test]
fn adaptive_wet_smoothing_dampens_slow_staircase_and_tracks_fast_sweeps() {
    let prev = Vec2::new(100.0, 100.0);
    // Slow 1px staircase step at 60Hz (~62 px/s) is strongly smoothed.
    let slow = smooth_wet_position(prev, Vec2::new(101.0, 100.0), 16, 1.0);
    let slow_alpha = slow.x - prev.x;
    // Fast 40px sweep at 60Hz (~2500 px/s) tracks tightly with minimal lag.
    let fast = smooth_wet_position(prev, Vec2::new(140.0, 100.0), 16, 1.0);
    let fast_alpha = (fast.x - prev.x) / 40.0;

    assert!(slow_alpha < 0.5, "slow alpha={slow_alpha}");
    assert!(fast_alpha > 0.72, "fast alpha={fast_alpha}");
    assert!(fast_alpha > slow_alpha + 0.25);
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
fn quad_subdivision_keeps_straight_lines_cheap_and_curves_subpixel_smooth() {
    let straight = quad_subdiv_steps(
        (
            Vec2::new(0.0, 0.0),
            Vec2::new(50.0, 0.0),
            Vec2::new(100.0, 0.0),
        ),
        4.0,
        16,
    );
    assert_eq!(straight, 1);

    // Gentle arc at 100% zoom and 400% zoom subdivides smoothly to bound turning angle & sagitta.
    let arc_1x = quad_subdiv_steps(
        (
            Vec2::new(0.0, 0.0),
            Vec2::new(30.0, 12.0),
            Vec2::new(60.0, 0.0),
        ),
        1.25,
        8,
    );
    let arc_4x = quad_subdiv_steps(
        (
            Vec2::new(0.0, 0.0),
            Vec2::new(30.0, 12.0),
            Vec2::new(60.0, 0.0),
        ),
        6.0,
        16,
    );
    assert!(arc_1x >= 6, "arc_1x={arc_1x}");
    assert!(arc_4x >= 12, "arc_4x={arc_4x}");
}

#[test]
fn wet_to_committed_stroke_reaches_exact_release_and_subdivides_smoothly_across_zooms() {
    let cam = Camera::default();
    let mut wet = begin_wet_stroke(
        NodeId("ink-arc".to_owned()),
        cam,
        sample(0.0, 100.0, 0),
        Oklch::new(0.6, 0.15, 250.0, 1.0),
        6.0,
    );
    // Simulate a coarse 8-sample mouse arc (like the segmented curve screenshot).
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
    let med = tessellate_world_segments(stroke, InkLodTier::Medium);
    let high = tessellate_world_segments(stroke, InkLodTier::High);
    let ultra = tessellate_world_segments(stroke, InkLodTier::Ultra);

    assert!(
        med.len() >= 18,
        "medium arc should be smooth, got {}",
        med.len()
    );
    assert!(high.len() >= med.len());
    assert!(ultra.len() >= high.len());

    // Endpoints stay exact on release.
    let first = ultra.first().expect("first seg");
    let last = ultra.last().expect("last seg");
    assert!((first.x0 - 0.0).abs() < 1e-4 && (first.y0 - 100.0).abs() < 1e-4);
    assert!((last.x1 - 100.0).abs() < 1e-4 && (last.y1 - 0.0).abs() < 1e-4);

    // Every consecutive segment along the Ultra-zoom arc turns by at most ~7 deg (no polygonal facets).
    let max_turn = max_turn_angle_rad(&ultra);
    assert!(
        max_turn < 0.14,
        "expected smooth turning angle < 8 deg at Ultra LOD, got {:.2} deg",
        max_turn.to_degrees()
    );
}

#[test]
fn ultra_lod_tier_activates_for_high_zoom_inspection() {
    assert_eq!(InkLodTier::from_zoom(4.0), InkLodTier::Ultra);
    assert_eq!(InkLodTier::from_zoom(1.5), InkLodTier::High);
    assert_eq!(InkLodTier::from_zoom(1.0), InkLodTier::Medium);
    assert_eq!(InkLodTier::from_zoom(0.3), InkLodTier::Low);
    assert_eq!(InkLodTier::from_zoom(0.1), InkLodTier::Macro);

    let stroke = InkStroke {
        origin: Vec2::new(0.0, 0.0),
        created_at_ms: 0,
        color: Oklch::new(0.6, 0.15, 250.0, 1.0),
        base_width: 6.0,
        points: vec![
            InkPointDelta {
                dx: 0.0,
                dy: 0.0,
                dt_ms: 0,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            },
            InkPointDelta {
                dx: 30.0,
                dy: -20.0,
                dt_ms: 16,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            },
            InkPointDelta {
                dx: 30.0,
                dy: 20.0,
                dt_ms: 16,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            },
        ],
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let ultra = tessellate_world_segments(&stroke, InkLodTier::Ultra);
    assert!(
        ultra.len() >= 10,
        "expected >=10 ultra segs, got {}",
        ultra.len()
    );
}

fn max_turn_angle_rad(segs: &[super::CachedInkSeg]) -> f64 {
    let mut worst = 0.0_f64;
    for win in segs.windows(2) {
        if let [a, b] = *win {
            let v0 = Vec2::new(a.x1 - a.x0, a.y1 - a.y0);
            let v1 = Vec2::new(b.x1 - b.x0, b.y1 - b.y0);
            let l0 = (v0.x * v0.x + v0.y * v0.y).sqrt();
            let l1 = (v1.x * v1.x + v1.y * v1.y).sqrt();
            if l0 > 1e-4 && l1 > 1e-4 {
                let cross = (v0.x * v1.y - v0.y * v1.x).abs();
                let dot = v0.x * v1.x + v0.y * v1.y;
                worst = worst.max(cross.atan2(dot));
            }
        }
    }
    worst
}
