use super::*;

#[test]
fn wasm_widget_and_ocr_helpers_round_trip_and_contain_errors() {
    let mut wasm = WasmCanvas::new("wasm-test".to_owned());
    let wid = wasm
        .create_widget_inner(
            r#"{"bundle_id":"ai.chart","title":"Sales","state_json":{"q":4},"bounds":{"x":10,"y":20,"width":260,"height":180}}"#,
        )
        .unwrap();
    assert!(wasm.update_widget_state(&wid, r#"{"q":5}"#, Some("updated".to_owned())));
    assert!(!wasm.update_widget_state(&wid, "{bad-json", None));
    assert!(!wasm.update_widget_runtime(&wid, Some("javascript:alert(1)".to_owned()), None));
    assert!(wasm.update_widget_runtime(
        &wid,
        Some("data:image/png;base64,iVBORw0KGgo=".to_owned()),
        None,
    ));
    assert_eq!(
        wasm.engine.visible_widgets(Vec2::new(800.0, 600.0)).len(),
        1
    );
    assert!(
        wasm.engine
            .begin_widget_interaction_at(Vec2::new(40.0, 40.0))
            .is_some()
    );
    wasm.end_widget_interaction();
    assert!(wasm.engine.active_widget_session().is_none());

    // Add ink stroke and write OCR via WasmCanvas::apply_ink_ocr.
    wasm.set_tool_mode("ink");
    wasm.pointer_down(10.0, 10.0, 100.0, 0.6);
    wasm.pointer_move_batch(&[30.0, 15.0, 110.0, 0.7]);
    wasm.pointer_up(50.0, 20.0, 120.0, 0.5);
    let pending = wasm.engine.pending_ocr_strokes();
    assert_eq!(pending.len(), 1);
    assert!(wasm.apply_ink_ocr(
        &pending[0].node_id,
        "Hello OCR",
        0.95,
        Some("en".to_owned()),
        999.0,
    ));
    assert!(wasm.engine.pending_ocr_strokes().is_empty());
}

#[test]
fn wasm_gpu_abi_buffer_counts_and_epochs() {
    let mut wasm = WasmCanvas::new("wasm-abi".to_owned());
    wasm.prepare_frame(1440.0, 900.0);
    assert_eq!(wasm.glyph_float_count(), 0);
    assert_eq!(wasm.slug_curve_float_count(), 0);
    assert_eq!(wasm.slug_band_u32_count(), 0);
    assert_eq!(wasm.slug_epoch(), 0);
    assert_eq!(wasm.image_quad_float_count(), 0);
    assert_eq!(wasm.image_assets_epoch(), 0);
    assert_eq!(wasm.image_assets_json().unwrap(), "[]");
}

#[test]
fn wasm_needs_redraw_and_font_generation_hooks() {
    let mut wasm = WasmCanvas::new("wasm-redraw".to_owned());
    assert_eq!(wasm.font_generation(), 0);
    let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    let bytes = std::fs::read(&font_path).expect("bundled dm-sans font must exist");
    assert!(wasm.register_font("dm-sans-latin-wght-normal", &bytes));
    assert!(wasm.font_generation() >= 1);
    assert!(wasm.needs_redraw());
    wasm.prepare_frame(1440.0, 900.0);
    assert!(wasm.needs_redraw());
    assert!(wasm.take_needs_redraw());
    assert!(!wasm.needs_redraw());
}

#[test]
fn wasm_gpu_abi_ptrs_and_inspect_viewport_json() {
    let mut wasm = WasmCanvas::new("wasm-inspect".to_owned());
    wasm.set_dpr(2.0);
    wasm.prepare_frame(1440.0, 900.0);
    let ptrs = [
        wasm.glyph_data_ptr(),
        wasm.slug_curve_data_ptr(),
        wasm.slug_band_data_ptr(),
        wasm.image_quad_data_ptr(),
    ];
    assert!(ptrs.iter().all(|&p| p != 0));

    let inspected: serde_json::Value =
        serde_json::from_str(&wasm.inspect_viewport_json().unwrap()).unwrap();
    assert_eq!(inspected["viewport"]["width"], 1440.0);
    assert_eq!(inspected["viewport"]["height"], 900.0);
    assert_eq!(inspected["viewport"]["dpr"], 2.0);
    assert_eq!(inspected["fontGeneration"], 0);
}

#[test]
fn wasm_m4b_editing_redraw_and_media_status_hooks() {
    let mut wasm = WasmCanvas::new("wasm-m4b".to_owned());
    let sha = "a".repeat(64);
    let cmd = format!(
        r#"{{"cmd":"replace_nodes","remove":[],"insert":[{{"id":"sec-1","parent":null,"bounds":{{"x":0,"y":0,"width":400,"height":300}},"rotation_rad":0,"z_order":"0a","kind":{{"type":"section","title":"S","fill":{{"l":0.6,"c":0.1,"h":200,"a":0.15}}}}}},{{"id":"m-1","parent":null,"bounds":{{"x":20,"y":20,"width":200,"height":150}},"rotation_rad":0,"z_order":"a1","kind":{{"type":"media","source":{{"kind":"image","blob":"{sha}","mime":"image/png"}},"is_locked":false}}}}],"agent_turn":null}}"#
    );
    assert!(wasm.dispatch_json(&cmd).is_ok());

    let _ = wasm.take_needs_redraw();
    wasm.set_editing_section(Some("sec-1".to_owned()));
    assert!(wasm.take_needs_redraw());
    wasm.set_editing_section(Some("sec-1".to_owned()));
    assert!(!wasm.needs_redraw());
    wasm.set_editing_connector(Some("conn-1".to_owned()));
    assert!(wasm.take_needs_redraw());

    wasm.set_media_asset_status(&sha, None, "loaded");
    assert!(!wasm.needs_redraw());
    wasm.prepare_frame(1280.0, 800.0);
    let insp: serde_json::Value =
        serde_json::from_str(&wasm.inspect_viewport_json().unwrap()).unwrap();
    assert_eq!(insp["sections"][0]["isEditing"], true);
    assert_eq!(insp["media"][0]["status"], "loaded");
}

#[test]
fn wasm_prepare_frame_sanitizes_negative_and_nan_viewports() {
    let mut wasm = WasmCanvas::new("wasm-vp-guard".to_owned());
    wasm.prepare_frame(1024.0, 768.0);
    wasm.set_tool_mode("ink");
    wasm.pointer_down(10.0, 10.0, 100.0, 0.6);
    wasm.pointer_move_batch(&[40.0, 30.0, 110.0, 0.7]);
    wasm.pointer_up(80.0, 50.0, 120.0, 0.5);

    wasm.prepare_frame(-10.0, 600.0);
    wasm.prepare_frame(f64::NAN, 600.0);

    let inspected: serde_json::Value =
        serde_json::from_str(&wasm.inspect_viewport_json().unwrap()).unwrap();
    assert_eq!(inspected["viewport"]["width"], 1024.0);
    assert_eq!(inspected["viewport"]["height"], 768.0);
    assert_eq!(wasm.last_viewport, Vec2::new(1024.0, 768.0));
}

#[test]
fn wasm_non_finite_oklch_and_camera_guards_keep_outputs_finite() {
    let mut wasm = WasmCanvas::new("wasm-nonfinite".to_owned());
    let initial_len = wasm.engine.prefs.color_presets.len();
    let idx = wasm.add_color_oklch(f32::NAN, f32::INFINITY, f32::NAN);
    assert_eq!(idx, 0);
    assert_eq!(wasm.engine.prefs.color_presets.len(), initial_len);

    wasm.set_tool_mode("ink");
    wasm.pointer_down(20.0, 20.0, 100.0, 0.6);
    wasm.pointer_move_batch(&[60.0, 40.0, 110.0, 0.7]);
    wasm.pointer_up(90.0, 60.0, 120.0, 0.5);
    wasm.set_tool_mode("select");
    wasm.pointer_down_unified(20.0, 20.0, 130.0, 0.5, 0, false);
    wasm.pointer_up_unified(20.0, 20.0, 140.0, 0.5);

    wasm.set_selection_ink_color(f32::NAN, 0.2, 20.0);
    wasm.set_selection_section_fill(0.5, f32::INFINITY, 20.0);
    wasm.set_selection_connector_color(0.5, 0.2, f32::NEG_INFINITY);

    let active = wasm.engine.prefs.active_color();
    assert!(active.l.is_finite() && active.c.is_finite() && active.h.is_finite());

    let prefs_json = wasm.tool_prefs_json().unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&prefs_json).unwrap();
    assert!(parsed["color_presets"].is_array());

    let _ = wasm.run_action("view.zoom_in", f64::NAN, 800.0);
    let _ = wasm.run_action("view.zoom_out", -10.0, f64::INFINITY);
    let _ = wasm.run_action("view.zoom_in", f64::MAX, f64::MAX);
    wasm.prepare_frame(1280.0, 800.0);
    assert!(
        wasm.engine
            .scratch()
            .rect_floats()
            .iter()
            .all(|v| v.is_finite())
    );
    assert!(
        wasm.engine
            .scratch()
            .ink_floats()
            .iter()
            .all(|v| v.is_finite())
    );
    assert!(
        wasm.engine
            .scratch()
            .draw_ops()
            .iter()
            .all(|v| v.is_finite())
    );

    let inspected: serde_json::Value =
        serde_json::from_str(&wasm.inspect_viewport_json().unwrap()).unwrap();
    assert!(inspected["camera"]["x"].is_f64());
    assert!(inspected["camera"]["y"].is_f64());
    assert!(inspected["camera"]["zoom"].is_f64());
}

#[test]
fn wasm_regression_extreme_oklch_and_wet_max_viewport() {
    let mut wasm = WasmCanvas::new("wasm-reg-oklch".to_owned());

    let idx = wasm.add_color_oklch(-10.0, 1e30, 1e38);
    assert_eq!(idx, wasm.engine.prefs.active_color_index);
    let active_rgb = wasm.engine.prefs.active_color().to_extended_linear_srgb();
    assert!(active_rgb.r.is_finite() && active_rgb.g.is_finite() && active_rgb.b.is_finite());

    wasm.set_tool_mode("ink");
    wasm.pointer_down(40.0, 40.0, 10.0, 0.6);
    wasm.pointer_move_batch(&[100.0, 80.0, 20.0, 0.7]);
    wasm.pointer_up(140.0, 110.0, 30.0, 0.5);
    wasm.set_tool_mode("select");
    wasm.pointer_down_unified(40.0, 40.0, 35.0, 0.5, 0, false);
    wasm.pointer_up_unified(40.0, 40.0, 38.0, 0.5);
    wasm.set_selection_ink_color(0.5, 1e30, 1e38);

    wasm.set_tool_mode("ink");
    wasm.pointer_down(50.0, 50.0, 40.0, 0.6);
    wasm.prepare_frame(f64::MAX, f64::MAX);
    assert!(!wasm.engine.scratch().draw_ops().is_empty());
    assert!(
        wasm.engine
            .scratch()
            .draw_ops()
            .iter()
            .all(|v| v.is_finite())
    );
    assert!(
        wasm.engine
            .scratch()
            .ink_floats()
            .iter()
            .all(|v| v.is_finite())
    );
}

#[test]
fn wasm_regression_ink_half_zoom_and_extreme_camera_bounds() {
    let mut wasm = WasmCanvas::new("wasm-reg-cam".to_owned());

    wasm.engine.camera.zoom = 0.5;
    wasm.set_tool_mode("ink");
    wasm.pointer_down(1e308, 1e308, 60.0, 0.5);
    wasm.prepare_frame(1280.0, 800.0);
    assert!(
        wasm.engine
            .scratch()
            .ink_floats()
            .iter()
            .all(|v| v.is_finite())
    );

    let card_id = wasm
        .engine
        .create_card(Rect::new(0.0, 0.0, 200.0, 120.0), "Card")
        .unwrap();
    wasm.engine.selection.clear();
    wasm.engine.selection.insert(card_id);
    for _ in 0..5 {
        let _ = wasm.run_action("view.zoom_in", f64::MAX, f64::MAX);
    }
    wasm.prepare_frame(1280.0, 800.0);
    let inspected: serde_json::Value =
        serde_json::from_str(&wasm.inspect_viewport_json().unwrap()).unwrap();
    assert!(inspected["camera"]["x"].is_f64());
    assert!(inspected["selection"]["box"]["left"].is_f64());
    assert_eq!(
        inspected["selection"]["handles"].as_array().unwrap().len(),
        4
    );

    wasm.pan(1e307, 0.0);
    wasm.prepare_frame(f64::MAX, f64::MAX);
    assert!(!wasm.engine.scratch().rect_floats().is_empty());
    assert!(
        wasm.engine
            .scratch()
            .rect_floats()
            .iter()
            .all(|v| v.is_finite())
    );
}
