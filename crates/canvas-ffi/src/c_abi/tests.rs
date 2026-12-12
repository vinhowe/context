use super::*;
use core::ffi::c_char;
use core::ptr;
use std::ffi::{CStr, CString};

fn read_and_free_c_string(ptr: *mut c_char) -> String {
    assert!(!ptr.is_null());
    let text = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
    unsafe { canvas_free_string(ptr) };
    text
}

fn ffi_call(handle: *mut CanvasHandle, req: &serde_json::Value) -> serde_json::Value {
    let c = CString::new(req.to_string()).unwrap();
    let raw = read_and_free_c_string(unsafe { canvas_call_json(handle, c.as_ptr()) });
    serde_json::from_str(&raw).unwrap()
}

#[test]
fn ffi_null_pointer_and_invalid_utf8_guard() {
    unsafe { canvas_destroy(ptr::null_mut()) };
    unsafe { canvas_free_string(ptr::null_mut()) };
    canvas_set_dpr(ptr::null_mut(), 3.0);
    assert_eq!(canvas_semantic_hash(ptr::null_mut()), 0);
    let empty_frame = unsafe { canvas_prepare_frame(ptr::null_mut(), 800.0, 600.0) };
    assert!(empty_frame.rect_ptr.is_null());
    assert_eq!(empty_frame.node_count, 0);
    assert_eq!(
        read_and_free_c_string(unsafe { canvas_call_json(ptr::null_mut(), ptr::null()) }),
        "null"
    );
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
    assert!(frame.active_color_r.is_finite() && frame.active_color_a.is_finite());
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
fn generated_frame_abi_structs_have_valid_empty_defaults() {
    let frame = CanvasFrameView::empty();
    assert_eq!(frame.zoom.to_bits(), 1.0_f64.to_bits());
    assert_eq!(frame.active_pen_width.to_bits(), 4.0_f32.to_bits());
    assert_eq!(frame.active_eraser_radius.to_bits(), 16.0_f32.to_bits());
    assert_eq!(frame.active_color_a.to_bits(), 1.0_f32.to_bits());
    assert!(frame.rect_ptr.is_null() && frame.rect_float_len == 0);
    assert!(frame.tile_composite_ptr.is_null() && frame.pending_tile_bake_count == 0);

    let tile = CanvasTileBakeView::empty();
    assert!(!tile.valid);
    assert_eq!(tile.zoom.to_bits(), 1.0_f32.to_bits());
    assert_eq!(tile.dpr.to_bits(), 1.0_f32.to_bits());
    assert!(tile.rect_ptr.is_null() && tile.tile_composite_ptr.is_null());
}
