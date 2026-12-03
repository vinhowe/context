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
