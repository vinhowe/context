//! `DRAW_OP_IMAGE` packing for `NodeKind::Media` (`Image` & zoom-scaled `PdfPage`),
//! isolated selectable/deletable fallback cards, unactivated `NodeKind::Widget` raster
//! snapshots, deterministic 23-bit `texture_id` deduplication, and `image_assets_epoch` hashing.

mod cache;
mod frame;

use frame::{apply_media_frame, media_uv_bounds};

pub(crate) use cache::{
    AssetKeySpec, ImageAssetDedup, WidgetMetaCache, allocate_texture_id,
    finalize_image_assets_epoch, is_safe_raster_snapshot_url, patch_static_image_quad_statuses,
};
pub use cache::{ImageAssetDescriptor, ImageAssetKind};

use crate::frame::{
    DRAW_OP_IMAGE, IMAGE_FLOATS_PER_QUAD, ImageQuadInstance, SlugBuffers, push_draw_op,
    safe_linear_srgb,
};
use crate::geometry::node_local_to_world;
use crate::pack_viewport::{FrameBuffers, InlineLabelSpec, PackEnv, emit_centered_inline_label};
use crate::slug::SlugGlyphCache;
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{MediaFrame, MediaSource, Node, NodeKind, TextFont};
use canvas_sync::TextCrdt;

/// Maximum number of offscreen valid `Media` nodes prefetched per frame so multi-page PDF columns
/// warm up and reach `"loaded"` without emitting offscreen `ImageQuadInstance` quads.
pub const MAX_PREFETCH_OFFSCREEN_MEDIA: usize = 24;

/// `ImageQuadInstance` flag bit (`4u`): draws the locked badge in top-right corner.
pub const IMAGE_FLAG_LOCKED: u32 = 4;
/// `ImageQuadInstance` flag bit (`8u`): draws a subtle 1px/1pt border on textured quads.
pub const IMAGE_FLAG_BORDER: u32 = 8;

const PREFETCH_MAX_TARGET_PX: u32 = 512;
const DIMMED_ERASE_ALPHA: f32 = 0.24;
const MEDIA_CORNER_RADIUS: f32 = 12.0;

/// Client-reported texture resolution state projected in `inspect.rs` and `ImageQuadInstance` flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MediaAssetStatus {
    Loaded = 0,
    #[default]
    Loading = 1,
    Missing = 2,
    Error = 3,
}

impl MediaAssetStatus {
    #[must_use]
    pub const fn as_u32(self) -> u32 {
        self as u32
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Loaded => "loaded",
            Self::Loading => "loading",
            Self::Missing => "missing",
            Self::Error => "error",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "loaded" => Some(Self::Loaded),
            "loading" => Some(Self::Loading),
            "missing" => Some(Self::Missing),
            "error" | "corrupt" => Some(Self::Error),
            _ => None,
        }
    }
}

fn is_valid_bounds(bounds: Rect) -> bool {
    bounds.x.is_finite()
        && bounds.y.is_finite()
        && bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0
}

#[expect(clippy::cast_possible_truncation, reason = "clamped 1..=max_px")]
#[expect(clippy::cast_sign_loss, reason = "clamped >= 1")]
fn clamp_px_u32(v: f64, max_px: f64) -> u32 {
    if !v.is_finite() {
        return 1;
    }
    v.clamp(1.0, max_px) as u32
}

fn compute_target_px(bounds: Rect, zoom: f64, dpr: f64) -> (u32, u32) {
    let safe_dpr = if dpr.is_finite() && dpr > 0.0 {
        dpr.clamp(0.5, 4.0)
    } else {
        1.0
    };
    let scale = Camera::clamped_zoom(zoom) * safe_dpr;
    (
        clamp_px_u32((bounds.width * scale).ceil(), 4096.0),
        clamp_px_u32((bounds.height * scale).ceil(), 4096.0),
    )
}

