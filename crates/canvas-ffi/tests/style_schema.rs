use canvas_ffi::c_abi::{canvas_free_string, canvas_style_schema_json};
use core::ffi::CStr;

#[test]
fn ffi_style_schema_json_exports_canonical_text_presets_and_bounds() {
    let ptr = canvas_style_schema_json();
    assert!(!ptr.is_null());
    let raw = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
    unsafe { canvas_free_string(ptr) };

    let schema: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(schema["text_font_size_min_px"], 10.0);
    assert_eq!(schema["text_font_size_max_px"], 128.0);
    let presets = schema["text_size_presets"].as_array().unwrap();
    assert_eq!(presets.len(), 4);
    assert_eq!(presets[0]["id"], "sm");
    assert_eq!(presets[0]["size_px"], 16.0);
    assert_eq!(presets[3]["id"], "xl");
    assert_eq!(presets[3]["size_px"], 64.0);
}
