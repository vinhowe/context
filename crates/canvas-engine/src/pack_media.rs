//! `DRAW_OP_IMAGE` packing for `NodeKind::Media` (`Image` & zoom-scaled `PdfPage`),
//! isolated selectable/deletable fallback cards, unactivated `NodeKind::Widget` raster
//! snapshots, deterministic 23-bit `texture_id` deduplication, and `image_assets_epoch` hashing.

use crate::frame::{
    DRAW_OP_FLOATS, DRAW_OP_IMAGE, FrameScratch, IMAGE_FLOATS_PER_QUAD, ImageAssetDescriptor,
    ImageAssetKind, ImageQuadInstance, safe_linear_srgb,
};
use crate::geometry::node_local_to_world;
use crate::pack_viewport::{
    FrameBuffers, FxHasher, InlineLabelSpec, PackEnv, emit_centered_inline_label,
};
use crate::slug::SlugGlyphCache;
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{MediaSource, Node, NodeKind, TextFont, is_safe_widget_snapshot_url};
use canvas_sync::TextCrdt;
use core::hash::BuildHasherDefault;
use std::collections::{HashMap, HashSet};

/// Maximum number of offscreen valid `Media` nodes prefetched per frame so multi-page PDF columns
/// warm up and reach `"loaded"` without emitting offscreen `ImageQuadInstance` quads.
pub const MAX_PREFETCH_OFFSCREEN_MEDIA: usize = 24;

/// `ImageQuadInstance` flag bit (`4u`): draws the locked badge in top-right corner.
pub const IMAGE_FLAG_LOCKED: u32 = 4;
/// `ImageQuadInstance` flag bit (`8u`): draws a subtle 1px/1pt border on textured quads.
pub const IMAGE_FLAG_BORDER: u32 = 8;

const MAX_TEXTURE_ID: u32 = 0x007f_ffff;
const PREFETCH_MAX_TARGET_PX: u32 = 512;
const DIMMED_ERASE_ALPHA: f32 = 0.24;
const MEDIA_CORNER_RADIUS: f32 = 12.0;

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;
type FastSet<K> = HashSet<K, BuildHasherDefault<FxHasher>>;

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

/// Reusable per-frame descriptor deduplication state kept inside `FrameScratch` / `FrameBuffers`.
#[derive(Debug, Default)]
pub(crate) struct ImageAssetDedup {
    index_by_hash: FastMap<u64, usize>,
    used_texture_ids: FastSet<u32>,
}

impl ImageAssetDedup {
    pub(crate) fn clear(&mut self) {
        self.index_by_hash.clear();
        self.used_texture_ids.clear();
    }
}

