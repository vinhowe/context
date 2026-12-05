use super::media::{alloc_monotonic_z_orders, parse_z_suffix};
use super::*;
use canvas_schema::{BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
use core::ffi::c_char;
use core::ptr;
use std::collections::BTreeMap;
use std::ffi::{CStr, CString};

fn read_and_free_c_string(ptr: *mut c_char) -> String {
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
    unsafe { canvas_free_string(ptr) };
    text
}

fn ffi_call_raw(handle: *mut CanvasHandle, req: &serde_json::Value) -> String {
    let c = CString::new(req.to_string()).unwrap();
    read_and_free_c_string(unsafe { canvas_call_json(handle, c.as_ptr()) })
}

fn ffi_call(handle: *mut CanvasHandle, req: &serde_json::Value) -> serde_json::Value {
    serde_json::from_str(&ffi_call_raw(handle, req)).unwrap()
}

fn draw_ink(handle: *mut CanvasHandle, pts: [(f64, f64); 3]) {
    ffi_call(handle, &serde_json::json!({"op":"set_tool_mode","mode":1}));
    canvas_pointer_down_unified(handle, pts[0].0, pts[0].1, 100.0, 0.5, 0, false);
    let move_pts = [pts[1].0, pts[1].1, 110.0, 0.6];
    unsafe { canvas_pointer_move_unified_batch(handle, move_pts.as_ptr(), move_pts.len(), 0) };
    canvas_pointer_up_unified(handle, pts[2].0, pts[2].1, 120.0, 0.5);
}

#[test]
fn ffi_widget_ocr_and_semantic_tree_round_trip() {
    let board = CString::new("ffi-test").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let spec = r#"{"bundle_id":"ai.calc","title":"Calculator","state_json":{"val":7},"bounds":{"x":20,"y":30,"width":240,"height":180}}"#;
    let wid = ffi_call(
        handle,
        &serde_json::json!({"op":"create_widget","spec_json":spec}),
    )
    .as_str()
    .unwrap()
    .to_owned();

    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"update_widget_state","node_id":wid,"state_json":"{\"val\":42}","summary":"42"})
        ),
        serde_json::json!(true)
    );
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"update_widget_runtime","node_id":wid,"snapshot_data_url":"data:image/png;base64,iVBORw0KGgo=","error_message":null})
        ),
        serde_json::json!(true)
    );
    let ses = ffi_call_raw(
        handle,
        &serde_json::json!({"op":"begin_widget_interaction_at","world_x":50.0,"world_y":60.0}),
    );
    assert!(ses.contains(&wid));
    assert!(
        ffi_call_raw(handle, &serde_json::json!({"op":"active_widget_session"}))
            .contains("Calculator")
    );
    ffi_call(handle, &serde_json::json!({"op":"end_widget_interaction"}));

    draw_ink(handle, [(10.0, 10.0), (30.0, 15.0), (50.0, 20.0)]);
    let strokes = ffi_call(
        handle,
        &serde_json::json!({"op":"pending_ocr_strokes_limited","max_strokes":32}),
    );
    assert_eq!(strokes.as_array().unwrap().len(), 1);
    let ink_id = strokes[0]["node_id"].as_str().unwrap();

    let ocr_payload = format!(
        r#"{{"node_id":"{ink_id}","ocr_text":"Handwritten Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
    );
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"apply_ink_ocr","payload_json":ocr_payload})
        ),
        serde_json::json!(true)
    );
    let tree_json = ffi_call_raw(handle, &serde_json::json!({"op":"semantic_tree"}));
    assert!(tree_json.contains("Calculator: 42"));
    assert!(tree_json.contains("Handwriting: Handwritten Note"));

    assert_eq!(
        ffi_call(
            ptr::null_mut(),
            &serde_json::json!({"op":"apply_ink_ocr","payload_json":ocr_payload})
        ),
        serde_json::Value::Null
    );
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_semantic_hash_ignores_raw_ink_and_tracks_ocr() {
    assert_eq!(canvas_semantic_hash(ptr::null_mut()), 0);
    let board = CString::new("ffi-sem-hash").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert_eq!(canvas_semantic_hash(handle), 0);

    draw_ink(handle, [(10.0, 10.0), (30.0, 15.0), (50.0, 20.0)]);
    assert_eq!(canvas_semantic_hash(handle), 0);

    let strokes = ffi_call(
        handle,
        &serde_json::json!({"op":"pending_ocr_strokes_limited","max_strokes":32}),
    );
    let ink_id = strokes[0]["node_id"].as_str().unwrap();
    let ocr_payload = format!(
        r#"{{"node_id":"{ink_id}","ocr_text":"Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
    );
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"apply_ink_ocr","payload_json":ocr_payload})
        ),
        serde_json::json!(true)
    );
    assert_ne!(canvas_semantic_hash(handle), 0);
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_null_pointer_and_invalid_utf8_guard() {
    unsafe { canvas_destroy(ptr::null_mut()) };
    unsafe { canvas_free_string(ptr::null_mut()) };
    let empty_frame = unsafe { canvas_prepare_frame(ptr::null_mut(), 800.0, 600.0) };
    assert!(empty_frame.rect_ptr.is_null());
    assert_eq!(empty_frame.node_count, 0);
    assert_eq!(
        read_and_free_c_string(unsafe { canvas_call_json(ptr::null_mut(), ptr::null()) }),
        "null"
    );

    let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
    let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
    let handle = unsafe { canvas_create(bad_ptr) };
    assert!(!handle.is_null());
    assert_eq!(
        read_and_free_c_string(unsafe { canvas_call_json(handle, ptr::null()) }),
        "null"
    );
    assert_eq!(
        read_and_free_c_string(unsafe { canvas_call_json(handle, bad_ptr) }),
        "null"
    );
    assert_eq!(
        ffi_call(handle, &serde_json::json!({"op":"unknown_op"})),
        serde_json::Value::Null
    );
    ffi_call(
        handle,
        &serde_json::json!({"op":"set_selected_text_size","size_px":null}),
    );
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_gpu_abi_null_guards_and_empty_epochs() {
    canvas_set_dpr(ptr::null_mut(), 3.0);
    assert_eq!(
        ffi_call(ptr::null_mut(), &serde_json::json!({"op":"image_assets"})),
        serde_json::Value::Null
    );
    assert_eq!(
        ffi_call(
            ptr::null_mut(),
            &serde_json::json!({"op":"inspect_viewport"})
        ),
        serde_json::Value::Null
    );
}

#[test]
fn ffi_gpu_abi_epochs_and_empty_slices() {
    let board = CString::new("ffi-abi").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let frame = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    assert!(frame.glyph_ptr.is_null() && frame.glyph_float_len == 0);
    assert!(frame.slug_curve_ptr.is_null() && frame.slug_curve_float_len == 0);
    assert!(frame.slug_band_ptr.is_null() && frame.slug_band_u32_len == 0 && frame.slug_epoch == 0);
    assert!(
        frame.image_quad_ptr.is_null()
            && frame.image_quad_float_len == 0
            && frame.image_assets_epoch == 0
    );
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_dpr_image_assets_and_inspect_viewport_json() {
    let board = CString::new("ffi-inspect").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    canvas_set_dpr(handle, 2.5);
    let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    assert_eq!(
        ffi_call_raw(handle, &serde_json::json!({"op":"image_assets"})),
        "[]"
    );

    let parsed = ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}));
    assert_eq!(parsed["viewport"]["width"], 1024.0);
    assert_eq!(parsed["viewport"]["height"], 768.0);
    assert_eq!(parsed["viewport"]["dpr"], 2.5);
    unsafe { canvas_destroy(handle) };
}

