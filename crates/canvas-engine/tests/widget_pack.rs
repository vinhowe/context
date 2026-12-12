//! Integration tests for widget HTML-in-Canvas packing and foreground overlay Z-split boundaries.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{CanvasEngine, ImageAssetKind, WidgetCreateSpec};
use canvas_math::{Rect, Vec2};
use common::{TestBoard, VP};

#[test]
fn widget_html_in_canvas_emits_z_ordered_quad_when_enabled() {
    let mut board = TestBoard::with_fonts("m4b-widget-html");
    let wid = board
        .create_widget(
            Rect::new(80.0, 80.0, 300.0, 200.0),
            WidgetCreateSpec {
                bundle_id: "live.demo".to_owned(),
                title: Some("Live HTML".to_owned()),
                html: Some("<div>Hello HTML-in-Canvas</div>".to_owned()),
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .unwrap();

    // Disabled by default: no image quad without a raster snapshot.
    assert!(!board.html_in_canvas_enabled());
    assert_eq!(board.prepare_frame(VP).image_quad_count(), 0);

    // Enabled: emits ImageAssetKind::WidgetHtml keyed by node_id even before any interaction,
    // and emits an overlay Z-split boundary while readable so higher-z ink stays on top of live LRU widgets.
    board.set_html_in_canvas_enabled(true);
    let frame = board.prepare_frame(VP);
    assert_eq!(frame.image_quad_count(), 1);
    assert!(frame.overlay_draw_op_start > 0);
    assert!(frame.overlay_draw_op_start <= frame.draw_ops.len());
    assert_eq!(frame.image_assets.len(), 1);
    assert_eq!(frame.image_assets[0].kind, ImageAssetKind::WidgetHtml);
    assert_eq!(
        frame.image_assets[0].node_id.as_deref(),
        Some(wid.0.as_str())
    );

    // Activating interaction keeps the resting GPU quad beneath the live iframe for zero-flash
    // fade-in and splits draw_ops so higher-z ink/cards land in the foreground overlay slice.
    assert!(board.begin_widget_interaction(&wid).is_some());
    let active_frame = board.prepare_frame(VP);
    assert_eq!(active_frame.image_quad_count(), 1);
    assert!(active_frame.overlay_draw_op_start > 0);
    assert!(active_frame.overlay_draw_op_start <= active_frame.draw_ops.len());
}

fn assert_zoom_epoch_stability(engine: &mut CanvasEngine, vp: Vec2, html_enabled: bool) {
    engine.set_html_in_canvas_enabled(html_enabled);
    engine.camera.origin = Vec2::new(-40.0, -40.0);
    engine.camera.zoom = 1.0;
    let baseline_epoch = engine.prepare_frame(vp).image_assets_epoch;
    assert!(baseline_epoch >= 1);

    for &z in &[0.6, 0.8, 1.0, 1.1] {
        engine.camera.zoom = z;
        let frame = engine.prepare_frame(vp);
        assert_eq!(frame.image_quad_count(), 6);
        assert_eq!(frame.image_assets_epoch, baseline_epoch);
    }

    engine.camera.origin = Vec2::new(40.0, 40.0);
    engine.camera.zoom = 4.0;
    let deep_epoch = engine.prepare_frame(vp).image_assets_epoch;
    for &z in &[4.5, 5.0, 6.0] {
        engine.camera.zoom = z;
        let frame = engine.prepare_frame(vp);
        assert_eq!(frame.image_quad_count(), 1);
        assert_eq!(frame.image_assets_epoch, deep_epoch);
    }
}

#[test]
fn large_widget_snapshots_stay_epoch_stable_across_zoom_and_invalidate_on_update() {
    let mut board = TestBoard::with_fonts("widget-snapshot-zoom-cache");
    let vp = Vec2::new(1366.0, 1024.0);
    let large_png = format!("data:image/png;base64,{}", "A".repeat(300_000));
    let widget_ids: Vec<_> = (0..6_u32)
        .map(|idx| {
            let (col, row) = (f64::from(idx % 3), f64::from(idx / 3));
            let wid = board
                .create_widget(
                    Rect::new(40.0 + col * 380.0, 40.0 + row * 280.0, 340.0, 240.0),
                    WidgetCreateSpec {
                        bundle_id: format!("live.demo.{idx}"),
                        title: Some(format!("Demo {idx}")),
                        html: Some("<div>3D demo</div>".to_owned()),
                        state_json: "{}".to_owned(),
                        summary: None,
                    },
                )
                .unwrap();
            assert!(board.update_widget_runtime(&wid, Some(large_png.clone()), None));
            wid
        })
        .collect();

    assert_zoom_epoch_stability(&mut board, vp, true);
    assert_zoom_epoch_stability(&mut board, vp, false);

    // Mutating a widget snapshot bumps doc.revision -> cache invalidates -> epoch bumps.
    board.set_html_in_canvas_enabled(true);
    board.camera.origin = Vec2::new(-40.0, -40.0);
    board.camera.zoom = 1.0;
    let before_update = board.prepare_frame(vp).image_assets_epoch;
    let updated_png = format!("data:image/png;base64,{}", "B".repeat(300_000));
    assert!(board.update_widget_runtime(&widget_ids[0], Some(updated_png), None));
    let after_update = board.prepare_frame(vp).image_assets_epoch;
    assert_ne!(after_update, before_update);

    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = std::time::Instant::now();
    for step in 0..40_u32 {
        board.camera.zoom = 0.70 + f64::from(step) * 0.01;
        let frame = board.prepare_frame(vp);
        assert_eq!(frame.image_assets_epoch, after_update);
        assert_eq!(frame.image_quad_count(), 6);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 40.0;
    assert!(
        avg_ms < 2.0,
        "cached 6x300KB widget snapshot prepare_frame averaged {avg_ms:.2}ms (expected < 2.0ms)"
    );
}
