use super::*;

fn wasm_call(wasm: &mut WasmCanvas, req: &serde_json::Value) -> serde_json::Value {
    let raw = wasm.call_json(&req.to_string()).unwrap();
    serde_json::from_str(&raw).unwrap()
}

fn draw_ink(wasm: &mut WasmCanvas, pts: [(f64, f64); 3]) {
    wasm_call(
        wasm,
        &serde_json::json!({"op":"set_tool_mode","mode":"ink"}),
    );
    wasm.pointer_down_unified(pts[0].0, pts[0].1, 100.0, 0.6, 0, false);
    wasm.pointer_move_unified_batch(&[pts[1].0, pts[1].1, 110.0, 0.7], 0);
    wasm.pointer_up_unified(pts[2].0, pts[2].1, 120.0, 0.5);
}

#[test]
fn wasm_widget_and_ocr_helpers_round_trip_and_contain_errors() {
    let mut wasm = WasmCanvas::new("wasm-test".to_owned());
    let spec = r#"{"bundle_id":"ai.chart","title":"Sales","state_json":{"q":4},"bounds":{"x":10,"y":20,"width":260,"height":180}}"#;
    let wid = wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"create_widget","spec_json":spec}),
    )
    .as_str()
    .unwrap()
    .to_owned();
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"update_widget_state","node_id":wid,"state_json":"{\"q\":5}","summary":"updated"})
        ),
        serde_json::json!(true)
    );
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"update_widget_state","node_id":wid,"state_json":"{bad-json","summary":null})
        ),
        serde_json::json!(false)
    );
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"update_widget_runtime","node_id":wid,"snapshot_data_url":"javascript:alert(1)","error_message":null})
        ),
        serde_json::json!(false)
    );
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"update_widget_runtime","node_id":wid,"snapshot_data_url":"data:image/png;base64,iVBORw0KGgo=","error_message":null})
        ),
        serde_json::json!(true)
    );
    assert_eq!(
        wasm.engine.visible_widgets(Vec2::new(800.0, 600.0)).len(),
        1
    );
    assert!(
        wasm.engine
            .begin_widget_interaction_at(Vec2::new(40.0, 40.0))
            .is_some()
    );
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"end_widget_interaction"}),
    );
    assert!(wasm.engine.active_widget_session().is_none());

    draw_ink(&mut wasm, [(10.0, 10.0), (30.0, 15.0), (50.0, 20.0)]);
    let pending = wasm.engine.pending_ocr_strokes();
    assert_eq!(pending.len(), 1);
    let payload = format!(
        r#"{{"node_id":"{}","ocr_text":"Hello OCR","confidence":0.95,"lang":"en","updated_at_ms":999}}"#,
        pending[0].node_id
    );
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"apply_ink_ocr","payload_json":payload})
        ),
        serde_json::json!(true)
    );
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
    assert_eq!(
        wasm_call(&mut wasm, &serde_json::json!({"op":"image_assets"})),
        serde_json::json!([])
    );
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

    let inspected = wasm_call(&mut wasm, &serde_json::json!({"op":"inspect_viewport"}));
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
    assert_eq!(
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"dispatch","command_json":cmd})
        ),
        serde_json::json!(true)
    );

    let _ = wasm.take_needs_redraw();
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(wasm.take_needs_redraw());
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(!wasm.needs_redraw());
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_editing_connector","node_id":"conn-1"}),
    );
    assert!(wasm.take_needs_redraw());

    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_media_asset_status","sha256":sha,"page_index":null,"status":"loaded"}),
    );
    assert!(!wasm.needs_redraw());
    wasm.prepare_frame(1280.0, 800.0);
    let insp = wasm_call(&mut wasm, &serde_json::json!({"op":"inspect_viewport"}));
    assert_eq!(insp["sections"][0]["isEditing"], true);
    assert_eq!(insp["media"][0]["status"], "loaded");
}

