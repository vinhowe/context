use canvas_math::Vec2;
use serde::{Deserialize, Serialize};

/// Single coalesced stylus/pointer sample normalized by the thin platform adapter.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StylusSample {
    pub screen: Vec2,
    pub timestamp_ms: i64,
    pub pressure: f32,
    pub tilt_x: f32,
    pub tilt_y: f32,
    pub is_predicted: bool,
}

/// Serializable platform-agnostic input stream (powers the Flight Recorder).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case")]
pub enum InputEvent {
    PointerDown(StylusSample),
    PointerMove(Vec<StylusSample>),
    PointerUp(StylusSample),
    PointerCancel,
    Pan { delta: Vec2 },
    Zoom { screen_anchor: Vec2, factor: f64 },
}
