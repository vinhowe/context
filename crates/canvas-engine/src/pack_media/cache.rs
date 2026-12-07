//! Doc-revision-cached widget snapshot URL validation, zero-copy `SharedStr`, texture-ID dedup,
//! and deterministic `image_assets_epoch` hashing.

use crate::pack_viewport::cache::{DocRevCache, FastMap, FastSet, Fnv1aHasher, fnv1a_str_js53};
use canvas_schema::is_safe_widget_snapshot_url;
use canvas_sync::BoardDoc;
use core::hash::{Hash, Hasher};
use core::ops::Deref;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::sync::Arc;

/// Texture source classification for `DRAW_OP_IMAGE` descriptors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageAssetKind {
    MediaImage,
    MediaPdfPage,
    WidgetSnapshot,
    WidgetHtml,
}

/// Host texture descriptor referenced by `ImageQuadInstance::texture_id_bits`.
/// Serializes metadata only (`data_url_hash` instead of raw base64 `data_url`); callers fetch
/// `data_url` lazily via `CanvasEngine::image_asset_data_url(texture_id)` on texture cache miss.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImageAssetDescriptor {
    pub texture_id: u32,
    pub kind: ImageAssetKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_index: Option<u32>,
    #[serde(skip)]
    pub data_url: Option<SharedStr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url_hash: Option<u64>,
    pub world_width: f64,
    pub world_height: f64,
    pub target_px_w: u32,
    pub target_px_h: u32,
}

impl ImageAssetDescriptor {
    /// Precomputed 53-bit-safe FNV-1a fingerprint of `data_url` (when present) for O(1) host caching.
    #[must_use]
    pub fn data_url_hash(&self) -> Option<u64> {
        self.data_url_hash
            .or_else(|| self.data_url.as_ref().map(SharedStr::hash64))
    }
}

const MAX_TEXTURE_ID: u32 = 0x007f_ffff;

/// Reference-counted UTF-8 string with a precomputed 64-bit FNV-1a hash, serialized identically
/// to `String`, avoiding per-frame copies and hashing of large base64 widget snapshot data URLs.
#[derive(Debug, Clone)]
pub struct SharedStr {
    text: Arc<str>,
    hash: u64,
}

impl SharedStr {
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.text
    }

    #[must_use]
    pub const fn hash64(&self) -> u64 {
        self.hash
    }
}

impl From<&str> for SharedStr {
    fn from(value: &str) -> Self {
        Self {
            hash: fnv1a_str_js53(value),
            text: Arc::from(value),
        }
    }
}

impl Deref for SharedStr {
    type Target = str;

    fn deref(&self) -> &Self::Target {
        &self.text
    }
}

impl AsRef<str> for SharedStr {
    fn as_ref(&self) -> &str {
        &self.text
    }
}

impl PartialEq for SharedStr {
    fn eq(&self, other: &Self) -> bool {
        self.hash == other.hash && (Arc::ptr_eq(&self.text, &other.text) || self.text == other.text)
    }
}

impl Eq for SharedStr {}

impl PartialEq<str> for SharedStr {
    fn eq(&self, other: &str) -> bool {
        &*self.text == other
    }
}

impl PartialEq<&str> for SharedStr {
    fn eq(&self, other: &&str) -> bool {
        &*self.text == *other
    }
}

impl Serialize for SharedStr {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.text)
    }
}

impl<'de> Deserialize<'de> for SharedStr {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        Ok(Self {
            hash: fnv1a_str_js53(&s),
            text: Arc::from(s),
        })
    }
}

/// Doc-revision-cached `(html_hash, has_snapshot)`, state previews, and live-frame hosts
/// so 120Hz pan/zoom never clones, re-hashes, or re-parses widget HTML/JSON strings.
#[derive(Debug, Default)]
pub(crate) struct WidgetMetaCache {
    meta: DocRevCache<(Option<u64>, bool)>,
    state_preview: DocRevCache<Option<String>>,
    live_host: DocRevCache<Option<String>>,
}

