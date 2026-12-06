#![expect(clippy::unwrap_used, reason = "FFI integration test")]

use canvas_ffi::c_abi::{canvas_call_json, canvas_create, canvas_destroy, canvas_free_string};
use std::ffi::{CStr, CString};

fn call_json(handle: *mut canvas_ffi::c_abi::CanvasHandle, req: &serde_json::Value) -> String {
    let c = CString::new(req.to_string()).unwrap();
    let ptr = unsafe { canvas_call_json(handle, c.as_ptr()) };
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
    unsafe { canvas_free_string(ptr) };
    text
}

#[test]
fn ffi_widget_title_editing_round_trip() {
    let board = CString::new("ffi-widget-title").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let spec =
        r#"{"bundle_id":"ai.calc","title":"Initial","html":"<div>ok</div>","state_json":"{}"}"#;
    let wid: String = serde_json::from_str(&call_json(
        handle,
        &serde_json::json!({"op":"create_widget","spec_json":spec}),
    ))
    .unwrap();

    call_json(
        handle,
        &serde_json::json!({"op":"set_editing_widget","node_id":wid}),
    );
    assert_eq!(
        call_json(
            handle,
            &serde_json::json!({"op":"set_widget_title","node_id":wid,"title":"Scientific Calc"})
        ),
        "true"
    );
    call_json(
        handle,
        &serde_json::json!({"op":"set_editing_widget","node_id":null}),
    );

    let vis_json = call_json(
        handle,
        &serde_json::json!({"op":"visible_widgets","viewport_w":1280.0,"viewport_h":800.0}),
    );
    assert!(vis_json.contains("Scientific Calc"));
    unsafe { canvas_destroy(handle) };
}
