#[path = "style_schema.rs"]
pub mod style_schema;

use crate::WasmCanvas;
use canvas_engine::WidgetCreateSpec;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::NodeId;
use std::panic::{AssertUnwindSafe, catch_unwind};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl WasmCanvas {
    /// Resize a single unlocked node's world bounds via undoable `Command::UpdateNodes`.
    #[wasm_bindgen(js_name = resizeNode)]
    pub fn resize_node(&mut self, node_id: &str, width: f64, height: f64) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .resize_node(&NodeId(node_id.to_owned()), width, height)
        }))
        .unwrap_or(false)
    }

    /// Explicitly pause or resume a live widget. Returns `true` if the pause state changed.
    #[wasm_bindgen(js_name = setWidgetPaused)]
    pub fn set_widget_paused(&mut self, node_id: &str, paused: bool) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .set_widget_paused(&NodeId(node_id.to_owned()), paused)
        }))
        .unwrap_or(false)
    }

    /// Toggle a live widget's manual pause state and return the resulting `is_paused` value.
    #[wasm_bindgen(js_name = toggleWidgetPaused)]
    pub fn toggle_widget_paused(&mut self, node_id: &str) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .toggle_widget_paused(&NodeId(node_id.to_owned()))
        }))
        .unwrap_or(false)
    }

    /// Set or clear a Widget's custom header title atomically (empty string reverts to auto label).
    #[wasm_bindgen(js_name = setWidgetTitle)]
    pub fn set_widget_title(&mut self, node_id: &str, title: &str) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .set_widget_title(&NodeId(node_id.to_owned()), title)
        }))
        .unwrap_or(false)
    }

    /// Record whether a Widget header title is currently being edited inline in the host shell.
    #[wasm_bindgen(js_name = setEditingWidget)]
    pub fn set_editing_widget(&mut self, node_id: Option<String>) {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            self.engine.set_editing_widget(node_id.map(NodeId));
        }));
    }

    /// Fetch non-empty raw HTML for a single widget `node_id` lazily on sandbox mount/reload.
    #[wasm_bindgen(js_name = widgetHtml)]
    pub fn widget_html(&self, node_id: &str) -> Option<String> {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine.widget_html(node_id).map(str::to_owned)
        }))
        .unwrap_or(None)
    }

    /// Fetch raw `data_url` for a single frame image asset `texture_id` lazily on cold texture miss.
    #[wasm_bindgen(js_name = imageAssetDataUrl)]
    pub fn image_asset_data_url(&self, texture_id: u32) -> Option<String> {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .image_asset_data_url(texture_id)
                .map(str::to_owned)
        }))
        .unwrap_or(None)
    }
}

pub(crate) fn parse_widget_create_spec(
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
