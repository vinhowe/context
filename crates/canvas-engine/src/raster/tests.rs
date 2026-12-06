use super::*;
use crate::CanvasEngine;
use canvas_schema::{BoardId, InputEvent, StylusSample};

#[test]
fn headless_raster_renders_cards_ink_and_slug_glyphs_to_valid_png() {
    let mut eng = CanvasEngine::new(BoardId("b-raster".to_owned()));
    let font_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    if let Ok(bytes) = std::fs::read(&font_path) {
        let _ = eng.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
    }
    let _ = eng.create_card(
        Rect::new(40.0, 40.0, 280.0, 140.0),
        "# Architecture\nRender viewport test",
    );
    eng.set_tool_mode(crate::ToolMode::Ink);
    eng.handle_input(&InputEvent::PointerDown(StylusSample {
        screen: Vec2::new(60.0, 240.0),
        pressure: 0.7,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: 10,
        is_predicted: false,
    }));
    eng.handle_input(&InputEvent::PointerMove(vec![StylusSample {
        screen: Vec2::new(260.0, 290.0),
        pressure: 0.8,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: 20,
        is_predicted: false,
    }]));
    eng.handle_input(&InputEvent::PointerUp(StylusSample {
        screen: Vec2::new(260.0, 290.0),
        pressure: 0.8,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: 30,
        is_predicted: false,
    }));

    let vp = Vec2::new(400.0, 360.0);
    eng.camera = compute_fit_camera(eng.doc(), vp);
    let cam = eng.camera;
    let frame = eng.prepare_frame(vp);
    let png = render_frame_to_png(
        &frame,
        cam,
        RenderOptions {
            width: 400,
            height: 360,
            is_dark: false,
            show_grid: true,
        },
    );
    assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
    assert_eq!(&png[12..16], b"IHDR");
    assert_eq!(
        u32::from_be_bytes([png[16], png[17], png[18], png[19]]),
        400
    );
    assert_eq!(
        u32::from_be_bytes([png[20], png[21], png[22], png[23]]),
        360
    );
    assert!(
        png.len() > 512 && png.len() < 120_000,
        "png len={}",
        png.len()
    );
}

#[test]
fn translucent_c1_bezier_join_has_zero_overlap_and_zero_crack() {
    // Two C1-continuous quadratic Beziers meeting at knot (50, 40) with shared tangent (10, -6).
    let start_pt = (20.0_f32, 52.0_f32);
    let ctrl0 = (40.0_f32, 46.0_f32);
    let knot = (50.0_f32, 40.0_f32);
    let ctrl1 = (60.0_f32, 34.0_f32);
    let end_pt = (80.0_f32, 48.0_f32);
    let radius = 6.0_f32;
    let alpha = 0.45_f32;

    let make_seg = |p0: (f32, f32), ctrl: (f32, f32), p1: (f32, f32), r0: f32, r1: f32| {
        [
            p0.0,
            p0.1,
            p1.0,
            p1.1,
            1.0,
            1.0,
            1.0,
            alpha,
            r0,
            r1,
            ctrl.0 - (p0.0 + p1.0) * 0.5,
            ctrl.1 - (p0.1 + p1.1) * 0.5,
        ]
    };

    let mut buf = CanvasBuf::new(100, 80, 1.0, [0.0, 0.0], true);
    let bg = buf.rgba[0];
    draw_one_ink_seg(
        &mut buf,
        make_seg(start_pt, ctrl0, knot, radius, -radius),
        1.0,
    );
    draw_one_ink_seg(
        &mut buf,
        make_seg(knot, ctrl1, end_pt, -radius, radius),
        1.0,
    );

    // Expected single-layer blended channel for pure white at alpha = 0.45 over dark bg.
    let single_blend = clamped_u8(255.0 * alpha + f32::from(bg) * (1.0 - alpha) + 0.5);
    let mut max_near_join = 0_u8;
    for py in 30..50_usize {
        for px in 40..60_usize {
            let luma = buf.rgba[(py * 100 + px) * 4];
            max_near_join = max_near_join.max(luma);
        }
    }
    assert!(
        max_near_join <= single_blend + 1,
        "knot overlap detected: max={max_near_join} > single_blend={single_blend}"
    );
    // Centerline right through the knot must be fully covered (no pinhole crack on normal plane).
    let at_knot = buf.rgba[(40 * 100 + 50) * 4];
    assert!(
        at_knot >= single_blend.saturating_sub(1),
        "knot pinhole crack detected: at_knot={at_knot} < single_blend={single_blend}"
    );
}
