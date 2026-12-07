//! Quantized floating-origin anchor & 1.5× padded-window retained static/dynamic GPU scene cache.
//!
//! Static scene geometry (sections, cards, committed ink, connectors, media, widgets) is packed
//! once relative to `scene_anchor: Vec2` into the prefix `0..static_len` of `FrameBuffers`.
//! On pan (within the 1.5× padded window), wet-ink drawing, 120Hz drag/resize/rotate (excluding
//! active gesture IDs once on gesture start), hover, peer presence, and idle frames, the static
//! prefix is preserved with zero CPU repacking and zero static GPU buffer uploads; only the tiny
//! dynamic tail (`static_len..total_len`) is repacked and sub-uploaded.

use super::cache::{FastSet, Fnv1aHasher};
use super::cull::{collect_frame_nodes, evaluate_visible_node};
use super::{FrameBuffers, VisibleNode};
use crate::frame::{DRAW_OP_FLOATS, FrameInput};
use crate::pack_media::MediaAssetStatus;
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::spatial::SpatialIndex;
use crate::state::{InlineEditState, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use core::hash::{Hash, Hasher};
use std::collections::{BTreeSet, HashMap};

/// Rebase `scene_anchor` whenever `|camera.origin - scene_anchor|` exceeds this world distance,
/// preserving sub-millipixel `f32` precision across infinite-canvas `f64` coordinates.
pub(crate) const MAX_ANCHOR_DRIFT: f64 = 16_384.0;

/// Margin fraction added on each side of `view_world` (`0.25` => `1.5×` width × `1.5×` height).
pub(crate) const STATIC_PAD_FRACTION: f64 = 0.25;

/// Maximum zoom ratio drift (`1.12×`, strictly tighter than photo LOD's `1.15×` hysteresis)
/// within which smooth pinch/wheel zoom reuses the retained static GPU scene with zero repacking.
pub(crate) const ZOOM_REUSE_RATIO: f64 = 1.12;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct StaticSceneKey {
    board_id: String,
    doc_rev: u64,
    doc_len: usize,
    text_rev: u64,
    font_gen: u64,
    slug_epoch: u64,
    ink_lod_tier: u8,
    dpr_bits: u64,
    is_dark: bool,
    html_in_canvas_enabled: bool,
    editing_id: Option<NodeId>,
    interacting_widget: Option<NodeId>,
    inline_edit: InlineEditState,
    selection_hash: u64,
    paused_widgets_hash: u64,
    media_error_statuses_hash: u64,
    favicons_epoch: u64,
    dimmed_hash: u64,
    excluded_hash: u64,
    excluded_len: usize,
}

#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct StaticPrefixLens {
    pub(crate) rect_floats: usize,
    pub(crate) ink_floats: usize,
    pub(crate) draw_ops: usize,
    pub(crate) glyph_floats: usize,
    pub(crate) image_quad_floats: usize,
    pub(crate) image_assets: usize,
    pub(crate) overlay_draw_op_start: Option<usize>,
    pub(crate) isolated_passes: usize,
    pub(crate) needed_fallback_scripts: u32,
    pub(crate) last_static_draw_op: Option<[f32; DRAW_OP_FLOATS]>,
}

#[derive(Debug, Default)]
pub(crate) struct RetainedSceneState {
    valid: bool,
    key: StaticSceneKey,
    scene_anchor: Vec2,
    static_zoom: f64,
    padded_world: Rect,
    static_epoch: u64,
    last_all_media_hash: u64,
    pending_all_media_hash: u64,
    prefix: StaticPrefixLens,
    excluded_ids: FastSet<NodeId>,
    excluded_ordered: Vec<NodeId>,
    static_widget_ids: Vec<NodeId>,
    widget_scratch: Vec<NodeId>,
}

impl RetainedSceneState {
    pub(crate) const fn static_epoch(&self) -> u64 {
        self.static_epoch
    }

    pub(crate) const fn prefix(&self) -> StaticPrefixLens {
        self.prefix
    }

    pub(crate) const fn scene_anchor(&self) -> Vec2 {
        self.scene_anchor
    }

    pub(crate) fn excluded_ids(&self) -> &FastSet<NodeId> {
        &self.excluded_ids
    }

