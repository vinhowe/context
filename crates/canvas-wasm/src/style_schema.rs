use wasm_bindgen::prelude::*;

/// Return canonical style metadata (`text_font_size_min_px`, `text_font_size_max_px`,
/// `text_size_presets`) exported once from Rust for Web runtime hydration.
#[wasm_bindgen(js_name = styleSchemaJson)]
#[must_use]
pub fn style_schema_json() -> String {
    canvas_engine::style_schema_json()
}
