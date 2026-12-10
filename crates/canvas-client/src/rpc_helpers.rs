//! Helper functions for complex `CanvasClientCore::call_json` operations.

use crate::rpc_schema::OcrItemPayload;
use canvas_engine::{CanvasEngine, LinkUnfurlMeta};
use canvas_math::{Rect, Vec2};
use canvas_schema::NodeId;

pub(crate) fn create_card_centered(
    engine: &mut CanvasEngine,
    vp: Vec2,
    label: &str,
) -> Option<String> {
    let stagger = f64::from(u32::try_from(engine.doc().nodes.len() % 5).unwrap_or(0)) * 24.0;
    let center = engine
        .camera
        .screen_to_world(Vec2::new(vp.x * 0.5, vp.y * 0.5));
    let bounds = Rect::new(
        center.x - 150.0 + stagger,
        center.y - 75.0 + stagger,
        300.0,
        150.0,
    );
    engine.create_card(bounds, label).ok().map(|id| {
        engine.selection.clear();
        engine.selection.insert(id.clone());
        let _ = engine.begin_editing_node(&id);
        id.0
    })
}

pub(crate) fn apply_single_ink_ocr(engine: &mut CanvasEngine, payload_json: &str) -> bool {
    serde_json::from_str::<OcrItemPayload>(payload_json)
        .ok()
        .and_then(OcrItemPayload::into_entry)
        .is_some_and(|(id, res)| engine.apply_ink_ocr(&id, res))
}

pub(crate) fn apply_ink_ocr_batch(engine: &mut CanvasEngine, payload_json: &str) -> usize {
    let batch: Vec<_> = serde_json::from_str::<Vec<serde_json::Value>>(payload_json)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            serde_json::from_value::<OcrItemPayload>(v)
                .ok()?
                .into_entry()
        })
        .collect();
    if batch.is_empty() {
        0
    } else {
        engine.apply_ink_ocr_batch(batch)
    }
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct LinkUnfurlMetaArgs {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub favicon_blob: Option<String>,
    #[serde(default)]
    pub favicon_mime: Option<String>,
    #[serde(default)]
    pub thumbnail_blob: Option<String>,
    #[serde(default)]
    pub thumbnail_mime: Option<String>,
    #[serde(default)]
    pub size: Option<canvas_schema::LinkUnfurlSize>,
}

impl From<LinkUnfurlMetaArgs> for LinkUnfurlMeta {
    fn from(a: LinkUnfurlMetaArgs) -> Self {
        Self {
            title: a.title,
            description: a.description,
            provider: a.provider,
            favicon_blob: a.favicon_blob,
            favicon_mime: a.favicon_mime,
            thumbnail_blob: a.thumbnail_blob,
            thumbnail_mime: a.thumbnail_mime,
            size: a.size,
        }
    }
}

pub(crate) fn create_link_unfurl_rpc(
    engine: &mut CanvasEngine,
    url: &str,
    screen_xy: (Option<f64>, Option<f64>),
    meta: LinkUnfurlMetaArgs,
) -> Option<String> {
    let pos = screen_xy.0.zip(screen_xy.1).map(|(x, y)| Vec2::new(x, y));
    engine
        .create_link_unfurl(url, pos, meta.into())
        .map(|id| id.0)
}

pub(crate) fn update_link_unfurl_rpc(
    engine: &mut CanvasEngine,
    node_id: String,
    meta: LinkUnfurlMetaArgs,
) -> bool {
    engine.update_link_unfurl(&NodeId(node_id), meta.into())
}
