//! `LinkUnfurl` creation, hydration, `FigJam` Small/Big sizing, selection styling, and semantic description.

use crate::CanvasEngine;
use crate::geometry::node_local_to_world;
use crate::selection_style::{
    PropertyFold, PropertyState, fold_selected_nodes, is_selection_style_active,
    mutate_selected_nodes,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BlobHash, Command, LinkUnfurlSize, Node, NodeId, NodeKind, is_valid_http_link_url,
    is_valid_media_mime,
};
use serde::Serialize;
use std::collections::BTreeMap;

/// Canonical `FigJam`-aligned dimensions for `LinkUnfurlSize::Small` (compact horizontal card).
pub const SMALL_UNFURL_WIDTH: f64 = 480.0;
pub const SMALL_UNFURL_MINIMAL_HEIGHT: f64 = 84.0;
pub const SMALL_UNFURL_RICH_HEIGHT: f64 = 112.0;

/// Canonical `FigJam`-aligned dimensions for `LinkUnfurlSize::Big` (expanded vertical card).
pub const BIG_UNFURL_WIDTH: f64 = 304.0;
pub const BIG_UNFURL_MINIMAL_HEIGHT: f64 = 85.0;
pub const BIG_UNFURL_TITLE_HEIGHT: f64 = 121.0;
pub const BIG_UNFURL_DESC_HEIGHT: f64 = 165.0;
pub const BIG_UNFURL_THUMB_HEIGHT: f64 = 316.0;

/// Aggregated display size state projected when selection includes `NodeKind::LinkUnfurl`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LinkUnfurlStyleView {
    pub size: PropertyState<LinkUnfurlSize>,
}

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
    pub size: Option<LinkUnfurlSize>,
}

/// Compute canonical `(width, height)` for a `LinkUnfurl` card given its `FigJam` size mode and content.
#[must_use]
pub const fn canonical_link_unfurl_dimensions(
    size: LinkUnfurlSize,
    has_title: bool,
    has_desc: bool,
    has_thumb: bool,
) -> (f64, f64) {
    match size {
        LinkUnfurlSize::Small => {
            let h = if has_title || has_desc || has_thumb {
                SMALL_UNFURL_RICH_HEIGHT
            } else {
                SMALL_UNFURL_MINIMAL_HEIGHT
            };
            (SMALL_UNFURL_WIDTH, h)
        }
        LinkUnfurlSize::Big => {
            let h = if has_thumb {
                BIG_UNFURL_THUMB_HEIGHT
            } else if has_desc {
                BIG_UNFURL_DESC_HEIGHT
            } else if has_title {
                BIG_UNFURL_TITLE_HEIGHT
            } else {
                BIG_UNFURL_MINIMAL_HEIGHT
            };
            (BIG_UNFURL_WIDTH, h)
        }
    }
}

/// Shared local-space rect for the right-side landscape thumbnail in `LinkUnfurlSize::Small`.
#[must_use]
pub(crate) fn small_unfurl_thumb_rect(bounds: Rect, pad: f64) -> Option<Rect> {
    if bounds.width < 180.0 || bounds.height < 64.0 {
        return None;
    }
    let thumb_h = (bounds.height - pad * 2.0).clamp(44.0, 88.0);
    let thumb_w = (thumb_h * 1.65).min(bounds.width * 0.34);
    Some(Rect::new(
        bounds.width - pad - thumb_w,
        (bounds.height - thumb_h) * 0.5,
        thumb_w,
        thumb_h,
    ))
}