#[expect(clippy::cast_possible_truncation, reason = "GPU quad f32")]
fn push_image_quad_op(
    bufs: &mut FrameBuffers,
    camera: Camera,
    pose: (Rect, f64, f32),
    uv: (f32, f32, f32, f32),
    quad_meta: (u32, u32, f32),
) {
    let (bounds, rot, corner_radius) = pose;
    let (uv_min_x, uv_min_y, uv_max_x, uv_max_y) = uv;
    let (flags, texture_id, alpha) = quad_meta;
    let start_idx = bufs.image_quad_floats.len() / IMAGE_FLOATS_PER_QUAD;
    let origin_rel = camera.world_to_camera_f32(Vec2::new(bounds.x, bounds.y));
    let quad = ImageQuadInstance {
        origin_rel_x: origin_rel.x,
        origin_rel_y: origin_rel.y,
        width: bounds.width as f32,
        height: bounds.height as f32,
        uv_min_x,
        uv_min_y,
        uv_max_x,
        uv_max_y,
        rotation_rad: if rot.is_finite() { rot as f32 } else { 0.0 },
        corner_radius,
        flags_bits: ImageQuadInstance::pack_flags(flags),
        texture_id_bits: ImageQuadInstance::pack_texture_id(texture_id),
        tint_r: 1.0,
        tint_g: 1.0,
        tint_b: 1.0,
        tint_a: alpha,
    };
    quad.push_to(&mut bufs.image_quad_floats);
    push_draw_op(&mut bufs.draw_ops, DRAW_OP_IMAGE, start_idx);
}

fn allocate_media_source_id(
    source: &MediaSource,
    bounds: Rect,
    target_px: (u32, u32),
    bufs: &mut FrameBuffers,
) -> (ImageAssetKind, String, Option<u32>, u32) {
    let (kind, norm_sha, mime, page_index) = match source {
        MediaSource::Image { blob, mime } => (
            ImageAssetKind::MediaImage,
            blob.0.to_ascii_lowercase(),
            Some(mime.as_str()),
            None,
        ),
        MediaSource::PdfPage { blob, page_index } => (
            ImageAssetKind::MediaPdfPage,
            blob.0.to_ascii_lowercase(),
            None,
            Some(*page_index),
        ),
    };
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind,
            node_id: None,
            sha256: Some(&norm_sha),
            mime,
            page_index,
            data_url: None,
            world_width: bounds.width,
            world_height: bounds.height,
            target_px_w: target_px.0,
            target_px_h: target_px.1,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    (kind, norm_sha, page_index, tid)
}

fn resolve_valid_media<T: TextCrdt>(
    bounds: Rect,
    source: &MediaSource,
    is_locked: bool,
    env: &PackEnv<'_, T>,
    bufs: &mut FrameBuffers,
) -> (MediaAssetStatus, u32, u32, Option<&'static str>) {
    let lock_flag = if is_locked { IMAGE_FLAG_LOCKED } else { 0 };
    let target_px = compute_target_px(bounds, env.camera.zoom, env.dpr);
    let (kind, norm_sha, page_index, tid) =
        allocate_media_source_id(source, bounds, target_px, bufs);
    let status = env
        .media_statuses
        .get(&(norm_sha, page_index))
        .copied()
        .unwrap_or(MediaAssetStatus::Loading);
    let is_pdf = kind == ImageAssetKind::MediaPdfPage;
    let label = match (status, is_pdf) {
        (MediaAssetStatus::Missing, false) => Some("Missing image"),
        (MediaAssetStatus::Error, false) => Some("Image unavailable"),
        (MediaAssetStatus::Missing, true) => Some("Missing PDF"),
        (MediaAssetStatus::Error, true) => Some("PDF unavailable"),
        _ => None,
    };
    let border = if is_pdf { IMAGE_FLAG_BORDER } else { 0 };
    (status, status.as_u32() | lock_flag | border, tid, label)
}