    pub(crate) fn excluded_ordered(&self) -> &[NodeId] {
        &self.excluded_ordered
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "bounded anchor delta to f32 uniform"
    )]
    pub(crate) fn anchor_offset_rel(&self, camera_origin: Vec2) -> [f32; 2] {
        let dx = self.scene_anchor.x - camera_origin.x;
        let dy = self.scene_anchor.y - camera_origin.y;
        [
            if dx.is_finite() { dx as f32 } else { 0.0 },
            if dy.is_finite() { dy as f32 } else { 0.0 },
        ]
    }

    /// Refresh `excluded_ids` (actively transformed/erased local or remote nodes plus bound
    /// connectors) and compute the `StaticSceneKey` for this frame.
    pub(crate) fn prepare_key<T: TextCrdt>(
        &mut self,
        input: &FrameInput<'_, T>,
        slug_epoch: u64,
        zoom: f64,
    ) -> StaticSceneKey {
        self.collect_excluded_ids(input.doc, input.tool, input.peers);
        let editing_id = match input.tool {
            ToolState::EditingText { node_id, .. } => Some(node_id.clone()),
            _ => None,
        };
        let interacting_widget = match input.tool {
            ToolState::InteractingWidget { node_id } => Some(node_id.clone()),
            _ => None,
        };
        let font_gen = input.layout.map_or(0, |(_, g)| g);
        let dpr = if input.dpr.is_finite() && input.dpr > 0.0 {
            input.dpr
        } else {
            1.0
        };
        let (media_error_statuses_hash, all_media_hash) = hash_media_statuses(input.media_statuses);
        self.pending_all_media_hash = all_media_hash;
        StaticSceneKey {
            board_id: input.doc.id.0.clone(),
            doc_rev: input.doc.revision,
            doc_len: input.doc.nodes.len(),
            text_rev: input.text.text_revision(),
            font_gen,
            slug_epoch,
            ink_lod_tier: crate::ink::InkLodTier::from_zoom(zoom) as u8,
            dpr_bits: dpr.to_bits(),
            is_dark: input.is_dark,
            html_in_canvas_enabled: input.html_in_canvas_enabled,
            editing_id,
            interacting_widget,
            inline_edit: input.inline_edit.clone(),
            selection_hash: hash_node_id_set(input.selection),
            paused_widgets_hash: hash_node_id_set(input.paused_widgets),
            media_error_statuses_hash,
            favicons_epoch: input.favicons.epoch(),
            dimmed_hash: hash_dimmed_ids(input.tool, input.peers),
            excluded_hash: hash_node_id_slice(&self.excluded_ordered),
            excluded_len: self.excluded_ordered.len(),
        }
    }

    pub(crate) fn reuse_static_buffers(
        &mut self,
        bufs: &mut FrameBuffers,
        media_statuses: &HashMap<(String, Option<u32>), MediaAssetStatus>,
    ) {
        bufs.rollback_to_static(&self.prefix);
        if self.last_all_media_hash != self.pending_all_media_hash {
            crate::pack_media::patch_static_image_quad_statuses(
                &mut bufs.image_quad_floats,
                &bufs.image_assets,
                media_statuses,
            );
            self.last_all_media_hash = self.pending_all_media_hash;
        }
    }

    pub(crate) fn can_reuse(
        &self,
        next_key: &StaticSceneKey,
        view_world: Rect,
        camera_origin: Vec2,
        zoom: f64,
    ) -> bool {
        if !self.valid || self.key != *next_key || self.static_zoom <= 0.0 {
            return false;
        }
        let zoom_ok = zoom <= self.static_zoom * ZOOM_REUSE_RATIO
            && self.static_zoom <= zoom * ZOOM_REUSE_RATIO;
        if !zoom_ok {
            return false;
        }
        let dx = (camera_origin.x - self.scene_anchor.x).abs();
        let dy = (camera_origin.y - self.scene_anchor.y).abs();
        dx <= MAX_ANCHOR_DRIFT
            && dy <= MAX_ANCHOR_DRIFT
            && rect_contains(self.padded_world, view_world)
    }

    /// Begin a static rebuild anchored at `(origin, zoom)`.
    /// Uses exact `view_world` on cold load and zoom-in (where `view_world` stays inside the
    /// prior window), and expands to a 1.5× padded window whenever `view_world` exits the prior
    /// window on the same board (panning or zooming out) so subsequent motion frames hit zero
    /// repacks.
    pub(crate) fn begin_rebuild(
        &mut self,
        key: StaticSceneKey,
        view_world: Rect,
        origin: Vec2,
        zoom: f64,
    ) {
        let exited_window = self.valid
            && self.key.board_id == key.board_id
            && !rect_contains(self.padded_world, view_world);
        let pad_fraction = if exited_window {
            STATIC_PAD_FRACTION
        } else {
            0.0
        };
        self.key = key;
        self.last_all_media_hash = self.pending_all_media_hash;
        self.scene_anchor = origin;
        self.static_zoom = zoom;
        self.padded_world = expand_world_rect(view_world, pad_fraction);
        self.static_widget_ids.clear();
        self.valid = false;
    }

    /// Record the immutable static prefix lengths and bump `static_epoch`.
    pub(crate) fn finish_rebuild(
        &mut self,
        bufs: &mut FrameBuffers,
        isolated_passes: usize,
        visible: &[VisibleNode<'_>],
    ) {
        self.static_widget_ids.clear();
        for vn in visible {
            if matches!(vn.node.kind, NodeKind::Widget { .. }) {
                self.static_widget_ids.push(vn.node.id.clone());
            }
        }
        bufs.image_dedup.checkpoint_static();
        self.prefix = StaticPrefixLens {
            rect_floats: bufs.rect_floats.len(),
            ink_floats: bufs.ink_floats.len(),
            draw_ops: bufs.draw_ops.len(),
            glyph_floats: bufs.glyph_floats.len(),
            image_quad_floats: bufs.image_quad_floats.len(),
            image_assets: bufs.image_assets.len(),
            overlay_draw_op_start: bufs.overlay_draw_op_start,
            isolated_passes,
            needed_fallback_scripts: bufs.needed_fallback_scripts,
            last_static_draw_op: bufs.draw_ops.last_chunk::<DRAW_OP_FLOATS>().copied(),
        };
        self.static_epoch = self.static_epoch.saturating_add(1).max(1);
        self.valid = true;
    }

    pub(crate) fn padded_world(&self) -> Rect {
        self.padded_world
    }

    /// Collect all widget IDs to evaluate in the dynamic header/paused-border pass.
    pub(crate) fn collect_dynamic_widget_nodes<'a>(
        &mut self,
        doc: &'a BoardDoc,
    ) -> Vec<VisibleNode<'a>> {
        self.widget_scratch.clear();
        self.widget_scratch
            .extend(self.static_widget_ids.iter().cloned());
        for id in &self.excluded_ordered {
            if doc
                .nodes
                .get(id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. }))
            {
                self.widget_scratch.push(id.clone());
            }
        }
        let mut out = Vec::with_capacity(self.widget_scratch.len());
        for id in &self.widget_scratch {
            if let Some(node) = doc.nodes.get(id) {
                out.push(VisibleNode {
                    node,
                    card_layout: None,
                });
            }
        }
        out
    }

    fn collect_excluded_ids(&mut self, doc: &BoardDoc, tool: &ToolState, peers: &PeerTracker) {
        self.excluded_ids.clear();
        self.excluded_ordered.clear();
        match tool {
            ToolState::Dragging(d) => {
                for id in d.originals.keys() {
                    self.excluded_ids.insert(id.clone());
                }
                if let Some(ac) = &d.alt_clones {
                    for id in ac.clones.keys() {
                        self.excluded_ids.insert(id.clone());
                    }
                }
            }
            ToolState::Resizing(r) => {
                for id in r.originals.keys() {
                    self.excluded_ids.insert(id.clone());
                }
            }
            ToolState::Rotating(r) => {
                for id in r.originals.keys() {
                    self.excluded_ids.insert(id.clone());
                }
            }
            ToolState::DraggingConnectorEnd(st) => {
                self.excluded_ids.insert(st.node_id.clone());
            }
            _ => {}
        }
        peers.for_each_active_pose_id(|id| {
            self.excluded_ids.insert(id.clone());
        });
        if self.excluded_ids.is_empty() {
            return;
        }
        // Any connector bound to an excluded node moves dynamically with it.
        let mut bound_conns: Vec<NodeId> = Vec::new();
        for node in doc.nodes.values() {
            if let NodeKind::Connector { start, end, .. } = &node.kind {
                let touches = start
                    .bound_node_id()
                    .is_some_and(|tid| self.excluded_ids.contains(tid))
                    || end
                        .bound_node_id()
                        .is_some_and(|tid| self.excluded_ids.contains(tid));
                if touches && !self.excluded_ids.contains(&node.id) {
                    bound_conns.push(node.id.clone());
                }
            }
        }
        for id in bound_conns {
            self.excluded_ids.insert(id);
        }
        self.excluded_ordered
            .extend(self.excluded_ids.iter().cloned());
        sort_ids_in_scene_order(doc, &mut self.excluded_ordered);
    }
}