#[test]
fn wasm_prepare_frame_sanitizes_negative_and_nan_viewports() {
    let mut wasm = WasmCanvas::new("wasm-vp-guard".to_owned());
    wasm.prepare_frame(1024.0, 768.0);
    draw_ink(&mut wasm, [(10.0, 10.0), (40.0, 30.0), (80.0, 50.0)]);
    wasm.prepare_frame(-10.0, 600.0);
    wasm.prepare_frame(f64::NAN, 600.0);

    let inspected = wasm_call(&mut wasm, &serde_json::json!({"op":"inspect_viewport"}));
    assert_eq!(inspected["viewport"]["width"], 1024.0);
    assert_eq!(inspected["viewport"]["height"], 768.0);
    assert_eq!(wasm.last_viewport, Vec2::new(1024.0, 768.0));
}

#[test]
fn wasm_non_finite_oklch_and_camera_guards_keep_outputs_finite() {
    let mut wasm = WasmCanvas::new("wasm-nonfinite".to_owned());
    let initial_len = wasm.engine.prefs.color_presets.len();
    let idx = wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"add_color_oklch","l":null,"c":null,"h":null}),
    );
    assert_eq!(idx, serde_json::json!(0));
    assert_eq!(wasm.engine.prefs.color_presets.len(), initial_len);

    draw_ink(&mut wasm, [(20.0, 20.0), (60.0, 40.0), (90.0, 60.0)]);
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_tool_mode","mode":"select"}),
    );
    wasm.pointer_down_unified(20.0, 20.0, 130.0, 0.5, 0, false);
    wasm.pointer_up_unified(20.0, 20.0, 140.0, 0.5);

    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_selection_ink_color","l":null,"c":0.2,"h":20.0}),
    );
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_selection_section_fill","l":0.5,"c":null,"h":20.0}),
    );
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_selection_connector_color","l":0.5,"c":0.2,"h":null}),
    );

    let active = wasm.engine.prefs.active_color();
    assert!(active.l.is_finite() && active.c.is_finite() && active.h.is_finite());
    assert!(
        wasm_call(&mut wasm, &serde_json::json!({"op":"tool_prefs"}))["color_presets"].is_array()
    );

    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":null,"viewport_h":800.0}),
    );
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"run_action","action_id":"view.zoom_out","viewport_w":-10.0,"viewport_h":null}),
    );
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":f64::MAX,"viewport_h":f64::MAX}),
    );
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

    let inspected = wasm_call(&mut wasm, &serde_json::json!({"op":"inspect_viewport"}));
    assert!(
        inspected["camera"]["x"].is_f64()
            && inspected["camera"]["y"].is_f64()
            && inspected["camera"]["zoom"].is_f64()
    );
}

#[test]
fn wasm_regression_extreme_oklch_and_wet_max_viewport() {
    let mut wasm = WasmCanvas::new("wasm-reg-oklch".to_owned());
    let idx = wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"add_color_oklch","l":-10.0,"c":1e30,"h":1e38}),
    );
    assert_eq!(idx, serde_json::json!(wasm.engine.prefs.active_color_index));
    let active_rgb = wasm.engine.prefs.active_color().to_extended_linear_srgb();
    assert!(active_rgb.r.is_finite() && active_rgb.g.is_finite() && active_rgb.b.is_finite());

    draw_ink(&mut wasm, [(40.0, 40.0), (100.0, 80.0), (140.0, 110.0)]);
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_tool_mode","mode":"select"}),
    );
    wasm.pointer_down_unified(40.0, 40.0, 35.0, 0.5, 0, false);
    wasm.pointer_up_unified(40.0, 40.0, 38.0, 0.5);
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_selection_ink_color","l":0.5,"c":1e30,"h":1e38}),
    );

    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_tool_mode","mode":"ink"}),
    );
    wasm.pointer_down_unified(50.0, 50.0, 40.0, 0.6, 0, false);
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
    wasm_call(
        &mut wasm,
        &serde_json::json!({"op":"set_tool_mode","mode":"ink"}),
    );
    wasm.pointer_down_unified(1e308, 1e308, 60.0, 0.5, 0, false);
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
        wasm_call(
            &mut wasm,
            &serde_json::json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":f64::MAX,"viewport_h":f64::MAX}),
        );
    }
    wasm.prepare_frame(1280.0, 800.0);
    let inspected = wasm_call(&mut wasm, &serde_json::json!({"op":"inspect_viewport"}));
    assert!(inspected["camera"]["x"].is_f64() && inspected["selection"]["box"]["left"].is_f64());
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
