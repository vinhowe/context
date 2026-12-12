//! Quantized floating-origin anchor & 1.5× padded-window retained static/dynamic GPU scene cache.
//!
//! Static scene geometry (sections, cards, committed ink, connectors, media, widgets) is packed
//! once relative to `scene_anchor: Vec2` into the prefix `0..static_len` of `FrameBuffers`.
//! On pan (within the 1.5× padded window), wet-ink drawing, 120Hz drag/resize/rotate (excluding
//! active gesture IDs once on gesture start), hover, peer presence, and idle frames, the static
//! prefix is preserved with zero CPU repacking and zero static GPU buffer uploads; only the tiny
//! dynamic tail (`static_len..total_len`) is repacked and sub-uploaded.

use super::cache::FastSet;
use super::cull::{collect_static_entries, evaluate_visible_node};
pub(crate) use super::retained_key::StaticSceneKey;
use super::{FrameBuffers, StaticEntry, VisibleNode};
use crate::frame::{DRAW_OP_FLOATS, FrameInput};
use crate::ink::InkTessCache;
use crate::pack_media::MediaAssetStatus;
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::spatial::SpatialIndex;
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::HashMap;

/// Rebase `scene_anchor` whenever `|camera.origin - scene_anchor|` exceeds this world distance,
/// preserving sub-millipixel `f32` precision across infinite-canvas `f64` coordinates.
pub(crate) const MAX_ANCHOR_DRIFT: f64 = 16_384.0;

/// Margin fraction added on each side of `view_world` (`0.25` => `1.5×` width × `1.5×` height).
pub(crate) const STATIC_PAD_FRACTION: f64 = 0.25;

/// Maximum mid-gesture zoom ratio drift (`1.45×`) within which smooth pinch/wheel zoom reuses
/// the retained static GPU scene with zero repacking (bounded further by `InkLodTier` transitions,
/// `padded_world` containment, and `ZOOM_SETTLE_SECS` snap-on-settle for exact chrome/LOD at rest).
pub(crate) const ZOOM_REUSE_RATIO: f64 = 1.45;