impl WidgetMetaCache {
    pub(crate) fn resolve(
        &mut self,
        doc: &BoardDoc,
        node_id: &str,
        html: Option<&str>,
        snapshot_data_url: Option<&str>,
    ) -> (Option<u64>, bool) {
        self.meta.sync_doc(doc);
        self.meta.get_or_insert_with(node_id, || {
            let html_hash =
                html.and_then(|raw| (!raw.trim().is_empty()).then(|| fnv1a_str_js53(raw)));
            let has_snapshot = snapshot_data_url.is_some_and(is_safe_raster_snapshot_url);
            (html_hash, has_snapshot)
        })
    }

    pub(crate) fn resolve_state_preview(
        &mut self,
        doc: &BoardDoc,
        node_id: &str,
        state_json: &str,
    ) -> Option<String> {
        self.state_preview.sync_doc(doc);
        self.state_preview.get_or_insert_with(node_id, || {
            crate::semantic::concise_state_preview(state_json)
        })
    }

    pub(crate) fn resolve_live_host(
        &mut self,
        doc: &BoardDoc,
        node_id: &str,
        state_json: &str,
    ) -> Option<String> {
        self.live_host.sync_doc(doc);
        self.live_host.get_or_insert_with(node_id, || {
            crate::widget_header::live_frame_host_from_state(state_json)
        })
    }
}

/// Validate that a widget snapshot URL is a safe raster (`png`/`jpeg`/`webp`/`avif`) base64 payload.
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

/// Reusable per-frame descriptor deduplication state kept inside `FrameScratch` / `FrameBuffers`.
#[derive(Debug, Default)]
pub(crate) struct ImageAssetDedup {
    index_by_hash: FastMap<u64, usize>,
    used_texture_ids: FastSet<u32>,
    inserted_log: Vec<(u64, u32)>,
    static_checkpoint: usize,
    snap_cache: DocRevCache<Option<SharedStr>>,
}

impl ImageAssetDedup {
    pub(crate) fn clear(&mut self) {
        self.index_by_hash.clear();
        self.used_texture_ids.clear();
        self.inserted_log.clear();
        self.static_checkpoint = 0;
    }

    pub(crate) fn checkpoint_static(&mut self) {
        self.static_checkpoint = self.inserted_log.len();
    }

    pub(crate) fn rollback_to_static(&mut self) {
        while self.inserted_log.len() > self.static_checkpoint {
            if let Some((probe_hash, tid)) = self.inserted_log.pop() {
                self.index_by_hash.remove(&probe_hash);
                self.used_texture_ids.remove(&tid);
            }
        }
    }

    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc) {
        self.snap_cache.sync_doc(doc);
    }

    pub(crate) fn resolve_widget_snapshot(
        &mut self,
        node_id: &str,
        raw_url: Option<&str>,
    ) -> Option<SharedStr> {
        let url = raw_url?;
        self.snap_cache.get_or_insert_with(node_id, || {
            is_safe_raster_snapshot_url(url).then(|| SharedStr::from(url))
        })
    }
}

pub(crate) struct AssetKeySpec<'a> {
    pub(crate) kind: ImageAssetKind,
    pub(crate) node_id: Option<&'a str>,
    pub(crate) sha256: Option<&'a str>,
    pub(crate) mime: Option<&'a str>,
    pub(crate) page_index: Option<u32>,
    pub(crate) data_url: Option<SharedStr>,
    pub(crate) world_width: f64,
    pub(crate) world_height: f64,
    pub(crate) target_px_w: u32,
    pub(crate) target_px_h: u32,
}

fn hash_asset_key(spec: &AssetKeySpec<'_>) -> u64 {
    let mut h = Fnv1aHasher::new();
    (
        spec.kind,
        spec.node_id,
        spec.sha256,
        spec.data_url.as_ref().map(SharedStr::hash64),
        spec.page_index,
        spec.target_px_w,
        spec.target_px_h,
    )
        .hash(&mut h);
    h.finish()
}

