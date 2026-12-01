#![expect(
    clippy::expect_used,
    reason = "FFI integration tests assert with expect"
)]

use canvas_ffi::c_abi::{
    canvas_create, canvas_destroy, canvas_dispatch_json, canvas_free_string,
    canvas_hit_test_selection_handle, canvas_pointer_down_unified, canvas_pointer_up_unified,
    canvas_resolve_double_click_at_json, canvas_run_action_with_source_json, canvas_set_read_only,
};
use core::ffi::CStr;
use std::ffi::CString;

fn take_json(ptr: *mut core::ffi::c_char) -> serde_json::Value {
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
    let create_cmd = CString::new(
        r#"{"cmd":"replace_nodes","remove":[],"insert":[{"id":"card-1","parent":null,"bounds":{"x":100,"y":100,"width":200,"height":100},"rotation_rad":0,"z_order":"a1","kind":{"type":"card","text_key":"card-1","fill":{"l":0.2,"c":0,"h":0,"a":1},"style":{"chrome":"card","sizing":"auto_height","align":"left","font":"serif","base_font_size":16}}}],"agent_turn":null}"#,
    )
    .expect("cmd");
    assert!(unsafe { canvas_dispatch_json(handle, create_cmd.as_ptr()) });

    canvas_pointer_down_unified(handle, 150.0, 150.0, 10.0, 0.5, 0, false);
    canvas_pointer_up_unified(handle, 150.0, 150.0, 20.0, 0.5);

    // Hit-test NW corner (100, 100) -> 4 (resize), interior (200, 150) -> 0 (none).
    assert_eq!(canvas_hit_test_selection_handle(handle, 100.0, 100.0), 4);
    assert_eq!(canvas_hit_test_selection_handle(handle, 200.0, 150.0), 0);

    // Double-click interior of card -> edit_card.
    let dbl = take_json(canvas_resolve_double_click_at_json(handle, 150.0, 150.0));
    assert_eq!(dbl["kind"], "edit_card");
    assert_eq!(dbl["session"]["node_id"], "card-1");

    // Toggle eraser mode via action -> prefs_changed: true.
    let toggle = CString::new("eraser.toggle_mode").expect("action");
    let outcome = take_json(unsafe {
        canvas_run_action_with_source_json(handle, toggle.as_ptr(), 1, 1280.0, 800.0)
    });
    assert_eq!(outcome["handled"], true);
    assert_eq!(outcome["prefs_changed"], true);

    // Read-only mode blocks mutating actions and returns view_only toast on shortcut.
    canvas_set_read_only(handle, true);
    let blocked = take_json(unsafe {
        canvas_run_action_with_source_json(handle, toggle.as_ptr(), 0, 1280.0, 800.0)
    });
    assert_eq!(blocked["handled"], false);
    assert_eq!(blocked["prefs_changed"], false);
    assert_eq!(blocked["toast"]["copy_id"], "toast.view_only");

    unsafe { canvas_destroy(handle) };
}