/// Validate that a widget snapshot URL is a safe raster (`png`/`jpeg`/`webp`) base64 payload.
#[must_use]
pub(crate) fn is_safe_raster_snapshot_url(url: &str) -> bool {
    let Some((header, _)) = url.split_once(',') else {
        return false;
    };
    let is_raster = header.eq_ignore_ascii_case("data:image/png;base64")
        || header.eq_ignore_ascii_case("data:image/jpeg;base64")
        || header.eq_ignore_ascii_case("data:image/webp;base64")
        || header.eq_ignore_ascii_case("data:image/avif;base64");
    is_raster && is_safe_widget_snapshot_url(url)
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn compute_target_px(bounds: Rect, zoom: f64, dpr: f64) -> (u32, u32) {
    let safe_dpr = if dpr.is_finite() && dpr > 0.0 {
        dpr.clamp(0.5, 4.0)
    } else {
        1.0
    };
    let scale = Camera::clamped_zoom(zoom) * safe_dpr;
    let clamp_dim = |world_dim: f64| -> u32 {
        if !world_dim.is_finite() || world_dim <= 0.0 {
            1
        } else {
            (world_dim * scale).ceil().clamp(1.0, 4096.0) as u32
        }
    };
    (clamp_dim(bounds.width), clamp_dim(bounds.height))
}

const fn kind_tag(kind: ImageAssetKind) -> u8 {
    match kind {
        ImageAssetKind::MediaImage => 1,
        ImageAssetKind::MediaPdfPage => 2,
        ImageAssetKind::WidgetSnapshot => 3,
        ImageAssetKind::WidgetHtml => 4,
    }
}

fn fnv1a_step(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn fnv1a_opt_str(hash: &mut u64, val: Option<&str>) {
    match val {
        Some(s) => {
            fnv1a_step(hash, &[1]);
            fnv1a_step(hash, &(s.len() as u64).to_le_bytes());
            fnv1a_step(hash, s.as_bytes());
        }
        None => fnv1a_step(hash, &[0]),
    }
}

struct AssetKeySpec<'a> {
    kind: ImageAssetKind,
    node_id: Option<&'a str>,
    sha256: Option<&'a str>,
    mime: Option<&'a str>,
    page_index: Option<u32>,
    data_url: Option<&'a str>,
    world_width: f64,
    world_height: f64,
    target_px_w: u32,
    target_px_h: u32,
}

fn hash_asset_key(spec: &AssetKeySpec<'_>) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    fnv1a_step(&mut h, &[kind_tag(spec.kind)]);
    fnv1a_opt_str(&mut h, spec.node_id);
    fnv1a_opt_str(&mut h, spec.sha256.or(spec.data_url));
    match spec.page_index {
        Some(p) => {
            fnv1a_step(&mut h, &[1]);
            fnv1a_step(&mut h, &p.to_le_bytes());
        }
        None => fnv1a_step(&mut h, &[0]),
    }
    fnv1a_step(&mut h, &spec.target_px_w.to_le_bytes());
    fnv1a_step(&mut h, &spec.target_px_h.to_le_bytes());
    h
}

fn descriptor_matches_spec(desc: &ImageAssetDescriptor, spec: &AssetKeySpec<'_>) -> bool {
    desc.kind == spec.kind
        && desc.node_id.as_deref() == spec.node_id
        && desc.sha256.as_deref() == spec.sha256
        && desc.page_index == spec.page_index
        && desc.data_url.as_deref() == spec.data_url
        && desc.target_px_w == spec.target_px_w
        && desc.target_px_h == spec.target_px_h
}

fn allocate_texture_id(
    spec: &AssetKeySpec<'_>,
    image_assets: &mut Vec<ImageAssetDescriptor>,
    dedup: &mut ImageAssetDedup,
) -> u32 {
    let key_hash = hash_asset_key(spec);
    let mut probe_hash = key_hash;
    let max_slot_probes = dedup.index_by_hash.len() + 1;
    for _ in 0..max_slot_probes {
        match dedup.index_by_hash.get(&probe_hash).copied() {
            Some(idx) => {
                if let Some(existing) = image_assets.get(idx)
                    && descriptor_matches_spec(existing, spec)
                {
                    return existing.texture_id;
                }
                probe_hash = probe_hash.wrapping_add(1);
            }
            None => break,
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    let mut tid = ((key_hash ^ (key_hash >> 23) ^ (key_hash >> 46)) as u32) & MAX_TEXTURE_ID;
    if tid == 0 {
        tid = 1;
    }
    let max_tid_probes = dedup.used_texture_ids.len().min(MAX_TEXTURE_ID as usize) + 1;
    for _ in 0..max_tid_probes {
        if !dedup.used_texture_ids.contains(&tid) {
            break;
        }
        tid = (tid % MAX_TEXTURE_ID) + 1;
    }
    dedup.used_texture_ids.insert(tid);

    let idx = image_assets.len();
    image_assets.push(ImageAssetDescriptor {
        texture_id: tid,
        kind: spec.kind,
        node_id: spec.node_id.map(str::to_owned),
        sha256: spec.sha256.map(str::to_owned),
        mime: spec.mime.map(str::to_owned),
        page_index: spec.page_index,
        data_url: spec.data_url.map(str::to_owned),
        world_width: spec.world_width,
        world_height: spec.world_height,
        target_px_w: spec.target_px_w,
        target_px_h: spec.target_px_h,
    });
    dedup.index_by_hash.insert(probe_hash, idx);
    tid
}

#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
fn push_image_quad_op(
    bufs: &mut FrameBuffers,
    camera: Camera,
    pose: (Rect, f64),
    quad_meta: (u32, u32, f32),
) {
    let (bounds, rot) = pose;
    let (flags, texture_id, alpha) = quad_meta;
    let start_idx = bufs.image_quad_floats.len() / IMAGE_FLOATS_PER_QUAD;
    let origin_rel = camera.world_to_camera_f32(Vec2::new(bounds.x, bounds.y));
    let quad = ImageQuadInstance {
        origin_rel_x: origin_rel.x,
        origin_rel_y: origin_rel.y,
        width: bounds.width as f32,
        height: bounds.height as f32,
        uv_min_x: 0.0,
        uv_min_y: 0.0,
        uv_max_x: 1.0,
        uv_max_y: 1.0,
        rotation_rad: if rot.is_finite() { rot as f32 } else { 0.0 },
        corner_radius: MEDIA_CORNER_RADIUS,
        flags_bits: ImageQuadInstance::pack_flags(flags),
        texture_id_bits: ImageQuadInstance::pack_texture_id(texture_id),
        tint_r: 1.0,
        tint_g: 1.0,
        tint_b: 1.0,
        tint_a: alpha,
    };
    quad.push_to(&mut bufs.image_quad_floats);
    if let Some([kind, _, count, ..]) = bufs.draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - DRAW_OP_IMAGE).abs() < 0.5
    {
        *count += 1.0;
        return;
    }
    bufs.draw_ops.extend_from_slice(&[
        DRAW_OP_IMAGE,
        start_idx as f32,
        1.0,
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
    ]);
}

fn resolve_valid_media<T: TextCrdt>(
    bounds: Rect,
    source: &MediaSource,
    is_locked: bool,
    env: &PackEnv<'_, T>,
    bufs: &mut FrameBuffers,
) -> (MediaAssetStatus, u32, u32, Option<&'static str>) {
    let lock_flag = if is_locked { IMAGE_FLAG_LOCKED } else { 0 };
    let (target_px_w, target_px_h) = compute_target_px(bounds, env.camera.zoom, env.dpr);
    match source {
        MediaSource::Image { blob, mime } => {
            let norm_sha = blob.0.to_ascii_lowercase();
            let status = env
                .media_statuses
                .get(&(norm_sha.clone(), None))
                .copied()
                .unwrap_or(MediaAssetStatus::Loading);
            let tid = allocate_texture_id(
                &AssetKeySpec {
                    kind: ImageAssetKind::MediaImage,
                    node_id: None,
                    sha256: Some(&norm_sha),
                    mime: Some(mime),
                    page_index: None,
                    data_url: None,
                    world_width: bounds.width,
                    world_height: bounds.height,
                    target_px_w,
                    target_px_h,
                },
                &mut bufs.image_assets,
                &mut bufs.image_dedup,
            );
            let label = match status {
                MediaAssetStatus::Missing => Some("Missing image"),
                MediaAssetStatus::Error => Some("Image unavailable"),
                MediaAssetStatus::Loaded | MediaAssetStatus::Loading => None,
            };
            (status, status.as_u32() | lock_flag, tid, label)
        }
        MediaSource::PdfPage { blob, page_index } => {
            let norm_sha = blob.0.to_ascii_lowercase();
            let status = env
                .media_statuses
                .get(&(norm_sha.clone(), Some(*page_index)))
                .copied()
                .unwrap_or(MediaAssetStatus::Loading);
            let tid = allocate_texture_id(
                &AssetKeySpec {
                    kind: ImageAssetKind::MediaPdfPage,
                    node_id: None,
                    sha256: Some(&norm_sha),
                    mime: None,
                    page_index: Some(*page_index),
                    data_url: None,
                    world_width: bounds.width,
                    world_height: bounds.height,
                    target_px_w,
                    target_px_h,
                },
                &mut bufs.image_assets,
                &mut bufs.image_dedup,
            );
            let label = match status {
                MediaAssetStatus::Missing => Some("Missing PDF"),
                MediaAssetStatus::Error => Some("PDF unavailable"),
                MediaAssetStatus::Loaded | MediaAssetStatus::Loading => None,
            };
            (
                status,
                status.as_u32() | lock_flag | IMAGE_FLAG_BORDER,
                tid,
                label,
            )
        }
    }
}

/// Pack a visible `NodeKind::Media` node into `DRAW_OP_IMAGE` (plus optional GPU fallback label).
pub(crate) fn pack_media_node<T: TextCrdt>(
    node: &Node,
    pose: (Rect, f64),
    media: (&MediaSource, bool),
    env: &PackEnv<'_, T>,
    gpu: (&mut FrameScratch, &mut SlugGlyphCache, &mut FrameBuffers),
) {
    let (bounds, raw_rot) = pose;
    let (source, is_locked) = media;
    if !(bounds.x.is_finite()
        && bounds.y.is_finite()
        && bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0)
    {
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

    if !source.is_valid() {
        let status = MediaAssetStatus::Error;
        let flags = status.as_u32() | lock_flag | IMAGE_FLAG_BORDER;
        push_image_quad_op(bufs, env.camera, (bounds, rot), (flags, 0, alpha));
        let msg = match source {
            MediaSource::Image { .. } => "Image unavailable",
            MediaSource::PdfPage { .. } => "PDF unavailable",
        };
        emit_fallback_label(
            (bounds, rot),
            msg,
            (status, alpha),
            env,
            (scratch, slug_cache, bufs),
        );
        return;
    }

    let (status, flags, tid, fallback_label) =
        resolve_valid_media(bounds, source, is_locked, env, bufs);
    push_image_quad_op(bufs, env.camera, (bounds, rot), (flags, tid, alpha));
    if let Some(msg) = fallback_label {
        emit_fallback_label(
            (bounds, rot),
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
    gpu: (&mut FrameScratch, &mut SlugGlyphCache, &mut FrameBuffers),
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
    data_url: &str,
    alpha: f32,
    view: (Camera, f64),
    bufs: &mut FrameBuffers,
) {
    let (bounds, rot) = pose;
    let (camera, dpr) = view;
    if !(bounds.x.is_finite()
        && bounds.y.is_finite()
        && bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0)
    {
        return;
    }
    let (target_px_w, target_px_h) = compute_target_px(bounds, camera.zoom, dpr);
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind: ImageAssetKind::WidgetSnapshot,
            node_id: None,
            sha256: None,
            mime: None,
            page_index: None,
            data_url: Some(data_url),
            world_width: bounds.width,
            world_height: bounds.height,
            target_px_w,
            target_px_h,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    push_image_quad_op(bufs, camera, (bounds, rot), (IMAGE_FLAG_BORDER, tid, alpha));
}

/// Emit an unactivated `NodeKind::Widget` HTML-in-Canvas quad in exact scene `z_order`.
pub(crate) fn pack_widget_html(
    pose: (Rect, f64),
    widget: (&str, Option<&str>),
    alpha: f32,
    view: (Camera, f64),
    bufs: &mut FrameBuffers,
) {
    let (bounds, rot) = pose;
    let (node_id, fallback_data_url) = widget;
    let (camera, dpr) = view;
    if !(bounds.x.is_finite()
        && bounds.y.is_finite()
        && bounds.width.is_finite()
        && bounds.height.is_finite()
        && bounds.width > 0.0
        && bounds.height > 0.0)
    {
        return;
    }
    let (target_px_w, target_px_h) = compute_target_px(bounds, camera.zoom, dpr);
    let tid = allocate_texture_id(
        &AssetKeySpec {
            kind: ImageAssetKind::WidgetHtml,
            node_id: Some(node_id),
            sha256: None,
            mime: None,
            page_index: None,
            data_url: fallback_data_url,
            world_width: bounds.width,
            world_height: bounds.height,
            target_px_w,
            target_px_h,
        },
        &mut bufs.image_assets,
        &mut bufs.image_dedup,
    );
    push_image_quad_op(bufs, camera, (bounds, rot), (IMAGE_FLAG_BORDER, tid, alpha));
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn compute_prefetch_target_px(bounds: Rect, zoom: f64) -> (u32, u32) {
    let (w, h) = compute_target_px(bounds, zoom.min(1.0), 1.0);
    let max_dim = w.max(h);
    if max_dim <= PREFETCH_MAX_TARGET_PX {
        return (w, h);
    }
    let scale = f64::from(PREFETCH_MAX_TARGET_PX) / f64::from(max_dim);
    let cap_w = (f64::from(w) * scale)
        .round()
        .clamp(1.0, f64::from(PREFETCH_MAX_TARGET_PX)) as u32;
    let cap_h = (f64::from(h) * scale)
        .round()
        .clamp(1.0, f64::from(PREFETCH_MAX_TARGET_PX)) as u32;
    (cap_w, cap_h)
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
        let (target_px_w, target_px_h) = compute_prefetch_target_px(node.bounds, camera.zoom);
        match source {
            MediaSource::Image { blob, mime } => {
                let norm_sha = blob.0.to_ascii_lowercase();
                if has_asset_for_source(
                    &bufs.image_assets,
                    ImageAssetKind::MediaImage,
                    &norm_sha,
                    None,
                ) {
                    continue;
                }
                let _ = allocate_texture_id(
                    &AssetKeySpec {
                        kind: ImageAssetKind::MediaImage,
                        node_id: None,
                        sha256: Some(&norm_sha),
                        mime: Some(mime),
                        page_index: None,
                        data_url: None,
                        world_width: node.bounds.width,
                        world_height: node.bounds.height,
                        target_px_w,
                        target_px_h,
                    },
                    &mut bufs.image_assets,
                    &mut bufs.image_dedup,
                );
            }
            MediaSource::PdfPage { blob, page_index } => {
                let norm_sha = blob.0.to_ascii_lowercase();
                if has_asset_for_source(
                    &bufs.image_assets,
                    ImageAssetKind::MediaPdfPage,
                    &norm_sha,
                    Some(*page_index),
                ) {
                    continue;
                }
                let _ = allocate_texture_id(
                    &AssetKeySpec {
                        kind: ImageAssetKind::MediaPdfPage,
                        node_id: None,
                        sha256: Some(&norm_sha),
                        mime: None,
                        page_index: Some(*page_index),
                        data_url: None,
                        world_width: node.bounds.width,
                        world_height: node.bounds.height,
                        target_px_w,
                        target_px_h,
                    },
                    &mut bufs.image_assets,
                    &mut bufs.image_dedup,
                );
            }
        }
    }
}

/// Compute deterministic 64-bit FNV-1a over `image_assets` and update `image_assets_epoch`:
/// `>= 1` whenever non-empty, bumped ONLY when the descriptor list changes.
pub(crate) fn finalize_image_assets_epoch(
    image_assets: &[ImageAssetDescriptor],
    last_hash: &mut u64,
    epoch: &mut u64,
) {
    if image_assets.is_empty() {
        if *last_hash != 0 {
            *last_hash = 0;
            *epoch = epoch.saturating_add(1).max(1);
        }
        return;
    }

    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    fnv1a_step(&mut h, &(image_assets.len() as u64).to_le_bytes());
    for desc in image_assets {
        fnv1a_step(&mut h, &desc.texture_id.to_le_bytes());
        fnv1a_step(&mut h, &[kind_tag(desc.kind)]);
        fnv1a_opt_str(&mut h, desc.sha256.as_deref());
        fnv1a_opt_str(&mut h, desc.mime.as_deref());
        match desc.page_index {
            Some(p) => {
                fnv1a_step(&mut h, &[1]);
                fnv1a_step(&mut h, &p.to_le_bytes());
            }
            None => fnv1a_step(&mut h, &[0]),
        }
        fnv1a_opt_str(&mut h, desc.data_url.as_deref());
        fnv1a_step(&mut h, &desc.world_width.to_bits().to_le_bytes());
        fnv1a_step(&mut h, &desc.world_height.to_bits().to_le_bytes());
        fnv1a_step(&mut h, &desc.target_px_w.to_le_bytes());
        fnv1a_step(&mut h, &desc.target_px_h.to_le_bytes());
    }
    let non_zero = if h == 0 { 1 } else { h };
    if non_zero != *last_hash || *epoch == 0 {
        *last_hash = non_zero;
        *epoch = epoch.saturating_add(1).max(1);
    }
}
