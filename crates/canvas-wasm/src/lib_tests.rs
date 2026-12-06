use super::*;

#[test]
fn wasm_gpu_abi_buffer_counts_and_epochs() {
    let mut wasm = WasmCanvas::new("wasm-abi".to_owned());
    wasm.prepare_frame(1440.0, 900.0);
    assert_eq!(wasm.glyph_float_count(), 0);
    assert_eq!(wasm.slug_curve_float_count(), 0);
    assert_eq!(wasm.slug_band_u32_count(), 0);
    assert_eq!(wasm.slug_epoch(), 0);
    assert_eq!(wasm.image_quad_float_count(), 0);
    assert_eq!(wasm.image_assets_epoch(), 0);
    assert_eq!(wasm.call_json(r#"{"op":"image_assets"}"#).unwrap(), "[]");
}

#[test]
fn wasm_needs_redraw_and_font_generation_hooks() {
    let mut wasm = WasmCanvas::new("wasm-redraw".to_owned());
    assert_eq!(wasm.font_generation(), 0);
    let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    let bytes = std::fs::read(&font_path).expect("bundled dm-sans font must exist");
    assert!(wasm.register_font("dm-sans-latin-wght-normal", &bytes));
    assert!(wasm.font_generation() >= 1);
    assert!(wasm.needs_redraw());
    wasm.prepare_frame(1440.0, 900.0);
    assert!(wasm.needs_redraw());
    assert!(wasm.take_needs_redraw());
    assert!(!wasm.needs_redraw());
}

#[test]
fn wasm_gpu_abi_ptrs_and_inspect_viewport_export() {
    let mut wasm = WasmCanvas::new("wasm-inspect".to_owned());
    wasm.set_dpr(2.0);
    wasm.prepare_frame(1440.0, 900.0);
    let ptrs = [
        wasm.glyph_data_ptr(),
        wasm.slug_curve_data_ptr(),
        wasm.slug_band_data_ptr(),
        wasm.image_quad_data_ptr(),
    ];
    assert!(ptrs.iter().all(|&p| p != 0));

    let inspected: serde_json::Value =
        serde_json::from_str(&wasm.call_json(r#"{"op":"inspect_viewport"}"#).unwrap()).unwrap();
    assert_eq!(inspected["viewport"]["width"], 1440.0);
    assert_eq!(inspected["viewport"]["height"], 900.0);
    assert_eq!(inspected["viewport"]["dpr"], 2.0);
    assert_eq!(inspected["fontGeneration"], 0);
}
