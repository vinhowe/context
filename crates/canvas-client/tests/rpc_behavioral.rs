use canvas_client::CanvasClientCore;
use canvas_math::Vec2;
use serde_json::{Value, json};

fn call(core: &mut CanvasClientCore, req: &Value) -> Value {
    let raw = core.call_json(&req.to_string());
    let parsed = serde_json::from_str(&raw);
    assert!(parsed.is_ok(), "invalid JSON response: {raw}");
    parsed.unwrap_or(Value::Null)
}

fn draw_ink(core: &mut CanvasClientCore, pts: [(f64, f64); 3]) {
    call(core, &json!({"op":"set_tool_mode","mode":1}));
    core.pointer_down_unified(pts[0], 100.0, 0.6, (0, false));
    core.pointer_move_unified_batch(&[pts[1].0, pts[1].1, 110.0, 0.7], 0);
    core.pointer_up_unified(pts[2].0, pts[2].1, 120.0, 0.5);
}

fn assert_scratch_finite(core: &CanvasClientCore) {
    let s = core.engine.scratch();
    assert!(s.rect_floats().iter().all(|v| v.is_finite()));
    assert!(s.ink_floats().iter().all(|v| v.is_finite()));
    assert!(s.draw_ops().iter().all(|v| v.is_finite()));
    let active = core.engine.prefs.active_color().to_extended_linear_srgb();
    assert!(active.r.is_finite() && active.g.is_finite() && active.b.is_finite());
}

#[test]
fn widget_state_runtime_and_interaction_round_trip() {
    let mut c = CanvasClientCore::new("client-widget".to_owned());
    let spec = r#"{"bundle_id":"ai.calc","title":"Calculator","state_json":{"val":7},"bounds":{"x":20,"y":30,"width":240,"height":180}}"#;
    let wid = call(&mut c, &json!({"op":"create_widget","spec_json":spec}))
        .as_str()
        .unwrap()
        .to_owned();

    assert_eq!(
        call(
            &mut c,
            &json!({"op":"update_widget_state","node_id":wid,"state_json":"{\"val\":42}","summary":"42"})
        ),
        json!(true)
    );
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"update_widget_state","node_id":wid,"state_json":"{bad-json","summary":null})
        ),
        json!(false)
    );
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"update_widget_runtime","node_id":wid,"snapshot_data_url":"javascript:alert(1)","error_message":null})
        ),
        json!(false)
    );
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"update_widget_runtime","node_id":wid,"snapshot_data_url":"data:image/png;base64,iVBORw0KGgo=","error_message":null})
        ),
        json!(true)
    );
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"visible_widgets","viewport_w":800.0,"viewport_h":600.0})
        )
        .as_array()
        .unwrap()
        .len(),
        1
    );
    assert!(
        c.call_json(r#"{"op":"begin_widget_interaction_at","world_x":50,"world_y":60}"#)
            .contains(&wid)
    );
    assert!(
        c.call_json(r#"{"op":"active_widget_session"}"#)
            .contains("Calculator")
    );
    call(&mut c, &json!({"op":"end_widget_interaction"}));
    assert!(c.engine.active_widget_session().is_none());
    assert!(
        c.call_json(r#"{"op":"semantic_tree"}"#)
            .contains("Calculator: 42")
    );
}

#[test]
fn ink_ocr_semantic_tree_and_hash_round_trip() {
    let mut c = CanvasClientCore::new("client-ocr".to_owned());
    assert_eq!(c.engine.semantic_tree_hash(), 0);
    draw_ink(&mut c, [(10.0, 10.0), (30.0, 15.0), (50.0, 20.0)]);
    assert_eq!(c.engine.semantic_tree_hash(), 0);

    let strokes = call(
        &mut c,
        &json!({"op":"pending_ocr_strokes_limited","max_strokes":32}),
    );
    assert_eq!(strokes.as_array().unwrap().len(), 1);
    let ink_id = strokes[0]["node_id"].as_str().unwrap();
    let payload = format!(
        r#"{{"node_id":"{ink_id}","ocr_text":"Handwritten Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
    );
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"apply_ink_ocr","payload_json":payload})
        ),
        json!(true)
    );
    assert!(c.engine.pending_ocr_strokes().is_empty());
    assert_ne!(c.engine.semantic_tree_hash(), 0);
    assert!(
        c.call_json(r#"{"op":"semantic_tree"}"#)
            .contains("Handwriting: Handwritten Note")
    );
}