/// Resize `bounds` to `(width, height)` while keeping the node's visual top-left corner fixed in world space.
#[must_use]
pub(crate) fn resize_preserving_top_left(bounds: Rect, rot: f64, width: f64, height: f64) -> Rect {
    let candidate = Rect::new(bounds.x, bounds.y, width, height);
    if rot.abs() < 1e-9 {
        return candidate;
    }
    let old_tl = node_local_to_world(Vec2::ZERO, bounds, rot);
    let new_tl = node_local_to_world(Vec2::ZERO, candidate, rot);
    Rect::new(
        candidate.x + (old_tl.x - new_tl.x),
        candidate.y + (old_tl.y - new_tl.y),
        width,
        height,
    )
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

fn has_text(v: Option<&str>) -> bool {
    v.is_some_and(|s| !s.trim().is_empty())
}

/// Project aggregated `LinkUnfurlStyleView` when selection targets one or more `LinkUnfurl` nodes.
#[must_use]
pub fn selected_link_unfurl_style(engine: &CanvasEngine) -> Option<LinkUnfurlStyleView> {
    if !is_selection_style_active(engine) {
        return None;
    }
    let fold = fold_selected_nodes(engine, |acc: &mut PropertyFold<LinkUnfurlSize>, node| {
        if let NodeKind::LinkUnfurl { size, .. } = &node.kind {
            acc.push_eq(*size);
        }
    });
    Some(LinkUnfurlStyleView {
        size: fold.finish()?,
    })
}

/// Switch `FigJam` link preview size (`Small` | `Big`) atomically across targeted `LinkUnfurl` nodes.
pub fn set_selection_link_unfurl_size(engine: &mut CanvasEngine, target_size: LinkUnfurlSize) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::LinkUnfurl { .. }),
        |_, next| {
            let NodeKind::LinkUnfurl {
                title,
                description,
                thumbnail_blob,
                size,
                ..
            } = &mut next.kind
            else {
                return false;
            };
            let (w, h) = canonical_link_unfurl_dimensions(
                target_size,
                has_text(title.as_deref()),
                has_text(description.as_deref()),
                thumbnail_blob.is_some(),
            );
            let same_bounds =
                (next.bounds.width - w).abs() < 1e-3 && (next.bounds.height - h).abs() < 1e-3;
            if *size == target_size && same_bounds {
                return false;
            }
            *size = target_size;
            next.bounds = resize_preserving_top_left(next.bounds, next.rotation_rad, w, h);
            true
        },
    );
}

impl CanvasEngine {
    /// Switch `FigJam` link preview size (`Small` | `Big`) across selected `LinkUnfurl` nodes.
    pub fn set_selection_link_unfurl_size(&mut self, size: LinkUnfurlSize) {
        set_selection_link_unfurl_size(self, size);
    }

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
        let title = clean_opt_text(meta.title, 180);
        let description = clean_opt_text(meta.description, 320);
        let provider = clean_opt_text(meta.provider, 80);
        let (favicon_blob, favicon_mime) = sanitize_blob_pair(meta.favicon_blob, meta.favicon_mime);
        let (thumbnail_blob, thumbnail_mime) =
            sanitize_blob_pair(meta.thumbnail_blob, meta.thumbnail_mime);
        let size = meta.size.unwrap_or_default();
        let (width, height) = canonical_link_unfurl_dimensions(
            size,
            title.is_some(),
            description.is_some(),
            thumbnail_blob.is_some(),
        );
        let screen = screen_pos
            .filter(|p| p.is_finite())
            .unwrap_or_else(|| Vec2::new(self.viewport.x * 0.5, self.viewport.y * 0.5));
        let center = self.camera.screen_to_world(screen);
        let bounds = Rect::new(
            center.x - width * 0.5,
            center.y - height * 0.5,
            width,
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
                title,
                description,
                provider,
                favicon_blob,
                favicon_mime,
                thumbnail_blob,
                thumbnail_mime,
                size,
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

    /// Hydrate metadata/blobs on an existing `LinkUnfurl` node and snap bounds to its canonical `Small`/`Big` size.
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
            size,
        } = updated.kind
        else {
            return false;
        };
        let (new_fav_blob, new_fav_mime) = sanitize_blob_pair(meta.favicon_blob, meta.favicon_mime);
        let (new_thumb_blob, new_thumb_mime) =
            sanitize_blob_pair(meta.thumbnail_blob, meta.thumbnail_mime);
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
        let next_title = clean_opt_text(meta.title, 180).or(title);
        let next_desc = clean_opt_text(meta.description, 320).or(description);
        let next_provider = clean_opt_text(meta.provider, 80).or(provider);
        let next_size = meta.size.unwrap_or(size);
        let (w, h) = canonical_link_unfurl_dimensions(
            next_size,
            has_text(next_title.as_deref()),
            has_text(next_desc.as_deref()),
            next_thumb_blob.is_some(),
        );
        updated.bounds = resize_preserving_top_left(updated.bounds, updated.rotation_rad, w, h);
        updated.kind = NodeKind::LinkUnfurl {
            url,
            title: next_title,
            description: next_desc,
            provider: next_provider,
            favicon_blob: next_fav_blob,
            favicon_mime: next_fav_mime,
            thumbnail_blob: next_thumb_blob,
            thumbnail_mime: next_thumb_mime,
            size: next_size,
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
