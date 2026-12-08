//! Resting Markdown hyperlink hit-testing, visible-host discovery, and inline site-favicon /
//! thumbnail `DRAW_OP_IMAGE` quads.

use crate::CanvasEngine;
use crate::frame::{
    DRAW_OP_IMAGE, IMAGE_FLOATS_PER_QUAD, ImageAssetKind, ImageQuadInstance, push_draw_op,
};
use crate::geometry::{
    card_may_contain_world, effective_card_size, layout_card_cached, node_local_to_world,
    rotated_rect_aabb, world_to_node_local,
};
use crate::pack_media::{AssetKeySpec, MediaAssetStatus, allocate_texture_id};
use crate::pack_viewport::{FrameBuffers, PackEnv};
use crate::state::{ToolMode, ToolState};
use canvas_layout::{LayoutLink, extract_http_host, is_safe_http_url};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeKind, TextSizing};
use canvas_sync::TextCrdt;
use std::collections::{BTreeSet, HashMap};

const LINK_HIT_PAD_WORLD: f64 = 2.0;
const MIN_FAVICON_HYDRATE_ZOOM: f64 = 0.20;

/// Session-scoped map of normalized lowercase ASCII hostname -> `(sha256, mime)` blob identity.
#[derive(Debug, Default, Clone)]
pub(crate) struct FaviconRegistry {
    by_host: HashMap<String, (String, String)>,
    epoch: u64,
}

impl FaviconRegistry {
    pub(crate) const fn epoch(&self) -> u64 {
        self.epoch
    }

    pub(crate) fn insert(&mut self, host: &str, sha256: &str, mime: &str) -> bool {
        let norm_host = host.trim().to_ascii_lowercase();
        let norm_sha = sha256.trim().to_ascii_lowercase();
        if norm_host.is_empty()
            || norm_sha.len() != 64
            || !norm_sha.bytes().all(|b| b.is_ascii_hexdigit())
            || !mime.starts_with("image/")
        {
            return false;
        }
        let next = (norm_sha, mime.to_owned());
        if self.by_host.get(&norm_host) == Some(&next) {
            return false;
        }
        self.by_host.insert(norm_host, next);
        self.epoch = self.epoch.saturating_add(1);
        true
    }

    pub(crate) fn get(&self, host: &str) -> Option<(&str, &str)> {
        self.by_host
            .get(host)
            .map(|(sha, mime)| (sha.as_str(), mime.as_str()))
    }
}

impl CanvasEngine {
    /// Register a server-cached site favicon blob `(sha256, mime)` for `host` and request redraw.
    pub fn register_favicon(&mut self, host: &str, sha256: &str, mime: &str) -> bool {
        let changed = self.favicons.insert(host, sha256, mime);
        if changed {
            self.needs_redraw = true;
        }
        changed
    }

    /// Hit-test resting Markdown hyperlinks and `LinkUnfurl` footer links at `screen` in `Select` mode.
    #[must_use]
    pub fn hit_test_link_at(&self, screen: Vec2) -> Option<String> {
        if self.tool_mode != ToolMode::Select
            || !matches!(self.tool, ToolState::Idle)
            || !screen.is_finite()
        {
            return None;
        }
        let world = self.camera.screen_to_world(screen);
        if !crate::is_bounded_world(world) {
            return None;
        }
        let scene = self.effective_scene();
        let mut nodes: Vec<&Node> = self
            .sync
            .view_doc
            .nodes
            .values()
            .filter(|n| matches!(n.kind, NodeKind::Card { .. } | NodeKind::LinkUnfurl { .. }))
            .collect();
        nodes.sort_by(|a, b| b.z_order.cmp(&a.z_order).then_with(|| b.id.cmp(&a.id)));

        for node in nodes {
            match &node.kind {
                NodeKind::Card {
                    text_key, style, ..
                } => {
                    if !card_may_contain_world(node, world, LINK_HIT_PAD_WORLD) {
                        continue;
                    }
                    let effective_style = scene.card_style(node, *style);
                    let raw = scene.node_bounds_raw(node);
                    let rot = scene.node_rotation(node);
                    let body = self.sync.text.get_text(text_key);
                    let layout =
                        layout_card_cached(&body, raw.width, &effective_style, scene.layout);
                    let (w, h) = effective_card_size(raw, effective_style, &layout);
                    let eff = Rect::new(raw.x, raw.y, w, h);
                    let local = world_to_node_local(world, eff, rot);
                    if local.x < 0.0 || local.y < 0.0 || local.x > eff.width || local.y > eff.height
                    {
                        continue;
                    }
                    let dy = canvas_layout::card_vertical_offset(
                        &effective_style,
                        eff.height,
                        layout.content_height,
                    );
                    return hit_layout_link(&layout.links, Vec2::new(local.x, local.y - dy));
                }
                NodeKind::LinkUnfurl {
                    url,
                    thumbnail_blob,
                    size,
                    ..
                } => {
                    let bounds = scene.node_bounds_raw(node);
                    let rot = scene.node_rotation(node);
                    let local = world_to_node_local(world, bounds, rot);
                    if local.x < 0.0
                        || local.y < 0.0
                        || local.x > bounds.width
                        || local.y > bounds.height
                    {
                        continue;
                    }
                    let in_small_thumb = *size == canvas_schema::LinkUnfurlSize::Small
                        && thumbnail_blob.is_some()
                        && {
                            let pad = 12.0_f64.min(bounds.width * 0.1).min(bounds.height * 0.15);
                            crate::link_unfurl::small_unfurl_thumb_rect(bounds, pad)
                                .is_some_and(|tr| local.x >= tr.x)
                        };
                    let on_footer = !in_small_thumb
                        && (bounds.height <= 64.0 || local.y >= bounds.height - 32.0);
                    return (on_footer && is_safe_http_url(url)).then(|| url.clone());
                }
                _ => {}
            }
        }
        None
    }