#[test]
fn dpr_viewport_sanitization_and_dispatch_json_round_trip() {
    let mut c = CanvasClientCore::new("client-inspect".to_owned());
    c.engine.set_dpr(2.5);
    let _ = c.prepare_frame(1024.0, 768.0);
    assert_eq!(c.call_json(r#"{"op":"image_assets"}"#), "[]");
    let parsed = call(&mut c, &json!({"op":"inspect_viewport"}));
    assert_eq!(
        (
            parsed["viewport"]["width"].as_f64(),
            parsed["viewport"]["height"].as_f64(),
            parsed["viewport"]["dpr"].as_f64()
        ),
        (Some(1024.0), Some(768.0), Some(2.5))
    );
    assert_eq!(parsed["fontGeneration"], 0);

    draw_ink(&mut c, [(10.0, 10.0), (40.0, 30.0), (80.0, 50.0)]);
    let _ = c.prepare_frame(-10.0, 600.0);
    let _ = c.prepare_frame(f64::NAN, 600.0);
    assert_eq!(c.last_viewport, Vec2::new(1024.0, 768.0));
    let after_bad = call(&mut c, &json!({"op":"inspect_viewport"}));
    assert_eq!(
        (
            after_bad["viewport"]["width"].as_f64(),
            after_bad["viewport"]["height"].as_f64()
        ),
        (Some(1024.0), Some(768.0))
    );

    assert_eq!(
        call(
            &mut c,
            &json!({"op":"dispatch","command_json":"{not json}"})
        ),
        json!(false)
    );
    let cmd = r#"{"cmd":"create_node","node":{"id":"disp-card-1","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000001","kind":{"type":"card","text_key":"disp-card-1","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#;
    assert_eq!(
        call(&mut c, &json!({"op":"dispatch","command_json":cmd})),
        json!(true)
    );
    let _ = c.prepare_frame(800.0, 600.0);
    assert_eq!(
        call(&mut c, &json!({"op":"inspect_viewport"}))["cards"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn non_finite_and_extreme_oklch_plus_wet_max_viewport() {
    let mut c = CanvasClientCore::new("client-oklch".to_owned());
    let initial_len = c.engine.prefs.color_presets.len();
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"add_color_oklch","l":null,"c":null,"h":null})
        ),
        json!(0)
    );
    assert_eq!(c.engine.prefs.color_presets.len(), initial_len);

    let idx = call(
        &mut c,
        &json!({"op":"add_color_oklch","l":-10.0,"c":1e30,"h":1e38}),
    );
    assert_eq!(idx, json!(5));
    assert_eq!(idx, json!(c.engine.prefs.active_color_index));

    draw_ink(&mut c, [(40.0, 40.0), (90.0, 70.0), (120.0, 90.0)]);
    call(&mut c, &json!({"op":"set_tool_mode","mode":"select"}));
    c.pointer_down_unified((40.0, 40.0), 35.0, 0.5, (0, false));
    c.pointer_up_unified(40.0, 40.0, 38.0, 0.5);

    call(
        &mut c,
        &json!({"op":"set_selection_ink_color","l":null,"c":0.2,"h":20.0}),
    );
    call(
        &mut c,
        &json!({"op":"set_selection_section_fill","l":0.5,"c":null,"h":20.0}),
    );
    call(
        &mut c,
        &json!({"op":"set_selection_connector_color","l":0.5,"c":0.2,"h":null}),
    );
    call(
        &mut c,
        &json!({"op":"set_selection_ink_color","l":0.5,"c":1e30,"h":1e38}),
    );
    assert!(call(&mut c, &json!({"op":"tool_prefs"}))["color_presets"].is_array());

    call(
        &mut c,
        &json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":null,"viewport_h":800.0}),
    );
    call(
        &mut c,
        &json!({"op":"run_action","action_id":"view.zoom_out","viewport_w":-10.0,"viewport_h":null}),
    );
    call(&mut c, &json!({"op":"set_tool_mode","mode":"ink"}));
    c.pointer_down_unified((20.0, 20.0), 40.0, 0.5, (0, false));
    let _ = c.prepare_frame(f64::MAX, f64::MAX);
    assert!(
        !c.engine.scratch().draw_ops().is_empty() && !c.engine.scratch().ink_floats().is_empty()
    );
    assert_scratch_finite(&c);
    c.pointer_up_unified(60.0, 60.0, 50.0, 0.5);
}

#[test]
fn regression_ink_half_zoom_and_extreme_camera_bounds() {
    let mut c = CanvasClientCore::new("client-reg-cam".to_owned());
    c.zoom(0.0, 0.0, 0.5);
    call(&mut c, &json!({"op":"set_tool_mode","mode":1}));
    c.pointer_down_unified((1e308, 1e308), 60.0, 0.5, (0, false));
    let _ = c.prepare_frame(1280.0, 800.0);
    assert_scratch_finite(&c);

    call(&mut c, &json!({"op":"reset_camera"}));
    assert!(
        call(
            &mut c,
            &json!({"op":"create_card_centered","viewport_w":200.0,"viewport_h":120.0})
        )
        .is_string()
    );
    call(&mut c, &json!({"op":"end_editing"}));
    for _ in 0..5 {
        call(
            &mut c,
            &json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":f64::MAX,"viewport_h":f64::MAX}),
        );
    }
    let _ = c.prepare_frame(1280.0, 800.0);
    let insp = call(&mut c, &json!({"op":"inspect_viewport"}));
    assert!(
        insp["camera"]["x"].is_f64()
            && insp["camera"]["y"].is_f64()
            && insp["camera"]["zoom"].is_f64()
            && insp["selection"]["box"]["left"].is_f64()
    );
    assert_eq!(insp["selection"]["handles"].as_array().unwrap().len(), 4);

    c.pan(1e307, 0.0);
    let _ = c.prepare_frame(f64::MAX, f64::MAX);
    assert!(!c.engine.scratch().rect_floats().is_empty());
    assert_scratch_finite(&c);
}

#[test]
fn m4b_editing_redraw_and_media_asset_status_guards() {
    let mut c = CanvasClientCore::new("client-m4b".to_owned());
    let sha = "a".repeat(64);
    let cmd = format!(
        r#"{{"cmd":"replace_nodes","remove":[],"insert":[{{"id":"sec-1","parent":null,"bounds":{{"x":0,"y":0,"width":400,"height":300}},"rotation_rad":0,"z_order":"0a","kind":{{"type":"section","title":"S","fill":{{"l":0.6,"c":0.1,"h":200,"a":0.15}}}}}},{{"id":"m-1","parent":null,"bounds":{{"x":20,"y":20,"width":200,"height":150}},"rotation_rad":0,"z_order":"a1","kind":{{"type":"media","source":{{"kind":"pdf_page","blob":"{sha}","page_index":1}},"is_locked":false}}}}],"agent_turn":null}}"#
    );
    assert_eq!(
        call(&mut c, &json!({"op":"dispatch","command_json":cmd})),
        json!(true)
    );
    let _ = c.engine.take_needs_redraw();

    call(
        &mut c,
        &json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(c.engine.take_needs_redraw());
    call(
        &mut c,
        &json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(!c.engine.needs_redraw());
    call(
        &mut c,
        &json!({"op":"set_editing_connector","node_id":"conn-1"}),
    );
    assert!(c.engine.take_needs_redraw());

    call(
        &mut c,
        &json!({"op":"set_media_asset_status","sha256":sha,"page_index":1,"status":"unknown_status"}),
    );
    call(
        &mut c,
        &json!({"op":"set_media_asset_status","sha256":sha,"page_index":1,"status":"loaded"}),
    );
    assert!(!c.engine.needs_redraw());

    let _ = c.prepare_frame(1024.0, 768.0);
    let insp = call(&mut c, &json!({"op":"inspect_viewport"}));
    assert_eq!(insp["sections"][0]["isEditing"], true);
    assert_eq!(insp["media"][0]["status"], "loaded");
    assert_eq!(insp["media"][0]["pageIndex"], 1);
}

#[test]
fn add_color_oklch_in_dark_mode_stores_canonical_light_equivalent() {
    let mut c = CanvasClientCore::new("client-dark-color".to_owned());
    c.engine.is_dark = true;
    let _ = c.prepare_frame(800.0, 600.0);
    // Picking white on a dark canvas stores canonical black so it renders white on dark and inverts to black on light.
    call(
        &mut c,
        &json!({"op":"add_color_oklch","l":1.0,"c":0.0,"h":0.0}),
    );
    let stored = c.engine.prefs.active_color();
    assert!(
        stored.l < 0.01,
        "expected canonical black stored, got {stored:?}"
    );
    let rendered_dark = stored.adapt_for_theme(true);
    assert!(rendered_dark.l > 0.99);
    let rendered_light = stored.adapt_for_theme(false);
    assert!(rendered_light.l < 0.01);
}
