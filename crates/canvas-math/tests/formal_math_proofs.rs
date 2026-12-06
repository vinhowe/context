//! Always-on bounded exhaustive & adversarial IEEE-754 formal proofs for `canvas-math`
//! (paired with `#[cfg(kani)]` symbolic CBMC harnesses in `crates/canvas-math/src/`).

use canvas_math::{Camera, Oklch, Rect, Vec2};

const ADVERSARIAL_F64: [f64; 15] = [
    0.0,
    -0.0,
    f64::from_bits(1),
    -f64::from_bits(1),
    f64::MIN_POSITIVE,
    -f64::MIN_POSITIVE,
    1e-6,
    1.0,
    -1.0,
    1e9,
    -1e9,
    f64::MAX,
    f64::MIN,
    f64::INFINITY,
    f64::NEG_INFINITY,
];

const ADVERSARIAL_F32: [f32; 14] = [
    0.0,
    -0.0,
    f32::from_bits(1),
    -f32::from_bits(1),
    f32::MIN_POSITIVE,
    0.5,
    1.0,
    1.25,
    1e10,
    1e20,
    f32::MAX,
    f32::MIN,
    f32::INFINITY,
    f32::NEG_INFINITY,
];

fn rotate_around(pt: Vec2, center: Vec2, rad: f64) -> Vec2 {
    let rel = pt - center;
    let (sin, cos) = rad.sin_cos();
    Vec2::new(
        center.x + rel.x * cos - rel.y * sin,
        center.y + rel.x * sin + rel.y * cos,
    )
}

fn assert_camera_roundtrip(cam: Camera, screen: Vec2) {
    let world = cam.screen_to_world(screen);
    assert!(world.is_finite());
    let back_screen = cam.world_to_screen(world);
    assert!(back_screen.is_finite());
    let scale = cam.origin.x.abs().max(cam.origin.y.abs()).max(1.0);
    let screen_tol = 1e-10 * scale * cam.zoom + 1e-9;
    assert!(
        (back_screen.x - screen.x).abs() <= screen_tol
            && (back_screen.y - screen.y).abs() <= screen_tol,
        "screen->world->screen drift: {back_screen:?} vs {screen:?} at {cam:?}"
    );
    let back_world = cam.screen_to_world(back_screen);
    assert!(back_world.is_finite());
    let world_tol = screen_tol / cam.zoom + 1e-9;
    assert!(
        (back_world.x - world.x).abs() <= world_tol && (back_world.y - world.y).abs() <= world_tol
    );
}

fn assert_zoom_anchor(cam: Camera, anchor: Vec2, factor: f64) {
    let before = cam.screen_to_world(anchor);
    let next = cam.zoom_around(anchor, factor);
    assert!(next.origin.is_finite());
    assert!(next.zoom.is_finite() && (Camera::MIN_ZOOM..=Camera::MAX_ZOOM).contains(&next.zoom));
    if factor > 1.0 {
        assert!(
            next.zoom >= cam.zoom,
            "zoom regressed from {} to {} on factor {factor}",
            cam.zoom,
            next.zoom
        );
    }
    let after = next.screen_to_world(anchor);
    assert!((after.x - before.x).abs() <= 1e-7 && (after.y - before.y).abs() <= 1e-7);
}

fn assert_oklch_finite(color: Oklch) {
    let ext = color.to_extended_linear_srgb();
    assert!(ext.r.is_finite() && ext.g.is_finite() && ext.b.is_finite());
    assert!(ext.a.is_finite() && (0.0..=1.0).contains(&ext.a));
    let sdr = color.to_linear_srgb();
    assert!(sdr.r.is_finite() && (0.0..=1.0).contains(&sdr.r));
    assert!(sdr.g.is_finite() && (0.0..=1.0).contains(&sdr.g));
    assert!(sdr.b.is_finite() && (0.0..=1.0).contains(&sdr.b));
    assert!(sdr.a.is_finite() && (0.0..=1.0).contains(&sdr.a));
}

#[test]
fn exhaustive_camera_screen_world_roundtrip_and_floating_origin_bounds() {
    let origins = [-1e9, -1234.5, 0.0, 42.25, 1e9];
    let zooms = [
        Camera::MIN_ZOOM,
        0.05,
        0.37,
        1.0,
        2.75,
        16.0,
        Camera::MAX_ZOOM,
    ];
    let coords = [-4096.0, -320.5, -1.0, 0.0, 0.25, 512.75, 4096.0];

    for &ox in &origins {
        for &oy in &origins {
            for &zoom in &zooms {
                let cam = Camera {
                    origin: Vec2::new(ox, oy),
                    zoom,
                };
                for &sx in &coords {
                    for &sy in &coords {
                        assert_camera_roundtrip(cam, Vec2::new(sx, sy));
                    }
                }
            }
        }
    }
}