fn assert_f32_ptr_finite(ptr: *const f32, len: usize) {
    if len == 0 {
        return;
    }
    assert!(!ptr.is_null());
    let slice = unsafe { core::slice::from_raw_parts(ptr, len) };
    assert!(slice.iter().all(|v| v.is_finite()));
}

fn assert_frame_buffers_finite(frame: &CanvasFrameView) {
    assert!(frame.active_color_r.is_finite() && frame.active_color_g.is_finite());
    assert!(frame.active_color_b.is_finite() && frame.active_color_a.is_finite());
    assert_f32_ptr_finite(frame.draw_op_ptr, frame.draw_op_float_len);
    assert_f32_ptr_finite(frame.ink_ptr, frame.ink_float_len);
    assert_f32_ptr_finite(frame.rect_ptr, frame.rect_float_len);
}

#[test]
fn ffi_regression_extreme_oklch_and_wet_max_viewport() {
    let board = CString::new("ffi-reg-oklch").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let idx = ffi_call(
        handle,
        &serde_json::json!({"op":"add_color_oklch","l":-10.0,"c":1e30,"h":1e38}),
    );
    assert_eq!(idx, serde_json::json!(5));
    draw_ink(handle, [(40.0, 40.0), (90.0, 70.0), (120.0, 90.0)]);
    ffi_call(handle, &serde_json::json!({"op":"set_tool_mode","mode":0}));
    canvas_pointer_down_unified(handle, 40.0, 40.0, 35.0, 0.5, 0, false);
    canvas_pointer_up_unified(handle, 40.0, 40.0, 38.0, 0.5);
    ffi_call(
        handle,
        &serde_json::json!({"op":"set_selection_ink_color","l":0.5,"c":1e30,"h":1e38}),
    );

    ffi_call(handle, &serde_json::json!({"op":"set_tool_mode","mode":1}));
    canvas_pointer_down_unified(handle, 20.0, 20.0, 40.0, 0.5, 0, false);
    let frame_max = unsafe { canvas_prepare_frame(handle, f64::MAX, f64::MAX) };
    assert!(frame_max.draw_op_float_len > 0 && frame_max.ink_float_len > 0);
    assert_frame_buffers_finite(&frame_max);
    canvas_pointer_up_unified(handle, 60.0, 60.0, 50.0, 0.5);
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_regression_ink_half_zoom_and_extreme_camera_bounds() {
    let board = CString::new("ffi-reg-cam").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    canvas_zoom(handle, 0.0, 0.0, 0.5);
    ffi_call(handle, &serde_json::json!({"op":"set_tool_mode","mode":1}));
    canvas_pointer_down_unified(handle, 1e308, 1e308, 60.0, 0.5, 0, false);
    let frame_ink = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
    assert_frame_buffers_finite(&frame_ink);

    ffi_call(handle, &serde_json::json!({"op":"reset_camera"}));
    assert!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"create_card_centered","viewport_w":200.0,"viewport_h":120.0})
        )
        .is_string()
    );
    ffi_call(handle, &serde_json::json!({"op":"end_editing"}));
    for _ in 0..5 {
        ffi_call(
            handle,
            &serde_json::json!({"op":"run_action","action_id":"view.zoom_in","viewport_w":f64::MAX,"viewport_h":f64::MAX}),
        );
    }
    let _ = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
    let insp = ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}));
    assert!(insp["camera"]["x"].is_f64() && insp["selection"]["box"]["left"].is_f64());
    assert_eq!(insp["selection"]["handles"].as_array().unwrap().len(), 4);

    canvas_pan(handle, 1e307, 0.0);
    let frame_pan = unsafe { canvas_prepare_frame(handle, f64::MAX, f64::MAX) };
    assert!(frame_pan.rect_float_len > 0);
    assert_frame_buffers_finite(&frame_pan);
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_dispatch_json_round_trip() {
    let board = CString::new("ffi-dispatch").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"dispatch","command_json":"{not json}"})
        ),
        serde_json::json!(false)
    );

    let cmd = r#"{"cmd":"create_node","node":{"id":"disp-card-1","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000001","kind":{"type":"card","text_key":"disp-card-1","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#;
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"dispatch","command_json":cmd})
        ),
        serde_json::json!(true)
    );

    let _ = unsafe { canvas_prepare_frame(handle, 800.0, 600.0) };
    let insp = ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}));
    assert_eq!(insp["cards"].as_array().unwrap().len(), 1);
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_create_media_json_rejects_invalid_inputs() {
    let board = CString::new("ffi-media-bad").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"create_media","spec_json":"{not json}"})
        ),
        serde_json::Value::Null
    );
    let bad_hex = "a".repeat(63);
    let bad_media = format!(
        r#"{{"items":[{{"source":{{"kind":"image","blob":"{bad_hex}","mime":"image/png"}},"width":200,"height":150}}]}}"#
    );
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"create_media","spec_json":bad_media})
        ),
        serde_json::Value::Null
    );
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_create_media_json_single_and_pdf_column() {
    let board = CString::new("ffi-media").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let good_hex = "b".repeat(64);
    let img_spec = format!(
        r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
    );
    let img_ids: Vec<String> = serde_json::from_str(&ffi_call_raw(
        handle,
        &serde_json::json!({"op":"create_media","spec_json":img_spec}),
    ))
    .unwrap();
    assert_eq!(img_ids.len(), 1);

    let pdf_hex = "c".repeat(64);
    let pdf_spec = format!(
        r#"{{"items":[{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":0}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":1}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":2}},"width":600,"height":800,"is_locked":false}}],"screen_x":600,"screen_y":400,"gap":24}}"#
    );
    let pdf_ids: Vec<String> = serde_json::from_str(&ffi_call_raw(
        handle,
        &serde_json::json!({"op":"create_media","spec_json":pdf_spec}),
    ))
    .unwrap();
    assert_eq!(pdf_ids.len(), 3);

    let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
    let insp = ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}));
    let pdf_pages: Vec<&serde_json::Value> = insp["media"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["sha256"] == pdf_hex.as_str())
        .collect();
    assert_eq!(pdf_pages.len(), 3);
    let (top0, top1, top2) = (
        pdf_pages[0]["top"].as_f64().unwrap(),
        pdf_pages[1]["top"].as_f64().unwrap(),
        pdf_pages[2]["top"].as_f64().unwrap(),
    );
    assert!((top1 - (top0 + 824.0)).abs() < 0.01 && (top2 - (top1 + 824.0)).abs() < 0.01);

    assert_eq!(
        ffi_call(handle, &serde_json::json!({"op":"undo"})),
        serde_json::json!(true)
    );
    let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
    assert_eq!(
        ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}))["media"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    unsafe { canvas_destroy(handle) };
}

