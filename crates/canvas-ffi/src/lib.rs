//! Thin FFI boundary for the iPad Swift/Metal shell (`apps/canvas-ipad`).
//! Exposes a zero-copy C-ABI (`include/canvas_ffi.h`) with outer `catch_unwind` containment.

pub mod c_abi;

use canvas_engine::CanvasEngine;
use canvas_math::Vec2;
use canvas_schema::{BoardId, Command, InputEvent};
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Rust-side session handle with outer-boundary panic containment.
#[derive(Debug)]
pub struct FfiCanvasSession {
    engine: CanvasEngine,
}

impl FfiCanvasSession {
    #[must_use]
    pub fn new(board_id: String) -> Self {
        Self {
            engine: CanvasEngine::new(BoardId(board_id)),
        }
    }

    /// Dispatch a JSON command safely across the FFI boundary.
    ///
    /// # Errors
    /// Returns an error string if parsing fails, the command is rejected, or a panic is contained.
    pub fn dispatch_json(&mut self, command_json: &str) -> Result<(), String> {
        catch_unwind(AssertUnwindSafe(|| {
            let cmd: Command =
                serde_json::from_str(command_json).map_err(|e| format!("invalid json: {e}"))?;
            self.engine
                .dispatch(&cmd)
                .map_err(|rej| format!("rejected: {rej:?}"))
        }))
        .unwrap_or_else(|_| Err("internal engine panic contained".to_owned()))
    }

    /// Feed a serialized input event into the engine.
    ///
    /// # Errors
    /// Returns an error string if JSON parsing fails or a panic is contained.
    pub fn handle_input_json(&mut self, event_json: &str) -> Result<(), String> {
        catch_unwind(AssertUnwindSafe(|| {
            let ev: InputEvent =
                serde_json::from_str(event_json).map_err(|e| format!("invalid json: {e}"))?;
            self.engine.handle_input(&ev);
            Ok(())
        }))
        .unwrap_or_else(|_| Err("internal engine panic contained".to_owned()))
    }

    #[must_use]
    pub fn visible_rect_count(&mut self, viewport_w: f64, viewport_h: f64) -> usize {
        self.engine
            .prepare_frame(Vec2::new(viewport_w, viewport_h))
            .rect_count()
    }
}