#[test]
fn exhaustive_zoom_around_anchor_invariance_and_kani_counterexample_regressions() {
    let zooms = [Camera::MIN_ZOOM, 0.25, 1.0, 2.5, 16.0, Camera::MAX_ZOOM];
    let factors = [0.1, 0.5, 1.0, 1.5, 4.0, 1e10, f64::MAX];
    let anchors = [
        Vec2::ZERO,
        Vec2::new(320.0, 240.0),
        Vec2::new(-512.5, 768.25),
    ];

    for &zoom in &zooms {
        let cam = Camera {
            origin: Vec2::new(1000.0, -500.0),
            zoom,
        };
        for &anchor in &anchors {
            for &factor in &factors {
                assert_zoom_anchor(cam, anchor, factor);
            }
        }
    }

    // Regression for Kani counterexamples: NaN/Inf/overflowing anchors must never corrupt a finite camera.
    let valid = Camera {
        origin: Vec2::new(10.0, 20.0),
        zoom: 0.5,
    };
    for bad_anchor in [
        Vec2::new(f64::NAN, 0.0),
        Vec2::new(0.0, f64::INFINITY),
        Vec2::new(f64::NEG_INFINITY, 1.0),
        Vec2::new(f64::MAX, 0.0),
    ] {
        let kept = valid.zoom_around(bad_anchor, 2.0);
        assert!(kept.origin.is_finite());
        assert_eq!(kept, valid);
    }
}

#[test]
fn exhaustive_camera_and_rect_panic_free_on_adversarial_ieee754() {
    let mut vals = ADVERSARIAL_F64.to_vec();
    vals.push(f64::NAN);

    for &z in &vals {
        let cz = Camera::clamped_zoom(z);
        assert!(cz.is_finite() && (Camera::MIN_ZOOM..=Camera::MAX_ZOOM).contains(&cz));
    }

    for &ox in &vals {
        for &z in &vals {
            let cam = Camera {
                origin: Vec2::new(ox, -ox),
                zoom: z,
            };
            for &sx in &vals {
                let pt = Vec2::new(sx, sx);
                let _ = cam.screen_to_world(pt);
                let _ = cam.world_to_screen(pt);
                let _ = cam.world_to_camera_f32(pt);
                let _ = cam.zoom_around(pt, z);
            }
        }
    }

    for &x in &vals {
        for &w in &vals {
            let r = Rect::new(x, -x, w, w);
            let _ = r.is_valid();
            let _ = r.contains_point(Vec2::new(x, w));
            let _ = r.intersects(r);
        }
    }
}

#[test]
fn exhaustive_rect_symmetry_reflexivity_and_containment() {
    let mut rects = Vec::new();
    for &x in &[-100.0, -10.0, 0.0, 10.0, 50.0] {
        for &y in &[-50.0, 0.0, 25.0] {
            for &w in &[0.0, 10.0, 40.0, 120.0] {
                for &h in &[0.0, 20.0, 80.0] {
                    rects.push(Rect::new(x, y, w, h));
                }
            }
        }
    }

    for &a in &rects {
        assert!(a.is_valid() && a.intersects(a));
        let center = Vec2::new(a.x + a.width * 0.5, a.y + a.height * 0.5);
        assert!(a.contains_point(center));
        for &b in &rects {
            assert_eq!(a.intersects(b), b.intersects(a));
            if b.contains_point(center) {
                assert!(a.intersects(b));
            }
        }
    }
}

#[test]
fn exhaustive_obb_rotation_and_point_containment_symmetry() {
    let box_rect = Rect::new(100.0, -40.0, 160.0, 90.0);
    let center = Vec2::new(
        box_rect.x + box_rect.width * 0.5,
        box_rect.y + box_rect.height * 0.5,
    );
    let angles = [
        -std::f64::consts::PI,
        -std::f64::consts::FRAC_PI_2,
        -0.73,
        0.0,
        0.42,
        std::f64::consts::FRAC_PI_2,
        std::f64::consts::PI,
        std::f64::consts::TAU,
    ];
    let probes = [
        Vec2::new(180.0, 5.0),
        Vec2::new(105.0, -35.0),
        Vec2::new(255.0, 45.0),
        Vec2::new(95.0, 5.0),
        Vec2::new(180.0, 55.0),
        Vec2::new(300.0, -100.0),
    ];

    for &theta in &angles {
        for &local_pt in &probes {
            let expected = box_rect.contains_point(local_pt);
            let world_pt = rotate_around(local_pt, center, theta);
            let unrotated = rotate_around(world_pt, center, -theta);
            assert!(
                (unrotated.x - local_pt.x).abs() <= 1e-11
                    && (unrotated.y - local_pt.y).abs() <= 1e-11
            );
            assert_eq!(box_rect.contains_point(unrotated), expected);
            let world_2pi = rotate_around(local_pt, center, theta + std::f64::consts::TAU);
            let back_2pi = rotate_around(world_2pi, center, -theta);
            assert_eq!(box_rect.contains_point(back_2pi), expected);
        }
    }
}

#[test]
fn exhaustive_oklch_color_conversion_finite_on_all_adversarial_ieee754_inputs() {
    let mut vals = ADVERSARIAL_F32.to_vec();
    vals.push(f32::NAN);

    // Explicit regression for Kani counterexamples: huge finite L/C overflowed LMS^3 to Inf -> NaN.
    for extreme in [
        Oklch::new(0.5, 1e20, 0.0, 1.0),
        Oklch::new(1e20, 0.0, 0.0, 1.0),
        Oklch::new(f32::MAX, f32::MAX, f32::MAX, f32::NAN),
    ] {
        assert_oklch_finite(extreme);
    }

    for &l in &vals {
        for &c in &vals {
            for &h in &[0.0_f32, 90.0, 145.0, -720.0, 1e20, f32::INFINITY, f32::NAN] {
                for &a in &[0.0_f32, 0.5, 1.0, -1.0, 2.0, f32::NAN, f32::INFINITY] {
                    assert_oklch_finite(Oklch::new(l, c, h, a));
                }
            }
        }
    }
}