/// Evaluate the excluded (actively manipulated) nodes for the dynamic overlay pass.
pub(crate) fn collect_dynamic_excluded_nodes<'a, T: TextCrdt>(
    excluded_ordered: &[NodeId],
    scene: &EffectiveScene<'a>,
    memo_text: &crate::layout_cache::PerFrameTextMemo<'_, T>,
    view: (Rect, f64),
) -> Vec<VisibleNode<'a>> {
    let mut out = Vec::with_capacity(excluded_ordered.len());
    for id in excluded_ordered {
        let Some(node) = scene.doc.nodes.get(id) else {
            continue;
        };
        if let Some(vis) = evaluate_visible_node(node, scene, memo_text, view) {
            out.push(vis);
        }
    }
    out
}

/// Collect static nodes inside `padded_world` excluding `excluded_ids`, plus offscreen media prefetch.
pub(crate) fn collect_static_nodes<'a, T: TextCrdt>(
    spatial: &SpatialIndex,
    candidate_ranks: &[u32],
    excluded: &FastSet<NodeId>,
    scene: &EffectiveScene<'_>,
    ctx: (
        &crate::layout_cache::PerFrameTextMemo<'_, T>,
        &'a BoardDoc,
        Rect,
        f64,
    ),
) -> (Vec<VisibleNode<'a>>, Vec<&'a Node>) {
    let (mut visible, offscreen_media) = collect_frame_nodes(spatial, candidate_ranks, scene, ctx);
    if !excluded.is_empty() {
        visible.retain(|vn| !excluded.contains(&vn.node.id));
    }
    (visible, offscreen_media)
}