    /// Return sorted unique hostnames for resting Markdown links and `LinkUnfurl` cards intersecting `viewport`.
    /// Skips hydration at macro zoom (`< 0.20`) where inline favicons are sub-pixel, and skips hosts already registered.
    #[must_use]
    pub fn visible_link_hosts(&self, viewport: Vec2) -> Vec<String> {
        let zoom = Camera::clamped_zoom(self.camera.zoom);
        if zoom < MIN_FAVICON_HYDRATE_ZOOM {
            return Vec::new();
        }
        let view_world = Rect::new(
            self.camera.origin.x,
            self.camera.origin.y,
            (viewport.x.max(0.0)) / zoom,
            (viewport.y.max(0.0)) / zoom,
        );
        let scene = self.effective_scene();
        let mut hosts = BTreeSet::new();
        for node in self.sync.view_doc.nodes.values() {
            match &node.kind {
                NodeKind::Card {
                    text_key, style, ..
                } => collect_card_hosts(
                    (&scene, &self.sync.text),
                    node,
                    (text_key, *style),
                    view_world,
                    &mut hosts,
                ),
                NodeKind::LinkUnfurl {
                    url, favicon_blob, ..
                } if favicon_blob.is_none() => {
                    let raw = scene.node_bounds_raw(node);
                    if rotated_rect_aabb(raw, scene.node_rotation(node)).intersects(view_world)
                        && let Some(h) = extract_http_host(url)
                    {
                        hosts.insert(h);
                    }
                }
                _ => {}
            }
        }
        hosts
            .into_iter()
            .filter(|h| self.favicons.get(h).is_none())
            .collect()
    }
}