/// Idle duration after smooth zoom stops before snapping the retained static scene to exact zoom
/// (crisp 1px card hairlines, section/connector pills, and exact resting photo/PDF LOD buckets).
pub(crate) const ZOOM_SETTLE_SECS: f64 = 0.14;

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
    last_observed_zoom: f64,
    zoom_drift_elapsed_secs: f64,
    padded_world: Rect,
    static_epoch: u64,
    static_layout_epoch: u64,
    static_rank_watermark: usize,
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

    pub(crate) const fn key_doc_rev(&self) -> u64 {
        self.key.doc_rev
    }

    pub(crate) const fn static_rank_watermark(&self) -> usize {
        self.static_rank_watermark
    }

    pub(crate) const fn pending_all_media_hash(&self) -> u64 {
        self.pending_all_media_hash
    }

    /// Clear retained static validity when switching to tile-pyramid compositing so a later
    /// fallback to direct vector rendering always performs a fresh static build.
    pub(crate) fn enter_tiled_composite(&mut self, origin: Vec2) {
        self.valid = false;
        self.scene_anchor = origin;
        self.prefix = StaticPrefixLens::default();
        self.static_widget_ids.clear();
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
        let (key, all_media_hash) =
            StaticSceneKey::compute(input, slug_epoch, zoom, &self.excluded_ordered);
        self.pending_all_media_hash = all_media_hash;
        key
    }

    pub(crate) fn reuse_static_buffers(
        &mut self,
        bufs: &mut FrameBuffers,
        media_statuses: &HashMap<(String, Option<u32>), MediaAssetStatus>,
        zoom: f64,
    ) {
        if zoom.to_bits() != self.last_observed_zoom.to_bits() {
            self.last_observed_zoom = zoom;
            self.zoom_drift_elapsed_secs = 0.0;
        }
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

    /// Step peer presence and smooth-zoom settle timer together (`0` when completely idle).
    pub(crate) fn step_zoom(
        &mut self,
        peers: &mut PeerTracker,
        raw_zoom: f64,
        dt_secs: f64,
    ) -> crate::presence::PresenceStep {
        let mut step = peers.step(dt_secs);
        let zoom = canvas_math::Camera::clamped_zoom(raw_zoom);
        if !self.valid || self.static_zoom <= 0.0 || (zoom - self.static_zoom).abs() <= 1e-9 {
            self.zoom_drift_elapsed_secs = 0.0;
            return step;
        }
        if zoom.to_bits() != self.last_observed_zoom.to_bits() {
            self.last_observed_zoom = zoom;
            self.zoom_drift_elapsed_secs = 0.0;
            step.zoom_settling = true;
            return step;
        }
        let dt = if dt_secs.is_finite() {
            dt_secs.clamp(0.0, 0.2)
        } else {
            0.0
        };
        self.zoom_drift_elapsed_secs += dt;
        if self.zoom_drift_elapsed_secs >= ZOOM_SETTLE_SECS {
            self.valid = false;
            self.zoom_drift_elapsed_secs = 0.0;
            step.scene_moved = true;
        } else {
            step.zoom_settling = true;
        }
        step
    }

    pub(crate) fn can_reuse(
        &self,
        next_key: &StaticSceneKey,
        view_world: Rect,
        camera_origin: Vec2,
        zoom: f64,
    ) -> bool {
        self.valid
            && self.key == *next_key
            && self.geometry_reusable(view_world, camera_origin, zoom)
    }

    pub(crate) fn can_append_delta_ink(
        &self,
        next_key: &StaticSceneKey,
        spatial: &SpatialIndex,
        view: (Rect, Vec2, f64),
    ) -> bool {
        let (view_world, camera_origin, zoom) = view;
        self.valid
            && next_key.doc_rev > self.key.doc_rev
            && self.static_layout_epoch == spatial.layout_epoch()
            && self.key.matches_ignoring_doc(next_key)
            && self.geometry_reusable(view_world, camera_origin, zoom)
    }

    fn geometry_reusable(&self, view_world: Rect, camera_origin: Vec2, zoom: f64) -> bool {
        if self.static_zoom <= 0.0 {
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

    /// Begin a static rebuild anchored at `(origin, zoom)`, keeping `scene_anchor` sticky within
    /// `MAX_ANCHOR_DRIFT` on the same board so pre-packed `InkTessCache` segments stream via raw `memcpy`.
    pub(crate) fn begin_rebuild(
        &mut self,
        key: StaticSceneKey,
        view_world: Rect,
        origin: Vec2,
        zoom: f64,
    ) {
        let same_board = self.static_epoch > 0 && self.key.board_id == key.board_id;
        let exited_window =
            self.valid && same_board && !rect_contains(self.padded_world, view_world);
        let pad_fraction = if exited_window {
            STATIC_PAD_FRACTION
        } else {
            0.0
        };
        let keep_anchor = same_board
            && (origin.x - self.scene_anchor.x).abs() <= MAX_ANCHOR_DRIFT
            && (origin.y - self.scene_anchor.y).abs() <= MAX_ANCHOR_DRIFT;
        self.key = key;
        self.last_all_media_hash = self.pending_all_media_hash;
        if !keep_anchor {
            self.scene_anchor = origin;
        }
        self.static_zoom = zoom;
        self.last_observed_zoom = zoom;
        self.zoom_drift_elapsed_secs = 0.0;
        self.padded_world = expand_world_rect(view_world, pad_fraction);
        self.static_widget_ids.clear();
        self.valid = false;
    }

    /// Record the immutable static prefix lengths and bump `static_epoch`.
    pub(crate) fn finish_rebuild(
        &mut self,
        bufs: &mut FrameBuffers,
        isolated_passes: usize,
        visible: &[StaticEntry<'_>],
        spatial_watermark: (u64, usize),
    ) {
        self.static_widget_ids.clear();
        for entry in visible {
            if let StaticEntry::Node(vn) = entry
                && matches!(vn.node.kind, NodeKind::Widget { .. })
            {
                self.static_widget_ids.push(vn.node.id.clone());
            }
        }
        bufs.image_dedup.checkpoint_static();
        self.static_layout_epoch = spatial_watermark.0;
        self.static_rank_watermark = spatial_watermark.1;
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

    pub(crate) fn commit_appended_static(
        &mut self,
        key: StaticSceneKey,
        rank_watermark: usize,
        state: (&FrameBuffers, usize, Option<[f32; DRAW_OP_FLOATS]>),
    ) {
        let (bufs, isolated_passes, last_static_draw_op) = state;
        self.key = key;
        self.static_rank_watermark = rank_watermark;
        self.prefix.ink_floats = bufs.ink_floats.len();
        self.prefix.draw_ops = bufs.draw_ops.len();
        self.prefix.isolated_passes = isolated_passes;
        self.prefix.last_static_draw_op = last_static_draw_op;
        self.static_epoch = self.static_epoch.saturating_add(1).max(1);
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
                    rank: None,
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
        if let Some(vis) = evaluate_visible_node(node, None, scene, memo_text, view) {
            out.push(vis);
        }
    }
    out
}

/// Collect static entries inside `padded_world` excluding `excluded_ids`, plus offscreen media prefetch.
pub(crate) fn collect_static_nodes<'a, T: TextCrdt>(
    spatial: &mut SpatialIndex,
    candidate_ranks: &[u32],
    filters: (&FastSet<NodeId>, &mut InkTessCache),
    scene: &EffectiveScene<'_>,
    ctx: (
        &crate::layout_cache::PerFrameTextMemo<'_, T>,
        &'a BoardDoc,
        Rect,
        Camera,
    ),
) -> (Vec<StaticEntry<'a>>, Vec<&'a Node>) {
    collect_static_entries(spatial, candidate_ranks, filters, scene, ctx)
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

impl crate::CanvasEngine {
    /// Advance world-space critically-damped cursor springs, wet-ink playout, and smooth-zoom settle by `dt_secs`.
    pub fn step_presence(&mut self, dt_secs: f64) -> crate::presence::PresenceStep {
        let mut step = self
            .scratch
            .retained
            .step_zoom(&mut self.peers, self.camera.zoom, dt_secs);
        let (tiles_dirty, tiles_settling) = self.scratch.tile_planner.step(dt_secs);
        if tiles_dirty {
            step.scene_moved = true;
        }
        if tiles_settling {
            step.zoom_settling = true;
        }
        step
    }
}
