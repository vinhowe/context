//! Integration tests for widget HTML-in-Canvas packing and foreground overlay Z-split boundaries.

use canvas_engine::{CanvasEngine, ImageAssetKind, WidgetCreateSpec};
use canvas_math::{Rect, Vec2};
use canvas_schema::BoardId;
use std::path::PathBuf;

fn assets_fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts")
}

fn load_engine_with_fonts(board: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId(board.to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).ok();
    assert!(loaded.is_some_and(|n| n >= 30));
    engine
}

#[test]
fn widget_html_in_canvas_emits_z_ordered_quad_when_enabled() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-widget-html");
    let vp = Vec2::new(1280.0, 800.0);
    let wid = engine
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
        .map_err(|e| format!("{e:?}"))?;

    // Disabled by default: no image quad without a raster snapshot.
    assert!(!engine.html_in_canvas_enabled());
    assert_eq!(engine.prepare_frame(vp).image_quad_count(), 0);

    // Enabled: emits ImageAssetKind::WidgetHtml keyed by node_id even before any interaction,
    // and emits an overlay Z-split boundary while readable so higher-z ink stays on top of live LRU widgets.
    engine.set_html_in_canvas_enabled(true);
    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    assert!(frame.overlay_draw_op_start > 0);
    assert!(frame.overlay_draw_op_start <= frame.draw_ops.len());
    let [a0] = frame.image_assets else {
        return Err(format!(
            "expected 1 asset, got {}",
            frame.image_assets.len()
        ));
    };
    assert_eq!(a0.kind, ImageAssetKind::WidgetHtml);
    assert_eq!(a0.node_id.as_deref(), Some(wid.0.as_str()));

    // Activating interaction keeps the resting GPU quad beneath the live iframe for zero-flash
    // fade-in and splits draw_ops so higher-z ink/cards land in the foreground overlay slice.
    assert!(engine.begin_widget_interaction(&wid).is_some());
    let active_frame = engine.prepare_frame(vp);
    assert_eq!(active_frame.image_quad_count(), 1);
    assert!(active_frame.overlay_draw_op_start > 0);
    assert!(active_frame.overlay_draw_op_start <= active_frame.draw_ops.len());
    Ok(())
}

fn seed_six_large_snapshot_widgets(
    engine: &mut CanvasEngine,
    payload: &str,
) -> Result<Vec<canvas_schema::NodeId>, String> {
    let mut widget_ids = Vec::new();
    for idx in 0..6_u32 {
        let col = f64::from(idx % 3);
        let row = f64::from(idx / 3);
        let wid = engine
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
            .map_err(|e| format!("{e:?}"))?;
        assert!(engine.update_widget_runtime(&wid, Some(payload.to_owned()), None));
        widget_ids.push(wid);
    }
    Ok(widget_ids)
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
fn large_widget_snapshots_stay_epoch_stable_across_zoom_and_invalidate_on_update()
-> Result<(), String> {
    let mut engine = load_engine_with_fonts("widget-snapshot-zoom-cache");
    let vp = Vec2::new(1366.0, 1024.0);
    let large_png = format!("data:image/png;base64,{}", "A".repeat(300_000));
    let widget_ids = seed_six_large_snapshot_widgets(&mut engine, &large_png)?;

    assert_zoom_epoch_stability(&mut engine, vp, true);
    assert_zoom_epoch_stability(&mut engine, vp, false);

    // Mutating a widget snapshot bumps doc.revision -> cache invalidates -> epoch bumps.
    engine.set_html_in_canvas_enabled(true);
    engine.camera.origin = Vec2::new(-40.0, -40.0);
    engine.camera.zoom = 1.0;
    let before_update = engine.prepare_frame(vp).image_assets_epoch;
    let updated_png = format!("data:image/png;base64,{}", "B".repeat(300_000));
    if let Some(first_id) = widget_ids.first() {
        assert!(engine.update_widget_runtime(first_id, Some(updated_png), None));
    }
    let after_update = engine.prepare_frame(vp).image_assets_epoch;
    assert_ne!(after_update, before_update);

    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = std::time::Instant::now();
    for step in 0..40_u32 {
        engine.camera.zoom = 0.70 + f64::from(step) * 0.01;
        let frame = engine.prepare_frame(vp);
        assert_eq!(frame.image_assets_epoch, after_update);
        assert_eq!(frame.image_quad_count(), 6);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 40.0;
    assert!(
        avg_ms < 2.0,
        "cached 6x300KB widget snapshot prepare_frame averaged {avg_ms:.2}ms (expected < 2.0ms)"
    );
    Ok(())
}