fn collect_card_hosts<T: TextCrdt>(
    ctx: (&crate::scene::EffectiveScene<'_>, &T),
    node: &Node,
    card: (&str, canvas_schema::CardStyle),
    view_world: Rect,
    hosts: &mut BTreeSet<String>,
) {
    let (scene, text) = ctx;
    let (text_key, base_style) = card;
    let style = scene.card_style(node, base_style);
    let raw = scene.node_bounds_raw(node);
    let rot = scene.node_rotation(node);
    if style.sizing == TextSizing::Fixed {
        if !rotated_rect_aabb(raw, rot).intersects(view_world) {
            return;
        }
    } else if rot.abs() < 1e-6
        && (raw.x > view_world.x + view_world.width || raw.y > view_world.y + view_world.height)
    {
        return;
    }
    let body = text.get_text(text_key);
    if !body.contains("http://") && !body.contains("https://") {
        return;
    }
    let layout = layout_card_cached(&body, raw.width, &style, scene.layout);
    if layout.links.is_empty() {
        return;
    }
    let (w, h) = effective_card_size(raw, style, &layout);
    let eff = Rect::new(raw.x, raw.y, w, h);
    if !rotated_rect_aabb(eff, rot).intersects(view_world) {
        return;
    }
    for link in &layout.links {
        if let Some(host) = &link.host {
            hosts.insert(host.clone());
        }
    }
}

fn hit_layout_link(links: &[LayoutLink], local: Vec2) -> Option<String> {
    for link in links {
        let r = link.rect;
        if local.x >= r.x - LINK_HIT_PAD_WORLD
            && local.x <= r.x + r.width + LINK_HIT_PAD_WORLD
            && local.y >= r.y - LINK_HIT_PAD_WORLD
            && local.y <= r.y + r.height + LINK_HIT_PAD_WORLD
            && is_safe_http_url(&link.url)
        {
            return Some(link.url.clone());
        }
    }
    None
}

/// Emit one `DRAW_OP_IMAGE` quad for an inline site favicon if `host` is registered in `env.favicons`.
#[expect(clippy::cast_possible_truncation, reason = "GPU quad f32")]
pub(crate) fn try_pack_inline_favicon<T: TextCrdt>(
    card: (Rect, f64),
    icon_local: Rect,
    host: &str,
    env: &PackEnv<'_, T>,
    bufs: &mut FrameBuffers,
) -> bool {
    let Some((sha256, mime)) = env.favicons.get(host) else {
        return false;
    };
    pack_local_blob_image(
        (card, icon_local),
        (sha256, mime),
        (icon_local.width * 0.22) as f32,
        env,
        bufs,
    )
}

/// Emit one `DRAW_OP_IMAGE` quad in card-local coordinates for any verified image blob `(sha256, mime)`.
#[expect(clippy::cast_possible_truncation, reason = "GPU quad f32")]
#[expect(clippy::cast_sign_loss, reason = "clamped positive pixel size")]
pub(crate) fn pack_local_blob_image<T: TextCrdt>(
    geom: ((Rect, f64), Rect),
    blob: (&str, &str),
    corner_radius: f32,
    env: &PackEnv<'_, T>,
    bufs: &mut FrameBuffers,
) -> bool {
    let (card, local_rect) = geom;
    let (sha256, mime) = blob;
    let status = env
        .media_statuses
        .get(&(sha256.to_owned(), None))
        .copied()
        .unwrap_or(MediaAssetStatus::Loading);
    if matches!(status, MediaAssetStatus::Missing | MediaAssetStatus::Error) {
        return false;
    }
    let (eff, rot) = card;
    let world_rect = if rot.abs() < 1e-6 {
        Rect::new(
            eff.x + local_rect.x,
            eff.y + local_rect.y,
            local_rect.width,
            local_rect.height,
        )
    } else {
        let c_local = Vec2::new(
            local_rect.x + local_rect.width * 0.5,
            local_rect.y + local_rect.height * 0.5,
        );
        let c_world = node_local_to_world(c_local, eff, rot);
        Rect::new(
            c_world.x - local_rect.width * 0.5,
            c_world.y - local_rect.height * 0.5,
            local_rect.width,
            local_rect.height,
        )
    };
    let scale = Camera::clamped_zoom(env.camera.zoom) * env.dpr.clamp(1.0, 4.0);
    let px_w = (local_rect.width * scale).ceil().clamp(16.0, 2048.0) as u32;
    let px_h = (local_rect.height * scale).ceil().clamp(16.0, 2048.0) as u32;
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind: ImageAssetKind::MediaImage,
            node_id: None,
            sha256: Some(sha256),
            mime: Some(mime),
            page_index: None,
            data_url: None,
            world_width: world_rect.width,
            world_height: world_rect.height,
            target_px_w: px_w,
            target_px_h: px_h,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    let start_idx = bufs.image_quad_floats.len() / IMAGE_FLOATS_PER_QUAD;
    let origin_rel = env
        .camera
        .world_to_camera_f32(Vec2::new(world_rect.x, world_rect.y));
    let quad = ImageQuadInstance {
        origin_rel_x: origin_rel.x,
        origin_rel_y: origin_rel.y,
        width: world_rect.width as f32,
        height: world_rect.height as f32,
        uv_min_x: 0.0,
        uv_min_y: 0.0,
        uv_max_x: 1.0,
        uv_max_y: 1.0,
        rotation_rad: if rot.is_finite() { rot as f32 } else { 0.0 },
        corner_radius,
        flags_bits: ImageQuadInstance::pack_flags(status.as_u32()),
        texture_id_bits: ImageQuadInstance::pack_texture_id(tid),
        tint_r: 1.0,
        tint_g: 1.0,
        tint_b: 1.0,
        tint_a: 1.0,
    };
    quad.push_to(&mut bufs.image_quad_floats);
    push_draw_op(&mut bufs.draw_ops, DRAW_OP_IMAGE, start_idx);
    true
}
