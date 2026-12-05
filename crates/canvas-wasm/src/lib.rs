//! Paper-thin generated `wasm-bindgen` shell over `canvas-client` for `apps/canvas-web`.
//! All shared client logic lives in `crates/canvas-client`; all bindings are generated from
//! `crates/canvas-client/bindings.json`.

mod generated;
mod macros;

pub use generated::*;

use canvas_client::CanvasClientCore;
#[cfg(test)]
use canvas_math::{Rect, Vec2};
use wasm_bindgen::prelude::*;

/// Browser-owned handle to a headless Rust `CanvasClientCore`.
#[wasm_bindgen]
#[derive(Debug)]
pub struct WasmCanvas {
    pub(crate) core: CanvasClientCore,
}

impl core::ops::Deref for WasmCanvas {
    type Target = CanvasClientCore;

    fn deref(&self) -> &Self::Target {
        &self.core
    }
}

impl core::ops::DerefMut for WasmCanvas {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.core
    }
}

#[wasm_bindgen]
impl WasmCanvas {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(board_id: String) -> Self {
        Self {
            core: CanvasClientCore::new(board_id),
        }
    }
}

/// Zero-allocation 120Hz 3D toolbar spring step & 24-float GPU instance packer.
#[wasm_bindgen(js_name = toolbar3dStepAndPack)]
pub fn toolbar3d_step_and_pack(
    spring_21: &mut [f32],
    slot_10: &[f32],
    ptr_9: &[f32],
    dt: f32,
    out_24: &mut [f32],
) -> bool {
    let (Ok(spring), Ok(slot), Ok(ptr), Ok(out)) = (
        <&mut [f32; 21]>::try_from(spring_21),
        <&[f32; 10]>::try_from(slot_10),
        <&[f32; 9]>::try_from(ptr_9),
        <&mut [f32; 24]>::try_from(out_24),
    ) else {
        return false;
    };
    canvas_client::step_and_pack_toolbar_icon_flat(spring, slot, ptr, dt, out)
}

/// Zero-allocation 120Hz 3D Context logo spring step & 24-float GPU instance packer.
#[wasm_bindgen(js_name = logo3dStepAndPack)]
pub fn logo3d_step_and_pack(
    spring_18: &mut [f32],
    input_12: &[f32],
    dt: f32,
    out_24: &mut [f32],
) -> bool {
    let (Ok(spring), Ok(input), Ok(out)) = (
        <&mut [f32; 18]>::try_from(spring_18),
        <&[f32; 12]>::try_from(input_12),
        <&mut [f32; 24]>::try_from(out_24),
    ) else {
        return false;
    };
    canvas_client::step_and_pack_logo_3d_flat(spring, input, dt, out)
}

#[cfg(test)]
impl WasmCanvas {
    pub(crate) fn create_widget_inner(&mut self, spec_json: &str) -> Result<String, String> {
        self.core.create_widget_json(spec_json)
    }
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
