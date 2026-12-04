use canvas_ffi::c_abi::{
    canvas_create, canvas_create_widget_json, canvas_destroy, canvas_free_string,
    canvas_set_editing_widget, canvas_set_widget_title, canvas_visible_widgets_json,
};
use std::ffi::{CStr, CString};
use std::ptr;

#[test]
fn ffi_widget_title_editing_round_trip() {
    let board = CString::new("ffi-widget-title").unwrap();
    let handle = unsafe { canvas_create(board.as_ptr()) };
    assert!(!handle.is_null());

    let spec = CString::new(
        r#"{"bundle_id":"ai.calc","title":"Initial","html":"<div>ok</div>","state_json":"{}"}"#,
    )
    .unwrap();
    let wid_ptr = unsafe { canvas_create_widget_json(handle, spec.as_ptr()) };
    assert!(!wid_ptr.is_null());
    let wid = unsafe { CStr::from_ptr(wid_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(wid_ptr) };

    let wid_c = CString::new(wid).unwrap();
    let renamed = CString::new("Scientific Calc").unwrap();
    unsafe { canvas_set_editing_widget(handle, wid_c.as_ptr()) };
    assert!(unsafe { canvas_set_widget_title(handle, wid_c.as_ptr(), renamed.as_ptr()) });
    unsafe { canvas_set_editing_widget(handle, ptr::null()) };

    let vis_ptr = canvas_visible_widgets_json(handle, 1280.0, 800.0);
    assert!(!vis_ptr.is_null());
    let vis_json = unsafe { CStr::from_ptr(vis_ptr) }
        .to_str()
        .unwrap()
        .to_owned();
    unsafe { canvas_free_string(vis_ptr) };
    assert!(vis_json.contains("Scientific Calc"));

    assert!(!unsafe { canvas_set_widget_title(handle, ptr::null(), renamed.as_ptr()) });
    assert!(!unsafe { canvas_set_widget_title(handle, wid_c.as_ptr(), ptr::null()) });

    unsafe { canvas_destroy(handle) };
}
