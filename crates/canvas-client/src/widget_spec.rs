//! Unified JSON widget creation spec parser shared by FFI and WASM.

use canvas_engine::WidgetCreateSpec;
use canvas_math::{Camera, Rect, Vec2};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(untagged)]
enum StateJsonArg {
    Str(String),
    Json(serde_json::Value),
}

impl Default for StateJsonArg {
    fn default() -> Self {
        Self::Str("{}".to_owned())
    }
}

#[derive(Deserialize)]
struct RawWidgetSpec {
    bundle_id: String,
    title: Option<String>,
    html: Option<String>,
    summary: Option<String>,
    #[serde(default)]
    state_json: StateJsonArg,
    bounds: Option<Rect>,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
}

/// Parse a JSON widget creation payload (`{ bundle_id, title?, html?, state_json?, summary?, bounds? }`).
///
/// # Errors
/// Returns a descriptive error string when JSON is malformed or `bundle_id` / `bounds` are invalid.
pub fn parse_widget_create_spec(
    spec_json: &str,
    viewport: Vec2,
    camera: Camera,
) -> Result<(Rect, WidgetCreateSpec), String> {
    let raw: RawWidgetSpec =
        serde_json::from_str(spec_json).map_err(|e| format!("invalid widget spec JSON: {e}"))?;
    if raw.bundle_id.trim().is_empty() {
        return Err("missing `bundle_id`".to_owned());
    }
    let state_json = match raw.state_json {
        StateJsonArg::Str(s) => s,
        StateJsonArg::Json(v) => v.to_string(),
    };
    let bounds = if let Some(rect) = raw.bounds {
        rect
    } else {
        let width = raw.width.unwrap_or(320.0);
        let height = raw.height.unwrap_or(220.0);
        if let (Some(x), Some(y)) = (raw.x, raw.y) {
            Rect::new(x, y, width, height)
        } else {
            let center = camera.screen_to_world(Vec2::new(viewport.x * 0.5, viewport.y * 0.5));
            Rect::new(
                center.x - width * 0.5,
                center.y - height * 0.5,
                width,
                height,
            )
        }
    };
    Ok((
        bounds,
        WidgetCreateSpec {
            bundle_id: raw.bundle_id,
            title: raw.title,
            html: raw.html,
            state_json,
            summary: raw.summary,
        },
    ))
}
