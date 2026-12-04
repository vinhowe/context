//! Doc-revision-cached widget snapshot URL validation, zero-copy `SharedStr`, texture-ID dedup,
//! and deterministic `image_assets_epoch` hashing.

use crate::pack_viewport::FxHasher;
use canvas_schema::{BoardId, is_safe_widget_snapshot_url};
use canvas_sync::BoardDoc;
use core::hash::BuildHasherDefault;
use core::ops::Deref;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Texture source classification for `DRAW_OP_IMAGE` descriptors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;
type FastSet<K> = HashSet<K, BuildHasherDefault<FxHasher>>;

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
            hash: fnv1a_str(value),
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
            hash: fnv1a_str(&s),
            text: Arc::from(s),
        })
    }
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

const MAX_JS_SAFE_HASH: u64 = 0x001f_ffff_ffff_ffff;

/// Non-zero 53-bit-safe FNV-1a hash: lossless in both Rust/Swift `u64` and JavaScript `number`.
pub(crate) fn fnv1a_str(s: &str) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    fnv1a_step(&mut h, &(s.len() as u64).to_le_bytes());
    fnv1a_step(&mut h, s.as_bytes());
    let folded = (h ^ (h >> 53)) & MAX_JS_SAFE_HASH;
    if folded == 0 { 1 } else { folded }
}

/// Doc-revision-cached `(html_hash, has_snapshot)` lookup for `VisibleWidget` projection
/// so 120Hz pan/zoom never clones or re-hashes large widget HTML or snapshot strings.
#[derive(Debug, Default)]
pub(crate) struct WidgetMetaCache {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    entries: FastMap<String, (Option<u64>, bool)>,
}

impl WidgetMetaCache {
    pub(crate) fn resolve(
        &mut self,
        doc: &BoardDoc,
        node_id: &str,
        html: Option<&str>,
        snapshot_data_url: Option<&str>,
    ) -> (Option<u64>, bool) {
        if self.synced_board.as_ref() != Some(&doc.id)
            || self.synced_rev != doc.revision
            || self.synced_len != doc.nodes.len()
        {
            self.entries.clear();
            self.synced_board = Some(doc.id.clone());
            self.synced_rev = doc.revision;
            self.synced_len = doc.nodes.len();
        }
        if let Some(&cached) = self.entries.get(node_id) {
            return cached;
        }
        let html_hash = html.and_then(|raw| (!raw.trim().is_empty()).then(|| fnv1a_str(raw)));
        let has_snapshot = snapshot_data_url.is_some_and(is_safe_raster_snapshot_url);
        let entry = (html_hash, has_snapshot);
        self.entries.insert(node_id.to_owned(), entry);
        entry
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

#[derive(Debug, Default)]
struct WidgetSnapshotCache {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    entries: FastMap<String, Option<SharedStr>>,
}

impl WidgetSnapshotCache {
    fn sync_doc(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return;
        }
        self.entries.clear();
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    fn resolve(&mut self, node_id: &str, raw_url: Option<&str>) -> Option<SharedStr> {
        let url = raw_url?;
        if let Some(cached) = self.entries.get(node_id) {
            return cached.clone();
        }
        let resolved = is_safe_raster_snapshot_url(url).then(|| SharedStr::from(url));
        self.entries.insert(node_id.to_owned(), resolved.clone());
        resolved
    }
}

/// Reusable per-frame descriptor deduplication state kept inside `FrameScratch` / `FrameBuffers`.
#[derive(Debug, Default)]
pub(crate) struct ImageAssetDedup {
    index_by_hash: FastMap<u64, usize>,
    used_texture_ids: FastSet<u32>,
    snap_cache: WidgetSnapshotCache,
}

impl ImageAssetDedup {
    pub(crate) fn clear(&mut self) {
        self.index_by_hash.clear();
        self.used_texture_ids.clear();
    }

    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc) {
        self.snap_cache.sync_doc(doc);
    }

    pub(crate) fn resolve_widget_snapshot(
        &mut self,
        node_id: &str,
        raw_url: Option<&str>,
    ) -> Option<SharedStr> {
        self.snap_cache.resolve(node_id, raw_url)
    }
}

pub(super) struct AssetKeySpec<'a> {
    pub(super) kind: ImageAssetKind,
    pub(super) node_id: Option<&'a str>,
    pub(super) sha256: Option<&'a str>,
    pub(super) mime: Option<&'a str>,
    pub(super) page_index: Option<u32>,
    pub(super) data_url: Option<SharedStr>,
    pub(super) world_width: f64,
    pub(super) world_height: f64,
    pub(super) target_px_w: u32,
    pub(super) target_px_h: u32,
}

fn hash_asset_key(spec: &AssetKeySpec<'_>) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    fnv1a_step(&mut h, &[kind_tag(spec.kind)]);
    fnv1a_opt_str(&mut h, spec.node_id);
    if let Some(sha) = spec.sha256 {
        fnv1a_opt_str(&mut h, Some(sha));
    } else if let Some(url) = &spec.data_url {
        fnv1a_step(&mut h, &[2]);
        fnv1a_step(&mut h, &url.hash64().to_le_bytes());
    } else {
        fnv1a_step(&mut h, &[0]);
    }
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
        && desc.data_url == spec.data_url
        && desc.target_px_w == spec.target_px_w
        && desc.target_px_h == spec.target_px_h
}

pub(super) fn allocate_texture_id(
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
        fnv1a_opt_str(&mut h, desc.node_id.as_deref());
        let url_hash = desc.data_url.as_ref().map_or(0, SharedStr::hash64);
        fnv1a_step(&mut h, &url_hash.to_le_bytes());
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
