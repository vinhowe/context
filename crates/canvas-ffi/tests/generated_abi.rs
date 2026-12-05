use canvas_ffi::c_abi::{
    canvas_free_bytes, canvas_free_string, canvas_inject_png_cicp_chunk, canvas_static_call_json,
    canvas_toolbar3d_step_and_pack,
};
use core::ffi::CStr;
use core::ptr;
use std::ffi::CString;

fn minimal_png() -> Vec<u8> {
    let mut png = Vec::with_capacity(8 + 25 + 12);
    png.extend_from_slice(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    png.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
    png.extend_from_slice(&[0; 17]);
    png.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0, 0, 0, 0]);
    png
}

#[test]
fn inject_png_cicp_handles_null_out_len_empty_and_roundtrip() {
    let png = minimal_png();
    // Null out_len must return null instead of leaking an unfreeable buffer.
    let leaked =
        unsafe { canvas_inject_png_cicp_chunk(png.as_ptr(), png.len(), 12, 16, ptr::null_mut()) };
    assert!(leaked.is_null());

    // Empty/null input sets out_len = 0 and returns null.
    let mut out_len = 999_usize;
    let empty = unsafe { canvas_inject_png_cicp_chunk(ptr::null(), 0, 12, 16, &raw mut out_len) };
    assert!(empty.is_null());
    assert_eq!(out_len, 0);

    // Valid PNG returns +16 bytes and frees cleanly via canvas_free_bytes.
    let ptr =
        unsafe { canvas_inject_png_cicp_chunk(png.as_ptr(), png.len(), 12, 16, &raw mut out_len) };
    assert!(!ptr.is_null());
    assert_eq!(out_len, png.len() + 16);
    unsafe { canvas_free_bytes(ptr, out_len) };
}

#[test]
fn static_abi_null_guards_hold() {
    let null_ptr = unsafe { canvas_static_call_json(ptr::null()) };
    assert!(!null_ptr.is_null());
    assert_eq!(
        unsafe { CStr::from_ptr(null_ptr) }.to_str().unwrap(),
        "null"
    );
    unsafe { canvas_free_string(null_ptr) };

    let good = CString::new(
        r#"{"op":"is_safe_widget_snapshot_url","url":"data:image/png;base64,iVBORw0KGgo="}"#,
    )
    .unwrap();
    let ok_ptr = unsafe { canvas_static_call_json(good.as_ptr()) };
    assert_eq!(unsafe { CStr::from_ptr(ok_ptr) }.to_str().unwrap(), "true");
    unsafe { canvas_free_string(ok_ptr) };

    let mut spring = [0.0_f32; 21];
    let slot = [0.0_f32; 10];
    let ptr_in = [0.0_f32; 9];
    let mut out = [0.0_f32; 24];
    assert!(!unsafe {
        canvas_toolbar3d_step_and_pack(
            ptr::null_mut(),
            slot.as_ptr(),
            ptr_in.as_ptr(),
            1.0 / 60.0,
            out.as_mut_ptr(),
        )
    });
    let _ = unsafe {
        canvas_toolbar3d_step_and_pack(
            spring.as_mut_ptr(),
            slot.as_ptr(),
            ptr_in.as_ptr(),
            f32::NAN,
            out.as_mut_ptr(),
        )
    };
    assert!(out.iter().all(|v| v.is_finite()));
}