fn scene_order_key<'a>(id: &'a NodeId, n: Option<&'a Node>) -> (usize, &'a str, &'a str) {
    match n {
        Some(node) => (
            usize::from(!matches!(node.kind, NodeKind::Section { .. })),
            node.z_order.as_str(),
            id.0.as_str(),
        ),
        None => (2_usize, "", id.0.as_str()),
    }
}

fn sort_ids_in_scene_order(doc: &BoardDoc, ids: &mut [NodeId]) {
    ids.sort_by(|a, b| {
        scene_order_key(a, doc.nodes.get(a)).cmp(&scene_order_key(b, doc.nodes.get(b)))
    });
}

fn expand_world_rect(view: Rect, pad_fraction: f64) -> Rect {
    let px = (view.width * pad_fraction).max(0.0);
    let py = (view.height * pad_fraction).max(0.0);
    Rect::new(
        view.x - px,
        view.y - py,
        view.width + px * 2.0,
        view.height + py * 2.0,
    )
}

fn rect_contains(outer: Rect, inner: Rect) -> bool {
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner.x + inner.width <= outer.x + outer.width
        && inner.y + inner.height <= outer.y + outer.height
}

fn hash_node_id_set(set: &BTreeSet<NodeId>) -> u64 {
    let mut h = Fnv1aHasher::new();
    set.len().hash(&mut h);
    for id in set {
        id.0.hash(&mut h);
    }
    h.finish()
}

fn hash_node_id_slice(ids: &[NodeId]) -> u64 {
    let mut h = Fnv1aHasher::new();
    ids.len().hash(&mut h);
    for id in ids {
        id.0.hash(&mut h);
    }
    h.finish()
}

fn hash_dimmed_ids(tool: &ToolState, peers: &PeerTracker) -> u64 {
    let mut acc = 0_u64;
    let mut count = 0_u64;
    if let ToolState::Erasing(e) = tool {
        for id in &e.pending_removals {
            let mut h = Fnv1aHasher::new();
            id.0.hash(&mut h);
            acc ^= h.finish().rotate_left(11);
            count = count.saturating_add(1);
        }
    }
    peers.for_each_dimmed_id(|id| {
        let mut h = Fnv1aHasher::new();
        id.0.hash(&mut h);
        acc ^= h.finish().rotate_left(17);
        count = count.saturating_add(1);
    });
    acc ^ count.wrapping_mul(0x9e37_79b9_7f4a_7c15)
}

/// Returns `(error_only_hash, all_statuses_hash)` in a single pass.
/// Only `Missing`/`Error` statuses alter static fallback labels; `Loading <-> Loaded` patches quad bits in place.
fn hash_media_statuses(map: &HashMap<(String, Option<u32>), MediaAssetStatus>) -> (u64, u64) {
    let mut all_acc = (map.len() as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let mut err_acc = 0_u64;
    let mut err_count = 0_u64;
    for ((sha, page), status) in map {
        let mut h = Fnv1aHasher::new();
        sha.hash(&mut h);
        page.hash(&mut h);
        status.as_u32().hash(&mut h);
        let mixed = h.finish().rotate_left(7);
        all_acc ^= mixed;
        if matches!(status, MediaAssetStatus::Missing | MediaAssetStatus::Error) {
            err_acc ^= mixed;
            err_count = err_count.saturating_add(1);
        }
    }
    (
        err_acc ^ err_count.wrapping_mul(0x9e37_79b9_7f4a_7c15),
        all_acc,
    )
}
