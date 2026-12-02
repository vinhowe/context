use super::widgets_media::{alloc_monotonic_z_orders, parse_z_suffix};
use super::*;
use canvas_schema::{BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
use core::ffi::c_char;
use core::ptr;
use std::collections::BTreeMap;
use std::ffi::{CStr, CString};

#[test]
fn ffi_widget_ocr_and_semantic_tree_round_trip() {
    let board = CString::new("ffi-test").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let spec = CString::new(
            r#"{"bundle_id":"ai.calc","title":"Calculator","state_json":{"val":7},"bounds":{"x":20,"y":30,"width":240,"height":180}}"#,
        )
        .unwrap();
    let wid_ptr = unsafe { canvas_create_widget_json(handle, spec.as_ptr()) };
    assert!(!wid_ptr.is_null());
    let wid = unsafe { CStr::from_ptr(wid_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(wid_ptr) };

    let wid_c = CString::new(wid.as_str()).unwrap();
    let state_c = CString::new(r#"{"val":42}"#).unwrap();
    let summary_c = CString::new("42").unwrap();
    assert!(unsafe {
        canvas_update_widget_state(handle, wid_c.as_ptr(), state_c.as_ptr(), summary_c.as_ptr())
    });

    let snap_c = CString::new("data:image/png;base64,iVBORw0KGgo=").unwrap();
    assert!(unsafe {
        canvas_update_widget_runtime(handle, wid_c.as_ptr(), snap_c.as_ptr(), ptr::null())
    });

    let ses_ptr = canvas_begin_widget_interaction_at(handle, 50.0, 60.0);
    let ses_json = unsafe { CStr::from_ptr(ses_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(ses_ptr) };
    assert!(ses_json.contains(&wid));

    let active_ptr = canvas_active_widget_session_json(handle);
    let active_json = unsafe { CStr::from_ptr(active_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(active_ptr) };
    assert!(active_json.contains("Calculator"));

    canvas_end_widget_interaction(handle);

    // Draw an ink stroke and write OCR through FFI.
    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 10.0, 10.0, 100.0, 0.5);
    let move_pts = [30.0, 15.0, 110.0, 0.6];
    unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
    canvas_pointer_up(handle, 50.0, 20.0, 120.0, 0.5);

    let pending_ptr = canvas_pending_ocr_strokes_json(handle);
    let pending_json = unsafe { CStr::from_ptr(pending_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(pending_ptr) };
    let strokes: Vec<serde_json::Value> = serde_json::from_str(&pending_json).unwrap();
    assert_eq!(strokes.len(), 1);
    let ink_id = strokes[0]["node_id"].as_str().unwrap();

    let ocr_payload = CString::new(format!(
            r#"{{"node_id":"{ink_id}","ocr_text":"Handwritten Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
        ))
        .unwrap();
    assert!(unsafe { canvas_apply_ink_ocr_json(handle, ocr_payload.as_ptr()) });

    let tree_ptr = canvas_semantic_tree_json(handle);
    let tree_json = unsafe { CStr::from_ptr(tree_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(tree_ptr) };
    assert!(tree_json.contains("Calculator: 42"));
    assert!(tree_json.contains("Handwriting: Handwritten Note"));

    // Null handle safety.
    assert!(!unsafe { canvas_apply_ink_ocr_json(ptr::null_mut(), ocr_payload.as_ptr()) });
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_semantic_hash_ignores_raw_ink_and_tracks_ocr() {
    assert_eq!(canvas_semantic_hash(ptr::null_mut()), 0);
    let board = CString::new("ffi-sem-hash").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert_eq!(canvas_semantic_hash(handle), 0);

    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 10.0, 10.0, 100.0, 0.5);
    let move_pts = [30.0, 15.0, 110.0, 0.6];
    unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
    canvas_pointer_up(handle, 50.0, 20.0, 120.0, 0.5);
    assert_eq!(canvas_semantic_hash(handle), 0);

    let pending_ptr = canvas_pending_ocr_strokes_json(handle);
    let pending_json = unsafe { CStr::from_ptr(pending_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(pending_ptr) };
    let strokes: Vec<serde_json::Value> = serde_json::from_str(&pending_json).unwrap();
    let ink_id = strokes[0]["node_id"].as_str().unwrap();

    let ocr_payload = CString::new(format!(
            r#"{{"node_id":"{ink_id}","ocr_text":"Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
        ))
        .unwrap();
    assert!(unsafe { canvas_apply_ink_ocr_json(handle, ocr_payload.as_ptr()) });
    assert_ne!(canvas_semantic_hash(handle), 0);
    unsafe { canvas_destroy(handle) };
}

fn assert_null_handle_guards() {
    unsafe { canvas_destroy(ptr::null_mut()) };
    unsafe { canvas_free_string(ptr::null_mut()) };
    canvas_set_tool_mode(ptr::null_mut(), 1);
    let empty_frame = unsafe { canvas_prepare_frame(ptr::null_mut(), 800.0, 600.0) };
    assert!(empty_frame.rect_ptr.is_null());
    assert_eq!(empty_frame.node_count, 0);

    let null_tree = canvas_semantic_tree_json(ptr::null_mut());
    assert!(!null_tree.is_null());
    unsafe { canvas_free_string(null_tree) };

    assert!(unsafe { canvas_create_widget_json(ptr::null_mut(), ptr::null()) }.is_null());
    assert!(!unsafe {
        canvas_update_widget_state(ptr::null_mut(), ptr::null(), ptr::null(), ptr::null())
    });
    assert!(!unsafe {
        canvas_update_widget_runtime(ptr::null_mut(), ptr::null(), ptr::null(), ptr::null())
    });
    assert!(!unsafe { canvas_apply_ink_ocr_json(ptr::null_mut(), ptr::null()) });
}

fn assert_invalid_utf8_guards(handle: *mut CanvasHandle, bad_ptr: *const c_char) {
    assert!(unsafe { canvas_create_widget_json(handle, ptr::null()) }.is_null());
    assert!(unsafe { canvas_create_widget_json(handle, bad_ptr) }.is_null());
    assert!(!unsafe { canvas_update_widget_state(handle, bad_ptr, bad_ptr, bad_ptr) });
    assert!(!unsafe { canvas_update_widget_runtime(handle, bad_ptr, bad_ptr, bad_ptr) });
    assert!(!unsafe { canvas_apply_ink_ocr_json(handle, bad_ptr) });
    assert!(!unsafe { canvas_receive_sync_msg_json(handle, bad_ptr) });
    assert!(!unsafe { canvas_set_section_title(handle, bad_ptr, bad_ptr) });
    assert!(!unsafe { canvas_set_connector_label(handle, bad_ptr, bad_ptr) });
    assert_eq!(
        unsafe { canvas_run_action(handle, bad_ptr, 800.0, 600.0) },
        0
    );
    assert_eq!(
        unsafe { canvas_handle_key_down(handle, bad_ptr, bad_ptr, 0, 0.0, 800.0, 600.0) },
        0
    );
    assert_eq!(unsafe { canvas_handle_key_up(handle, bad_ptr, 0.0) }, 0);
    unsafe { canvas_set_selection_font(handle, ptr::null()) };
    unsafe { canvas_set_selection_font(handle, bad_ptr) };
    unsafe { canvas_set_selection_align(handle, ptr::null()) };
    unsafe { canvas_set_selection_align(handle, bad_ptr) };
    unsafe { canvas_set_selected_text_sizing(handle, ptr::null()) };
    unsafe { canvas_set_selected_text_sizing(handle, bad_ptr) };
    canvas_set_selected_text_size(ptr::null_mut(), 16.0);
    canvas_set_selected_text_size(handle, f64::NAN);
}

#[test]
fn ffi_null_pointer_and_invalid_utf8_guard() {
    assert_null_handle_guards();
    let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
    let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
    let handle = unsafe { canvas_create(bad_ptr) };
    assert!(!handle.is_null());
    assert_invalid_utf8_guards(handle, bad_ptr);

    let actions_ptr = unsafe { canvas_search_actions_json(handle, bad_ptr, false) };
    assert!(!actions_ptr.is_null());
    unsafe { canvas_free_string(actions_ptr) };
    unsafe { canvas_destroy(handle) };
}

fn read_and_free_c_string(ptr: *mut c_char) -> String {
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
    unsafe { canvas_free_string(ptr) };
    text
}

#[test]
fn ffi_gpu_abi_null_guards_and_empty_epochs() {
    canvas_set_dpr(ptr::null_mut(), 3.0);
    assert_eq!(
        read_and_free_c_string(canvas_image_assets_json(ptr::null_mut())),
        "[]"
    );
    assert_eq!(
        read_and_free_c_string(canvas_inspect_viewport_json(ptr::null_mut())),
        "{}"
    );
}

#[test]
fn ffi_gpu_abi_epochs_and_empty_slices() {
    let board = CString::new("ffi-abi").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    let frame = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    assert!(frame.glyph_ptr.is_null());
    assert_eq!(frame.glyph_float_len, 0);
    assert!(frame.slug_curve_ptr.is_null());
    assert_eq!(frame.slug_curve_float_len, 0);
    assert!(frame.slug_band_ptr.is_null());
    assert_eq!(frame.slug_band_u32_len, 0);
    assert_eq!(frame.slug_epoch, 0);
    assert!(frame.image_quad_ptr.is_null());
    assert_eq!(frame.image_quad_float_len, 0);
    assert_eq!(frame.image_assets_epoch, 0);
    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_dpr_image_assets_and_inspect_viewport_json() {
    let board = CString::new("ffi-inspect").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    canvas_set_dpr(handle, 2.5);
    let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    assert_eq!(
        read_and_free_c_string(canvas_image_assets_json(handle)),
        "[]"
    );

    let json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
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
    assert!(frame.active_color_r.is_finite());
    assert!(frame.active_color_g.is_finite());
    assert!(frame.active_color_b.is_finite());
    assert!(frame.active_color_a.is_finite());
    assert_f32_ptr_finite(frame.draw_op_ptr, frame.draw_op_float_len);
    assert_f32_ptr_finite(frame.ink_ptr, frame.ink_float_len);
    assert_f32_ptr_finite(frame.rect_ptr, frame.rect_float_len);
}

#[test]
fn ffi_regression_extreme_oklch_and_wet_max_viewport() {
    let board = CString::new("ffi-reg-oklch").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let idx = canvas_add_color_oklch(handle, -10.0, 1e30, 1e38);
    assert_eq!(idx, 5);
    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 40.0, 40.0, 10.0, 0.6);
    let move_pts = [90.0, 70.0, 20.0, 0.7];
    unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
    canvas_pointer_up(handle, 120.0, 90.0, 30.0, 0.5);
    canvas_set_tool_mode(handle, 0);
    canvas_pointer_down_unified(handle, 40.0, 40.0, 35.0, 0.5, 0, false);
    canvas_pointer_up_unified(handle, 40.0, 40.0, 38.0, 0.5);
    canvas_set_selection_ink_color(handle, 0.5, 1e30, 1e38);

    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 20.0, 20.0, 40.0, 0.5);
    let frame_max = unsafe { canvas_prepare_frame(handle, f64::MAX, f64::MAX) };
    assert!(frame_max.draw_op_float_len > 0);
    assert!(frame_max.ink_float_len > 0);
    assert_frame_buffers_finite(&frame_max);
    canvas_pointer_up(handle, 60.0, 60.0, 50.0, 0.5);

    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_regression_ink_half_zoom_and_extreme_camera_bounds() {
    let board = CString::new("ffi-reg-cam").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    canvas_zoom(handle, 0.0, 0.0, 0.5);
    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 1e308, 1e308, 60.0, 0.5);
    let frame_ink = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
    assert_frame_buffers_finite(&frame_ink);

    canvas_reset_camera(handle);
    assert!(canvas_create_card_centered(handle, 200.0, 120.0));
    canvas_end_editing(handle);
    let zoom_in = CString::new("view.zoom_in").unwrap();
    for _ in 0..5 {
        let _ = unsafe { canvas_run_action(handle, zoom_in.as_ptr(), f64::MAX, f64::MAX) };
    }
    let _ = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
    let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
    assert!(insp["camera"]["x"].is_f64());
    assert!(insp["selection"]["box"]["left"].is_f64());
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

    let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
    let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
    assert!(!unsafe { canvas_dispatch_json(ptr::null_mut(), ptr::null()) });
    assert!(!unsafe { canvas_dispatch_json(handle, ptr::null()) });
    assert!(!unsafe { canvas_dispatch_json(handle, bad_ptr) });

    let bad_json = CString::new("{not json}").unwrap();
    assert!(!unsafe { canvas_dispatch_json(handle, bad_json.as_ptr()) });

    let dispatch_cmd = CString::new(
            r#"{"cmd":"create_node","node":{"id":"disp-card-1","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000001","kind":{"type":"card","text_key":"disp-card-1","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#,
        )
        .unwrap();
    assert!(unsafe { canvas_dispatch_json(handle, dispatch_cmd.as_ptr()) });

    let _ = unsafe { canvas_prepare_frame(handle, 800.0, 600.0) };
    let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
    assert_eq!(insp["cards"].as_array().unwrap().len(), 1);

    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_create_media_json_rejects_invalid_inputs() {
    let board = CString::new("ffi-media-bad").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
    let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
    let bad_json = CString::new("{not json}").unwrap();
    assert!(unsafe { canvas_create_media_json(handle, ptr::null()) }.is_null());
    assert!(unsafe { canvas_create_media_json(handle, bad_ptr) }.is_null());
    assert!(unsafe { canvas_create_media_json(handle, bad_json.as_ptr()) }.is_null());

    let bad_hex = "a".repeat(63);
    let bad_media = CString::new(format!(
            r#"{{"items":[{{"source":{{"kind":"image","blob":"{bad_hex}","mime":"image/png"}},"width":200,"height":150}}]}}"#
        ))
        .unwrap();
    assert!(unsafe { canvas_create_media_json(handle, bad_media.as_ptr()) }.is_null());

    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_create_media_json_single_and_pdf_column() {
    let board = CString::new("ffi-media").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let good_hex = "b".repeat(64);
    let img_spec = CString::new(format!(
            r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
        ))
        .unwrap();
    let img_ids_json =
        read_and_free_c_string(unsafe { canvas_create_media_json(handle, img_spec.as_ptr()) });
    let img_ids: Vec<String> = serde_json::from_str(&img_ids_json).unwrap();
    assert_eq!(img_ids.len(), 1);

    let pdf_hex = "c".repeat(64);
    let pdf_spec = CString::new(format!(
            r#"{{"items":[{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":0}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":1}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":2}},"width":600,"height":800,"is_locked":false}}],"screen_x":600,"screen_y":400,"gap":24}}"#
        ))
        .unwrap();
    let pdf_ids_json =
        read_and_free_c_string(unsafe { canvas_create_media_json(handle, pdf_spec.as_ptr()) });
    let pdf_ids: Vec<String> = serde_json::from_str(&pdf_ids_json).unwrap();
    assert_eq!(pdf_ids.len(), 3);

    let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
    let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
    let pdf_pages: Vec<&serde_json::Value> = insp["media"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["sha256"] == pdf_hex.as_str())
        .collect();
    assert_eq!(pdf_pages.len(), 3);
    let top0 = pdf_pages[0]["top"].as_f64().unwrap();
    let top1 = pdf_pages[1]["top"].as_f64().unwrap();
    let top2 = pdf_pages[2]["top"].as_f64().unwrap();
    assert!((top1 - (top0 + 824.0)).abs() < 0.01);
    assert!((top2 - (top1 + 824.0)).abs() < 0.01);

    assert!(canvas_undo(handle));
    let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
    let after_undo_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let after_undo: serde_json::Value = serde_json::from_str(&after_undo_json).unwrap();
    assert_eq!(after_undo["media"].as_array().unwrap().len(), 1);

    unsafe { canvas_destroy(handle) };
}

fn create_pdf_pages_for_test(
    handle: *mut CanvasHandle,
    sha_char: char,
    page_count: u32,
) -> Vec<String> {
    let hex = sha_char.to_string().repeat(64);
    let items: Vec<String> = (0..page_count)
            .map(|p| {
                format!(
                    r#"{{"source":{{"kind":"pdf_page","blob":"{hex}","page_index":{p}}},"width":600,"height":800,"is_locked":false}}"#
                )
            })
            .collect();
    let spec = CString::new(format!(
        r#"{{"items":[{}],"screen_x":600,"screen_y":400,"gap":24}}"#,
        items.join(",")
    ))
    .unwrap();
    let json = read_and_free_c_string(unsafe { canvas_create_media_json(handle, spec.as_ptr()) });
    serde_json::from_str(&json).unwrap()
}

fn draw_ink_stroke_for_test(handle: *mut CanvasHandle) {
    canvas_set_tool_mode(handle, 1);
    canvas_pointer_down(handle, 100.0, 100.0, 100.0, 0.5);
    let move_pts = [140.0, 120.0, 110.0, 0.6];
    unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
    canvas_pointer_up(handle, 180.0, 140.0, 120.0, 0.5);
}

#[test]
fn ffi_pdf_lock_then_ink_and_sequential_imports_keep_monotonic_z_order() {
    let board = CString::new("ffi-pdf-ink-z").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());
    canvas_sync_connected(handle);

    let pdf1_ids = create_pdf_pages_for_test(handle, 'a', 5);
    let pdf2_ids = create_pdf_pages_for_test(handle, 'b', 3);
    let toggle_lock = CString::new("arrange.toggle_lock").unwrap();
    assert_ne!(
        unsafe { canvas_run_action(handle, toggle_lock.as_ptr(), 1024.0, 768.0) },
        0
    );
    draw_ink_stroke_for_test(handle);

    let pdf3_ids = create_pdf_pages_for_test(handle, 'c', 2);
    assert!(canvas_create_card_centered(handle, 240.0, 140.0));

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
            "a000000z000005",
        ]
    );
    assert_eq!(
        pdf2_zs,
        vec!["a000000z000006", "a000000z000007", "a000000z000008"]
    );

    let ink_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Ink(_)))
        .expect("ink stroke must exist")
        .z_order
        .as_str();
    let card_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Card { .. }))
        .expect("card must exist")
        .z_order
        .as_str();

    assert!(pdf1_zs.iter().chain(pdf2_zs.iter()).all(|z| ink_z > *z));
    assert!(pdf3_zs.iter().all(|z| *z > ink_z && card_z > *z));

    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_alloc_monotonic_z_orders_edge_cases() {
    let seeds = [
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
    ];
    for seed in seeds {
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
        assert!(
            batch[0].as_str() > seed,
            "first z {:?} must be > seed {:?}",
            batch[0],
            seed
        );
        assert!(batch[1] > batch[0]);
        assert!(batch[2] > batch[1]);
    }
}

#[test]
fn ffi_create_media_json_handles_long_z_suffix_without_overflow() {
    assert!(parse_z_suffix("a000000z99999999999999999999").is_none());

    let board = CString::new("ffi-z-overflow").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let seed_cmd = CString::new(
            r#"{"cmd":"create_node","node":{"id":"seed-long-z","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000000z99999999999999999999","kind":{"type":"card","text_key":"seed-long-z","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#,
        )
        .unwrap();
    assert!(unsafe { canvas_dispatch_json(handle, seed_cmd.as_ptr()) });

    let good_hex = "e".repeat(64);
    let img_spec = CString::new(format!(
            r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
        ))
        .unwrap();
    let ids_ptr = unsafe { canvas_create_media_json(handle, img_spec.as_ptr()) };
    assert!(!ids_ptr.is_null());
    let ids_json = read_and_free_c_string(ids_ptr);
    let ids: Vec<String> = serde_json::from_str(&ids_json).unwrap();
    assert_eq!(ids.len(), 1);

    let nodes = &unsafe { &*handle }.engine.doc().nodes;
    let created_z = nodes.get(&NodeId(ids[0].clone())).unwrap().z_order.as_str();
    assert_eq!(created_z, "a000000z99999999999999999999z000001");

    unsafe { canvas_destroy(handle) };
}

#[test]
fn ffi_needs_redraw_and_take_preserve_across_prepare_frame() {
    assert!(!unsafe { canvas_needs_redraw(std::ptr::null()) });
    assert!(!unsafe { canvas_take_needs_redraw(std::ptr::null_mut()) });

    let board = CString::new("ffi-redraw").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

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
    let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
    let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
    unsafe {
        canvas_set_editing_section(ptr::null_mut(), ptr::null());
        canvas_set_editing_connector(ptr::null_mut(), ptr::null());
        canvas_set_media_asset_status(ptr::null_mut(), ptr::null(), false, 0, ptr::null());
    }

    let board = CString::new("ffi-m4b").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let sha = "a".repeat(64);
    let cmd = CString::new(format!(
            r#"{{"cmd":"replace_nodes","remove":[],"insert":[{{"id":"sec-1","parent":null,"bounds":{{"x":0,"y":0,"width":400,"height":300}},"rotation_rad":0,"z_order":"0a","kind":{{"type":"section","title":"S","fill":{{"l":0.6,"c":0.1,"h":200,"a":0.15}}}}}},{{"id":"m-1","parent":null,"bounds":{{"x":20,"y":20,"width":200,"height":150}},"rotation_rad":0,"z_order":"a1","kind":{{"type":"media","source":{{"kind":"pdf_page","blob":"{sha}","page_index":1}},"is_locked":false}}}}],"agent_turn":null}}"#
        ))
        .unwrap();
    assert!(unsafe { canvas_dispatch_json(handle, cmd.as_ptr()) });
    let _ = unsafe { canvas_take_needs_redraw(handle) };

    let sec_c = CString::new("sec-1").unwrap();
    let conn_c = CString::new("conn-1").unwrap();
    unsafe {
        canvas_set_editing_section(handle, bad_ptr);
        assert!(!canvas_needs_redraw(handle));
        canvas_set_editing_section(handle, sec_c.as_ptr());
        assert!(canvas_take_needs_redraw(handle));
        canvas_set_editing_section(handle, sec_c.as_ptr());
        assert!(!canvas_needs_redraw(handle));
        canvas_set_editing_connector(handle, conn_c.as_ptr());
        assert!(canvas_take_needs_redraw(handle));
    }

    let sha_c = CString::new(sha).unwrap();
    let loaded_c = CString::new("loaded").unwrap();
    let bogus_c = CString::new("unknown_status").unwrap();
    unsafe {
        canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, bad_ptr);
        canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, bogus_c.as_ptr());
        canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, loaded_c.as_ptr());
        assert!(!canvas_needs_redraw(handle));
    }

    let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
    let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
    let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
    assert_eq!(insp["sections"][0]["isEditing"], true);
    assert_eq!(insp["media"][0]["status"], "loaded");
    assert_eq!(insp["media"][0]["pageIndex"], 1);

    unsafe { canvas_destroy(handle) };
}
