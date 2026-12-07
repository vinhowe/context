//! `LinkUnfurl` creation, hydration, and semantic description on `CanvasEngine`.

use crate::CanvasEngine;
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BlobHash, Command, Node, NodeId, NodeKind, is_valid_http_link_url, is_valid_media_mime,
};
use std::collections::BTreeMap;

const DEFAULT_UNFURL_WIDTH: f64 = 320.0;
const DEFAULT_UNFURL_HEIGHT: f64 = 112.0;
const UNFURL_WITH_THUMB_HEIGHT: f64 = 248.0;

/// Metadata fields used to create or hydrate a `NodeKind::LinkUnfurl` card.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LinkUnfurlMeta {
    pub title: Option<String>,
    pub description: Option<String>,
    pub provider: Option<String>,
    pub favicon_blob: Option<String>,
    pub favicon_mime: Option<String>,
    pub thumbnail_blob: Option<String>,
    pub thumbnail_mime: Option<String>,
}

fn sanitize_blob_pair(
    sha: Option<String>,
    mime: Option<String>,
) -> (Option<BlobHash>, Option<String>) {
    let Some(raw_sha) = sha else {
        return (None, None);
    };
    let blob = BlobHash(raw_sha.trim().to_ascii_lowercase());
    let Some(m) = mime.map(|s| s.trim().to_owned()) else {
        return (None, None);
    };
    if blob.is_valid() && is_valid_media_mime(&m) && m.starts_with("image/") {
        (Some(blob), Some(m))
    } else {
        (None, None)
    }
}

fn clean_opt_text(raw: Option<String>, max_chars: usize) -> Option<String> {
    let s = raw?;
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    Some(t.chars().take(max_chars).collect())
}

impl CanvasEngine {
    /// Create a `FigJam`-style `LinkUnfurl` card centered at `screen_pos` (or viewport center) and select it.
    pub fn create_link_unfurl(
        &mut self,
        url: &str,
        screen_pos: Option<Vec2>,
        meta: LinkUnfurlMeta,
    ) -> Option<NodeId> {
        let trimmed = url.trim();
        if !is_valid_http_link_url(trimmed) {
            return None;
        }
        let (favicon_blob, favicon_mime) = sanitize_blob_pair(meta.favicon_blob, meta.favicon_mime);
        let (thumbnail_blob, thumbnail_mime) =
            sanitize_blob_pair(meta.thumbnail_blob, meta.thumbnail_mime);
        let height = if thumbnail_blob.is_some() {
            UNFURL_WITH_THUMB_HEIGHT
        } else {
            DEFAULT_UNFURL_HEIGHT
        };
        let screen = screen_pos
            .filter(|p| p.is_finite())
            .unwrap_or_else(|| Vec2::new(self.viewport.x * 0.5, self.viewport.y * 0.5));
        let center = self.camera.screen_to_world(screen);
        let bounds = Rect::new(
            center.x - DEFAULT_UNFURL_WIDTH * 0.5,
            center.y - height * 0.5,
            DEFAULT_UNFURL_WIDTH,
            height,
        );
        let id = self.alloc_node_id("link");
        let z_order = self.alloc_foreground_z_order();
        let node = Node {
            id: id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order,
            kind: NodeKind::LinkUnfurl {
                url: trimmed.to_owned(),
                title: clean_opt_text(meta.title, 180),
                description: clean_opt_text(meta.description, 320),
                provider: clean_opt_text(meta.provider, 80),
                favicon_blob,
                favicon_mime,
                thumbnail_blob,
                thumbnail_mime,
            },
            extra: BTreeMap::new(),
        };
        self.dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })
        .ok()?;
        self.selection.clear();
        self.selection.insert(id.clone());
        Some(id)
    }

    /// Hydrate metadata/blobs on an existing `LinkUnfurl` node (expands height if a thumbnail arrived).
    pub fn update_link_unfurl(&mut self, node_id: &NodeId, meta: LinkUnfurlMeta) -> bool {
        let Some(mut updated) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::LinkUnfurl {
            url,
            title,
            description,
            provider,
            favicon_blob,
            favicon_mime,
            thumbnail_blob,
            thumbnail_mime,
        } = updated.kind
        else {
            return false;
        };
        let (new_fav_blob, new_fav_mime) = sanitize_blob_pair(meta.favicon_blob, meta.favicon_mime);
        let (new_thumb_blob, new_thumb_mime) =
            sanitize_blob_pair(meta.thumbnail_blob, meta.thumbnail_mime);
        let had_thumb = thumbnail_blob.is_some();
        let next_thumb_blob = new_thumb_blob.or(thumbnail_blob);
        let next_thumb_mime = next_thumb_blob
            .is_some()
            .then(|| new_thumb_mime.or(thumbnail_mime))
            .flatten();
        let next_fav_blob = new_fav_blob.or(favicon_blob);
        let next_fav_mime = next_fav_blob
            .is_some()
            .then(|| new_fav_mime.or(favicon_mime))
            .flatten();
        if !had_thumb && next_thumb_blob.is_some() && updated.bounds.height < 180.0 {
            updated.bounds.height = UNFURL_WITH_THUMB_HEIGHT;
        }
        updated.kind = NodeKind::LinkUnfurl {
            url,
            title: clean_opt_text(meta.title, 180).or(title),
            description: clean_opt_text(meta.description, 320).or(description),
            provider: clean_opt_text(meta.provider, 80).or(provider),
            favicon_blob: next_fav_blob,
            favicon_mime: next_fav_mime,
            thumbnail_blob: next_thumb_blob,
            thumbnail_mime: next_thumb_mime,
        };
        self.dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: vec![updated],
            agent_turn: None,
        })
        .is_ok()
    }
}

/// Canonical Semantic Tree & FTS5 search label for a `NodeKind::LinkUnfurl` card.
#[must_use]
pub(crate) fn describe_link_unfurl_label(
    url: &str,
    title: Option<&str>,
    description: Option<&str>,
    provider: Option<&str>,
) -> String {
    let mut parts = Vec::new();
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(t);
    }
    if let Some(d) = description.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(d);
    }
    if let Some(p) = provider.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(p);
    }
    parts.push(url);
    format!("Link: {}", parts.join(", "))
}