/// Pack a visible `NodeKind::Media` node into `DRAW_OP_IMAGE` (plus optional photo frame & fallback label).
pub(crate) fn pack_media_node<T: TextCrdt>(
    node: &Node,
    pose: (Rect, f64),
    media: (&MediaSource, bool, Option<Rect>, MediaFrame),
    env: &PackEnv<'_, T>,
    gpu: (&mut SlugBuffers, &mut SlugGlyphCache, &mut FrameBuffers),
) {
    let (bounds, raw_rot) = pose;
    let (source, is_locked, crop, frame) = media;
    if !is_valid_bounds(bounds) {
        return;
    }
    let rot = if raw_rot.is_finite() { raw_rot } else { 0.0 };
    let lock_flag = if is_locked { IMAGE_FLAG_LOCKED } else { 0 };
    let alpha = if env.scene.is_dimmed(&node.id) {
        DIMMED_ERASE_ALPHA
    } else {
        1.0
    };
    let (scratch, slug_cache, bufs) = gpu;
    let uv = media_uv_bounds(crop);
    let (quad_bounds, quad_radius, frame_flag) =
        apply_media_frame(frame, (bounds, rot), (alpha, env.is_dark), env.camera, bufs);

    if !source.is_valid() {
        let status = MediaAssetStatus::Error;
        let flags = status.as_u32() | lock_flag | IMAGE_FLAG_BORDER;
        push_image_quad_op(
            bufs,
            env.camera,
            (quad_bounds, rot, quad_radius),
            uv,
            (flags, 0, alpha),
        );
        let msg = match source {
            MediaSource::Image { .. } => "Image unavailable",
            MediaSource::PdfPage { .. } => "PDF unavailable",
        };
        emit_fallback_label(
            (quad_bounds, rot),
            msg,
            (status, alpha),
            env,
            (scratch, slug_cache, bufs),
        );
        return;
    }

    let (status, flags, tid, fallback_label) =
        resolve_valid_media(quad_bounds, source, is_locked, env, bufs);
    push_image_quad_op(
        bufs,
        env.camera,
        (quad_bounds, rot, quad_radius),
        uv,
        (flags | frame_flag, tid, alpha),
    );
    if let Some(msg) = fallback_label {
        emit_fallback_label(
            (quad_bounds, rot),
            msg,
            (status, alpha),
            env,
            (scratch, slug_cache, bufs),
        );
    }
}

fn emit_fallback_label<T: TextCrdt>(
    pose: (Rect, f64),
    text: &str,
    style: (MediaAssetStatus, f32),
    env: &PackEnv<'_, T>,
    gpu: (&mut SlugBuffers, &mut SlugGlyphCache, &mut FrameBuffers),
) {
    let (bounds, rot) = pose;
    let (status, alpha) = style;
    let zoom = Camera::clamped_zoom(env.camera.zoom);
    if bounds.width * zoom < 80.0 || bounds.height * zoom < 36.0 {
        return;
    }
    let font_world = 12.0 / zoom;
    let max_w = (bounds.width - 20.0 / zoom).max(0.0);
    if max_w <= 1.0 / zoom {
        return;
    }
    let local_y = if bounds.height * zoom >= 96.0 {
        bounds.height * 0.78
    } else {
        bounds.height * 0.5
    };
    let baseline_y = local_y - font_world * 0.5
        + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
    let origin = node_local_to_world(Vec2::new(bounds.width * 0.5, baseline_y), bounds, rot);
    let oklch = match (status, env.is_dark) {
        (MediaAssetStatus::Missing, true) => Oklch::new(0.84, 0.12, 70.0, alpha),
        (MediaAssetStatus::Missing, false) => Oklch::new(0.45, 0.12, 70.0, alpha),
        (_, true) => Oklch::new(0.84, 0.14, 25.0, alpha),
        (_, false) => Oklch::new(0.48, 0.16, 25.0, alpha),
    };
    let (scratch, slug_cache, bufs) = gpu;
    emit_centered_inline_label(
        env,
        scratch,
        slug_cache,
        bufs,
        &InlineLabelSpec {
            text,
            origin,
            rot,
            font_world,
            max_width_world: Some(max_w),
            color: safe_linear_srgb(oklch),
        },
    );
}

/// Emit an unactivated `NodeKind::Widget` raster snapshot quad in exact scene `z_order`.
pub(crate) fn pack_widget_snapshot(
    pose: (Rect, f64),
    widget: (&str, Option<&str>),
    alpha: f32,
    camera: Camera,
    bufs: &mut FrameBuffers,
) -> bool {
    let (bounds, rot) = pose;
    let (node_id, raw_url) = widget;
    if !is_valid_bounds(bounds) {
        return false;
    }
    let Some(resolved) = bufs.image_dedup.resolve_widget_snapshot(node_id, raw_url) else {
        return false;
    };
    let target_px_w = clamp_px_u32(bounds.width.ceil(), 4096.0);
    let target_px_h = clamp_px_u32(bounds.height.ceil(), 4096.0);
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind: ImageAssetKind::WidgetSnapshot,
            node_id: None,
            sha256: None,
            mime: None,
            page_index: None,
            data_url: Some(resolved),
            world_width: bounds.width,
            world_height: bounds.height,
            target_px_w,
            target_px_h,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    push_image_quad_op(
        bufs,
        camera,
        (bounds, rot, MEDIA_CORNER_RADIUS),
        (0.0, 0.0, 1.0, 1.0),
        (IMAGE_FLAG_BORDER, tid, alpha),
    );
    true
}