fn create_pdf_pages_for_test(
    handle: *mut CanvasHandle,
    sha_char: char,
    page_count: u32,
) -> Vec<String> {
    let hex = sha_char.to_string().repeat(64);
    let items: Vec<String> = (0..page_count)
        .map(|p| format!(r#"{{"source":{{"kind":"pdf_page","blob":"{hex}","page_index":{p}}},"width":600,"height":800,"is_locked":false}}"#))
        .collect();
    let spec = format!(
        r#"{{"items":[{}],"screen_x":600,"screen_y":400,"gap":24}}"#,
        items.join(",")
    );
    serde_json::from_str(&ffi_call_raw(
        handle,
        &serde_json::json!({"op":"create_media","spec_json":spec}),
    ))
    .unwrap()
}

#[test]
fn ffi_pdf_lock_then_ink_and_sequential_imports_keep_monotonic_z_order() {
    let board = CString::new("ffi-pdf-ink-z").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    ffi_call(handle, &serde_json::json!({"op":"sync_connected"}));

    let pdf1_ids = create_pdf_pages_for_test(handle, 'a', 5);
    let pdf2_ids = create_pdf_pages_for_test(handle, 'b', 3);
    assert_ne!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"run_action","action_id":"arrange.toggle_lock","viewport_w":1024.0,"viewport_h":768.0})
        ),
        serde_json::json!("ignored")
    );
    draw_ink(handle, [(100.0, 100.0), (140.0, 120.0), (180.0, 140.0)]);

    let pdf3_ids = create_pdf_pages_for_test(handle, 'c', 2);
    assert!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"create_card_centered","viewport_w":240.0,"viewport_h":140.0})
        )
        .is_string()
    );

    let nodes = &unsafe { &*handle }.engine.doc().nodes;
    let z_of = |id: &String| nodes.get(&NodeId(id.clone())).unwrap().z_order.as_str();
    let pdf1_zs: Vec<&str> = pdf1_ids.iter().map(z_of).collect();
    let pdf2_zs: Vec<&str> = pdf2_ids.iter().map(z_of).collect();
    let pdf3_zs: Vec<&str> = pdf3_ids.iter().map(z_of).collect();
    assert_eq!(
        pdf1_zs,
        vec![
            "a000000z000001",
            "a000000z000002",
            "a000000z000003",
            "a000000z000004",
            "a000000z000005"
        ]
    );
    assert_eq!(
        pdf2_zs,
        vec!["a000000z000006", "a000000z000007", "a000000z000008"]
    );
    let ink_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Ink(_)))
        .unwrap()
        .z_order
        .as_str();
    let card_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Card { .. }))
        .unwrap()
        .z_order
        .as_str();
    assert!(pdf1_zs.iter().chain(pdf2_zs.iter()).all(|z| ink_z > *z));
    assert!(pdf3_zs.iter().all(|z| *z > ink_z && card_z > *z));
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_alloc_monotonic_z_orders_edge_cases() {
    for seed in [
        "a999998",
        "a999999",
        "a000000z999998",
        "a000005z000002",
        "b000001",
        "z",
        "",
        "a10",
        "0a000001",
        "~",
    ] {
        let mut eng = CanvasEngine::new(BoardId("z-edge".to_owned()));
        let _ = eng.dispatch(&Command::CreateNode {
            node: Node {
                id: NodeId("seed-node".to_owned()),
                parent: None,
                bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                rotation_rad: 0.0,
                z_order: seed.to_owned(),
                kind: NodeKind::Media {
                    source: MediaSource::Image {
                        blob: BlobHash("d".repeat(64)),
                        mime: "image/png".to_owned(),
                    },
                    is_locked: false,
                },
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        });
        let batch = alloc_monotonic_z_orders(&eng, 3);
        assert_eq!(batch.len(), 3);
        assert!(batch[0].as_str() > seed && batch[1] > batch[0] && batch[2] > batch[1]);
    }
}

#[test]
fn ffi_create_media_json_handles_long_z_suffix_without_overflow() {
    assert!(parse_z_suffix("a000000z99999999999999999999").is_none());
    let board = CString::new("ffi-z-overflow").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let seed_cmd = r#"{"cmd":"create_node","node":{"id":"seed-long-z","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000000z99999999999999999999","kind":{"type":"card","text_key":"seed-long-z","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#;
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"dispatch","command_json":seed_cmd})
        ),
        serde_json::json!(true)
    );

    let good_hex = "e".repeat(64);
    let img_spec = format!(
        r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
    );
    let ids: Vec<String> = serde_json::from_str(&ffi_call_raw(
        handle,
        &serde_json::json!({"op":"create_media","spec_json":img_spec}),
    ))
    .unwrap();
    assert_eq!(ids.len(), 1);
    let nodes = &unsafe { &*handle }.engine.doc().nodes;
    assert_eq!(
        nodes.get(&NodeId(ids[0].clone())).unwrap().z_order.as_str(),
        "a000000z99999999999999999999z000001"
    );
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_needs_redraw_and_take_preserve_across_prepare_frame() {
    assert!(!unsafe { canvas_needs_redraw(ptr::null()) });
    assert!(!unsafe { canvas_take_needs_redraw(ptr::null_mut()) });
    let board = CString::new("ffi-redraw").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    let bytes = std::fs::read(&font_path).expect("bundled dm-sans font must exist");
    let key = CString::new("dm-sans-latin-wght-normal").unwrap();
    assert!(unsafe { canvas_register_font(handle, key.as_ptr(), bytes.as_ptr(), bytes.len()) });
    assert!(unsafe { canvas_needs_redraw(handle) });
    let frame_res = unsafe { canvas_prepare_frame(handle, 1280.0, 720.0) };
    assert!(frame_res.rect_float_len == 0 || !frame_res.rect_ptr.is_null());
    assert!(unsafe { canvas_needs_redraw(handle) });
    assert!(unsafe { canvas_take_needs_redraw(handle) });
    assert!(!unsafe { canvas_needs_redraw(handle) });
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_m4b_editing_redraw_and_media_asset_status_guards() {
    let board = CString::new("ffi-m4b").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let sha = "a".repeat(64);
    let cmd = format!(
        r#"{{"cmd":"replace_nodes","remove":[],"insert":[{{"id":"sec-1","parent":null,"bounds":{{"x":0,"y":0,"width":400,"height":300}},"rotation_rad":0,"z_order":"0a","kind":{{"type":"section","title":"S","fill":{{"l":0.6,"c":0.1,"h":200,"a":0.15}}}}}},{{"id":"m-1","parent":null,"bounds":{{"x":20,"y":20,"width":200,"height":150}},"rotation_rad":0,"z_order":"a1","kind":{{"type":"media","source":{{"kind":"pdf_page","blob":"{sha}","page_index":1}},"is_locked":false}}}}],"agent_turn":null}}"#
    );
    assert_eq!(
        ffi_call(
            handle,
            &serde_json::json!({"op":"dispatch","command_json":cmd})
        ),
        serde_json::json!(true)
    );
    let _ = unsafe { canvas_take_needs_redraw(handle) };

    ffi_call(
        handle,
        &serde_json::json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(unsafe { canvas_take_needs_redraw(handle) });
    ffi_call(
        handle,
        &serde_json::json!({"op":"set_editing_section","node_id":"sec-1"}),
    );
    assert!(!unsafe { canvas_needs_redraw(handle) });
    ffi_call(
        handle,
        &serde_json::json!({"op":"set_editing_connector","node_id":"conn-1"}),
    );
    assert!(unsafe { canvas_take_needs_redraw(handle) });

    ffi_call(
        handle,
        &serde_json::json!({"op":"set_media_asset_status","sha256":sha,"page_index":1,"status":"unknown_status"}),
    );
    ffi_call(
        handle,
        &serde_json::json!({"op":"set_media_asset_status","sha256":sha,"page_index":1,"status":"loaded"}),
    );
    assert!(!unsafe { canvas_needs_redraw(handle) });

    let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    let insp = ffi_call(handle, &serde_json::json!({"op":"inspect_viewport"}));
    assert_eq!(insp["sections"][0]["isEditing"], true);
    assert_eq!(insp["media"][0]["status"], "loaded");
    assert_eq!(insp["media"][0]["pageIndex"], 1);
    unsafe { canvas_destroy(handle) };
}
