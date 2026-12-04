//! Unified JSON widget creation spec parser shared by FFI and WASM.

use canvas_engine::WidgetCreateSpec;
use canvas_math::{Camera, Rect, Vec2};

/// Parse a JSON widget creation payload (`{ bundle_id, title?, html?, state_json?, summary?, bounds? }`).
///
/// # Errors
/// Returns a descriptive error string when JSON is malformed or `bundle_id` / `bounds` are invalid.
pub fn parse_widget_create_spec(
    spec_json: &str,
    viewport: Vec2,
    camera: Camera,
) -> Result<(Rect, WidgetCreateSpec), String> {
    let val: serde_json::Value =
        serde_json::from_str(spec_json).map_err(|e| format!("invalid widget spec JSON: {e}"))?;
    let bundle_id = val
        .get("bundle_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `bundle_id`".to_owned())?
        .to_owned();
    let title = val
        .get("title")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let html = val
        .get("html")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let summary = val
        .get("summary")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let state_json = match val.get("state_json") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => "{}".to_owned(),
    };
    let bounds = resolve_widget_bounds(&val, viewport, camera)?;
    Ok((
        bounds,
        WidgetCreateSpec {
            bundle_id,
            title,
            html,
            state_json,
            summary,
        },
    ))
}

fn resolve_widget_bounds(
    val: &serde_json::Value,
    viewport: Vec2,
    camera: Camera,
) -> Result<Rect, String> {
    if let Some(b) = val.get("bounds") {
        return serde_json::from_value::<Rect>(b.clone())
            .map_err(|e| format!("invalid widget bounds: {e}"));
    }
    let width = val
        .get("width")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(320.0);
    let height = val
        .get("height")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(220.0);
    if let (Some(x), Some(y)) = (
        val.get("x").and_then(serde_json::Value::as_f64),
        val.get("y").and_then(serde_json::Value::as_f64),
    ) {
        return Ok(Rect::new(x, y, width, height));
    }
    let center = camera.screen_to_world(Vec2::new(viewport.x * 0.5, viewport.y * 0.5));
    Ok(Rect::new(
        center.x - width * 0.5,
        center.y - height * 0.5,
        width,
        height,
    ))
}