fn descriptor_matches_spec(desc: &ImageAssetDescriptor, spec: &AssetKeySpec<'_>) -> bool {
    desc.kind == spec.kind
        && desc.node_id.as_deref() == spec.node_id
        && desc.sha256.as_deref() == spec.sha256
        && desc.page_index == spec.page_index
        && desc.data_url == spec.data_url
        && desc.target_px_w == spec.target_px_w
        && desc.target_px_h == spec.target_px_h
}

pub(crate) fn allocate_texture_id(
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

    #[expect(clippy::cast_possible_truncation, reason = "hash folded to u32")]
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
    let data_url_hash = spec.data_url.as_ref().map(SharedStr::hash64);
    image_assets.push(ImageAssetDescriptor {
        texture_id: tid,
        kind: spec.kind,
        node_id: spec.node_id.map(str::to_owned),
        sha256: spec.sha256.map(str::to_owned),
        mime: spec.mime.map(str::to_owned),
        page_index: spec.page_index,
        data_url: spec.data_url.clone(),
        data_url_hash,
        world_width: spec.world_width,
        world_height: spec.world_height,
        target_px_w: spec.target_px_w,
        target_px_h: spec.target_px_h,
    });
    dedup.index_by_hash.insert(probe_hash, idx);
    dedup.inserted_log.push((probe_hash, tid));
    tid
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

    let mut h = Fnv1aHasher::new();
    image_assets.len().hash(&mut h);
    for desc in image_assets {
        (
            desc.texture_id,
            desc.kind,
            desc.sha256.as_deref(),
            desc.mime.as_deref(),
            desc.page_index,
            desc.node_id.as_deref(),
            desc.data_url.as_ref().map_or(0, SharedStr::hash64),
            desc.world_width.to_bits(),
            desc.world_height.to_bits(),
            desc.target_px_w,
            desc.target_px_h,
        )
            .hash(&mut h);
    }
    let raw = h.finish();
    let non_zero = if raw == 0 { 1 } else { raw };
    if non_zero != *last_hash || *epoch == 0 {
        *last_hash = non_zero;
        *epoch = epoch.saturating_add(1).max(1);
    }
}

/// Patch only status bits `0..2` on retained static `image_quad_floats` after `Loading <-> Loaded`
/// transitions, avoiding a full static scene rebuild while keeping CPU/GPU quad flags bit-exact.
pub(crate) fn patch_static_image_quad_statuses(
    image_quad_floats: &mut [f32],
    image_assets: &[ImageAssetDescriptor],
    media_statuses: &std::collections::HashMap<(String, Option<u32>), super::MediaAssetStatus>,
) {
    use crate::frame::{IMAGE_FLOATS_PER_QUAD, ImageQuadInstance};
    if image_quad_floats.is_empty() || image_assets.is_empty() {
        return;
    }
    let mut status_by_tid: FastMap<u32, u32> = FastMap::default();
    for desc in image_assets {
        if !matches!(
            desc.kind,
            ImageAssetKind::MediaImage | ImageAssetKind::MediaPdfPage
        ) {
            continue;
        }
        let Some(sha) = desc.sha256.as_deref() else {
            continue;
        };
        let status = media_statuses
            .get(&(sha.to_owned(), desc.page_index))
            .copied()
            .unwrap_or(super::MediaAssetStatus::Loading);
        status_by_tid.insert(desc.texture_id, status.as_u32());
    }
    if status_by_tid.is_empty() {
        return;
    }
    for quad in image_quad_floats.chunks_exact_mut(IMAGE_FLOATS_PER_QUAD) {
        let Some(tid_bits) = quad.get(11).map(|v| v.to_bits() & MAX_TEXTURE_ID) else {
            continue;
        };
        let Some(&next_status) = status_by_tid.get(&tid_bits) else {
            continue;
        };
        if let Some(flags_slot) = quad.get_mut(10) {
            let next_flags = (flags_slot.to_bits() & !0x3) | (next_status & 0x3);
            *flags_slot = ImageQuadInstance::pack_flags(next_flags);
        }
    }
}