/// Emit an unactivated `NodeKind::Widget` HTML-in-Canvas quad in exact scene `z_order`.
pub(crate) fn pack_widget_html(
    pose: (Rect, f64),
    widget: (&str, Option<&str>),
    alpha: f32,
    camera: Camera,
    bufs: &mut FrameBuffers,
) {
    let (bounds, rot) = pose;
    let (node_id, raw_fallback) = widget;
    if !is_valid_bounds(bounds) {
        return;
    }
    let fallback = bufs
        .image_dedup
        .resolve_widget_snapshot(node_id, raw_fallback);
    let target_px_w = clamp_px_u32(bounds.width.ceil(), 4096.0);
    let target_px_h = clamp_px_u32(bounds.height.ceil(), 4096.0);
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind: ImageAssetKind::WidgetHtml,
            node_id: Some(node_id),
            sha256: None,
            mime: None,
            page_index: None,
            data_url: fallback,
            world_width: bounds.width,
            world_height: bounds.height,
            target_px_w,
            target_px_h,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    push_image_quad_op(
        bufs,
        camera,
        (bounds, rot, MEDIA_CORNER_RADIUS),
        (0.0, 0.0, 1.0, 1.0),
        (IMAGE_FLAG_BORDER, tid, alpha),
    );
}

fn compute_prefetch_target_px(bounds: Rect, zoom: f64) -> (u32, u32) {
    let (w, h) = compute_target_px(bounds, zoom.min(1.0), 1.0);
    let max_dim = w.max(h);
    if max_dim <= PREFETCH_MAX_TARGET_PX {
        return (w, h);
    }
    let max_f = f64::from(PREFETCH_MAX_TARGET_PX);
    let s = max_f / f64::from(max_dim);
    let cap = |d| clamp_px_u32((f64::from(d) * s).round(), max_f);
    (cap(w), cap(h))
}

fn has_asset_for_source(
    image_assets: &[ImageAssetDescriptor],
    kind: ImageAssetKind,
    sha256: &str,
    page_index: Option<u32>,
) -> bool {
    image_assets.iter().any(|d| {
        d.kind == kind && d.sha256.as_deref() == Some(sha256) && d.page_index == page_index
    })
}

/// Emit prefetch `ImageAssetDescriptor`s (without quads) for up to `MAX_PREFETCH_OFFSCREEN_MEDIA`
/// offscreen `Media` nodes at capped resolution so multi-page PDF columns warm up without GPU bursts.
pub(crate) fn pack_prefetch_media(
    offscreen_media: &[&Node],
    camera: Camera,
    _dpr: f64,
    bufs: &mut FrameBuffers,
) {
    for node in offscreen_media.iter().take(MAX_PREFETCH_OFFSCREEN_MEDIA) {
        let NodeKind::Media { source, .. } = &node.kind else {
            continue;
        };
        if !source.is_valid() || !node.has_valid_geometry() {
            continue;
        }
        let (kind, norm_sha, page_index) = match source {
            MediaSource::Image { blob, .. } => (
                ImageAssetKind::MediaImage,
                blob.0.to_ascii_lowercase(),
                None,
            ),
            MediaSource::PdfPage { blob, page_index } => (
                ImageAssetKind::MediaPdfPage,
                blob.0.to_ascii_lowercase(),
                Some(*page_index),
            ),
        };
        if has_asset_for_source(&bufs.image_assets, kind, &norm_sha, page_index) {
            continue;
        }
        let target_px = compute_prefetch_target_px(node.bounds, camera.zoom);
        let _ = allocate_media_source_id(source, node.bounds, target_px, bufs);
    }
}
