use canvas_ffi::c_abi::{canvas_free_string, canvas_static_call_json};
use core::ffi::CStr;
use std::ffi::CString;

fn load_ffi_style_schema() -> Option<serde_json::Value> {
    let req = CString::new(r#"{"op":"style_schema"}"#).ok()?;
    let ptr = unsafe { canvas_static_call_json(req.as_ptr()) };
    if ptr.is_null() {
        return None;
    }
    let raw = unsafe { CStr::from_ptr(ptr) }.to_str().ok()?.to_owned();
    unsafe { canvas_free_string(ptr) };
    serde_json::from_str(&raw).ok()
}

#[test]
fn ffi_style_schema_json_exports_canonical_text_presets_and_bounds() {
    let schema = load_ffi_style_schema().unwrap();
    assert_eq!(schema["text_font_size_min_px"], 10.0);
    assert_eq!(schema["text_font_size_max_px"], 2048.0);
    let presets = schema["text_size_presets"].as_array().unwrap();
    assert_eq!(presets.len(), 4);
    assert_eq!(presets[0]["id"], "sm");
    assert_eq!(presets[0]["size_px"], 16.0);
    assert_eq!(presets[3]["id"], "xl");
    assert_eq!(presets[3]["size_px"], 64.0);
}

#[test]
fn ffi_style_schema_json_exports_canonical_typography_voices() {
    let schema = load_ffi_style_schema().unwrap();
    assert_eq!(schema["target_x_height"], 0.52);
    assert_eq!(schema["prose_line_height_em"], 1.4);
    assert_eq!(schema["heading_scales"].as_array().unwrap().len(), 3);
    let voices = schema["voices"].as_array().unwrap();
    assert_eq!(voices.len(), 5);
    assert_eq!(voices[0]["id"], "sans");
    assert_eq!(voices[1]["id"], "serif");
    assert_eq!(voices[1]["bold_weight"], 600);
}
