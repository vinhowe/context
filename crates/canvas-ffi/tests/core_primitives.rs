#![expect(
    clippy::expect_used,
    reason = "FFI integration tests assert with expect"
)]

use canvas_ffi::c_abi::{
    CanvasHandle, canvas_call_json, canvas_create, canvas_destroy, canvas_free_string,
    canvas_pointer_down_unified, canvas_pointer_up_unified,
};
use core::ffi::CStr;
use std::ffi::CString;

fn call_json(handle: *mut CanvasHandle, req: &serde_json::Value) -> serde_json::Value {
    let c = CString::new(req.to_string()).expect("cstring");
    let ptr = unsafe { canvas_call_json(handle, c.as_ptr()) };
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_str()
        .expect("valid UTF-8")
        .to_owned();
    unsafe { canvas_free_string(ptr) };
    serde_json::from_str(&text).expect("valid JSON")
}

#[test]
fn ffi_exposes_read_only_prefs_changed_handle_hit_and_double_click() {
    let board = CString::new("ffi-core-primitives").expect("cstring");
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    // Create a card at (100, 100, 200, 100) and select it.
    let create_cmd = r#"{"cmd":"replace_nodes","remove":[],"insert":[{"id":"card-1","parent":null,"bounds":{"x":100,"y":100,"width":200,"height":100},"rotation_rad":0,"z_order":"a1","kind":{"type":"card","text_key":"card-1","fill":{"l":0.2,"c":0,"h":0,"a":1},"style":{"chrome":"card","sizing":"auto_height","align":"left","font":"serif","base_font_size":16}}}],"agent_turn":null}"#;
    assert_eq!(
        call_json(
            handle,
            &serde_json::json!({"op":"dispatch","command_json":create_cmd})
        ),
        serde_json::json!(true)
    );

    canvas_pointer_down_unified(handle, 150.0, 150.0, 10.0, 0.5, 0, false);
    canvas_pointer_up_unified(handle, 150.0, 150.0, 20.0, 0.5);

    // Hit-test NW corner (100, 100) -> non-null handle, interior (200, 150) -> null.
    assert!(
        call_json(
            handle,
            &serde_json::json!({"op":"hit_test_selection_handle","screen_x":100.0,"screen_y":100.0})
        )
        .is_string()
    );
    assert!(
        call_json(
            handle,
            &serde_json::json!({"op":"hit_test_selection_handle","screen_x":200.0,"screen_y":150.0})
        )
        .is_null()
    );

    // Double-click interior of card -> edit_card.
    let dbl = call_json(
        handle,
        &serde_json::json!({"op":"resolve_double_click_at","screen_x":150.0,"screen_y":150.0}),
    );
    assert_eq!(dbl["kind"], "edit_card");
    assert_eq!(dbl["session"]["node_id"], "card-1");

    // Toggle eraser mode via action -> prefs_changed: true.
    let outcome = call_json(
        handle,
        &serde_json::json!({"op":"run_action_with_source","action_id":"eraser.toggle_mode","source":1,"viewport_w":1280.0,"viewport_h":800.0}),
    );
    assert_eq!(outcome["handled"], true);
    assert_eq!(outcome["prefs_changed"], true);

    // Read-only mode blocks mutating actions and returns view_only toast on shortcut.
    call_json(
        handle,
        &serde_json::json!({"op":"set_read_only","read_only":true}),
    );
    let blocked = call_json(
        handle,
        &serde_json::json!({"op":"run_action_with_source","action_id":"eraser.toggle_mode","source":0,"viewport_w":1280.0,"viewport_h":800.0}),
    );
    assert_eq!(blocked["handled"], false);
    assert_eq!(blocked["prefs_changed"], false);
    assert_eq!(blocked["toast"]["copy_id"], "toast.view_only");

    unsafe { canvas_destroy(handle) };
}
