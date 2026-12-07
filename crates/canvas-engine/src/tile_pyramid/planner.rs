//! Sans-IO Sparse Quadtree Tile Pyramid planner: complexity hysteresis, delta invalidation,
//! LSM hot-stroke buffering, and budgeted center-first baking.

use super::pool::TileSlotPool;
use super::{
    HOT_COMPACT_SETTLE_SECS, MAX_BAKE_TILES_PER_FRAME, MAX_HOT_UNCOMPACTED_INKS,
    TILE_ENTER_PRIMITIVES, TILE_EXIT_PRIMITIVES, TILE_PX, TileBakeSpec, TileCompositeQuad, TileKey,
    choose_pool_fitting_level, pack_tile_quad_floats, tile_world_rect, tile_world_size,
};
use crate::frame::FrameInput;
use crate::pack_media::MediaAssetStatus;
use crate::pack_viewport::cache::{FastMap, FastSet};
use crate::pack_viewport::retained::StaticSceneKey;
use crate::spatial::SpatialIndex;
use canvas_math::Rect;
use canvas_schema::{NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::HashMap;

/// Node-count threshold above which a single tile bake consumes the entire frame bake budget
/// so two heavy macro tiles never stack CPU/GPU execution in one 120 Hz frame.
const HEAVY_TILE_NODE_THRESHOLD: usize = 1_200;

type MediaStatusMap = HashMap<(String, Option<u32>), MediaAssetStatus>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TilePlanOutcome {
    /// Render static geometry directly via retained vector buffers (may still have background bakes).
    DirectVector,
    /// Composite cached GPU tile quads covering 100% of `view_world`, drawing only the LSM hot layer on top.
    CompositeTiles,
}

/// Non-document, zoom-independent signature whose change invalidates all cached tile pixels.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct TileEnvSig {
    board_id: String,
    text_rev: u64,
    font_gen: u64,
    slug_epoch: u64,
    dpr_bits: u64,
    is_dark: bool,
    html_in_canvas_enabled: bool,
    editing_id: Option<NodeId>,
    interacting_widget: Option<NodeId>,
    selection_hash: u64,
    paused_widgets_hash: u64,
    favicons_epoch: u64,
    dimmed_hash: u64,
}

impl TileEnvSig {
    fn from_static_key(k: &StaticSceneKey) -> Self {
        Self {
            board_id: k.board_id.clone(),
            text_rev: k.text_rev,
            font_gen: k.font_gen,
            slug_epoch: k.slug_epoch,
            dpr_bits: k.dpr_bits,
            is_dark: k.is_dark,
            html_in_canvas_enabled: k.html_in_canvas_enabled,
            editing_id: k.editing_id.clone(),
            interacting_widget: k.interacting_widget.clone(),
            selection_hash: k.selection_hash,
            paused_widgets_hash: k.paused_widgets_hash,
            favicons_epoch: k.favicons_epoch,
            dimmed_hash: k.dimmed_hash,
        }
    }
}

/// Pure Sans-IO planner for the fixed-capacity Sparse Quadtree Tile Pyramid.
#[derive(Debug, Default)]
pub(crate) struct TilePyramidPlanner {
    pool: TileSlotPool,
    active: bool,
    env_sig: TileEnvSig,
    synced_doc_rev: u64,
    synced_doc_len: usize,
    synced_layout_epoch: u64,
    last_excluded: FastSet<NodeId>,
    last_media_statuses: FastMap<(String, Option<u32>), MediaAssetStatus>,
    hot_ink_ids: Vec<NodeId>,
    hot_ink_set: FastSet<NodeId>,
    hot_settle_secs: f64,
    pending_hot_compact: bool,
    pending_bakes: Vec<TileBakeSpec>,
    pending_baked_mask: u8,
    composite_quads: Vec<TileCompositeQuad>,
    composite_floats: Vec<f32>,
    has_more_dirty_visible: bool,
}

impl TilePyramidPlanner {
    /// Configure the host GPU `texture_2d_array` layer count (`0` disables the tile pyramid).
    pub(crate) fn set_capacity(&mut self, capacity: u16) {
        if self.pool.set_capacity(capacity) {
            self.active = false;
            self.clear_runtime_buffers();
        }
    }

    /// Force-invalidate every tile layer (e.g. after WebGPU device loss or format switch).
    pub(crate) fn invalidate_all(&mut self) {
        self.pool.invalidate_all();
        self.clear_runtime_buffers();
    }

    fn clear_runtime_buffers(&mut self) {
        self.hot_ink_ids.clear();
        self.hot_ink_set.clear();
        self.hot_settle_secs = 0.0;
        self.pending_hot_compact = false;
        self.pending_bakes.clear();
        self.pending_baked_mask = 0;
        self.composite_quads.clear();
        self.composite_floats.clear();
        self.has_more_dirty_visible = false;
    }

    #[must_use]
    pub(crate) const fn is_active(&self) -> bool {
        self.active && self.pool.capacity() > 0
    }

    #[must_use]
    pub(crate) fn pending_bakes(&self) -> &[TileBakeSpec] {
        &self.pending_bakes
    }

    #[must_use]
    pub(crate) fn composite_floats(&self) -> &[f32] {
        &self.composite_floats
    }

    #[must_use]
    pub(crate) fn hot_ink_ids(&self) -> &[NodeId] {
        &self.hot_ink_ids
    }

    #[must_use]
    pub(crate) fn hot_ink_set(&self) -> &FastSet<NodeId> {
        &self.hot_ink_set
    }

    #[must_use]
    pub(crate) const fn has_more_dirty_visible(&self) -> bool {
        self.has_more_dirty_visible
    }

    /// Advance hot-stroke settle compaction; returns `(scene_moved, settling)`.
    pub(crate) fn step(&mut self, dt_secs: f64) -> (bool, bool) {
        if !self.is_active() {
            return (false, false);
        }
        let dt = if dt_secs.is_finite() {
            dt_secs.clamp(0.0, 0.2)
        } else {
            0.0
        };
        if !self.hot_ink_ids.is_empty() {
            self.hot_settle_secs += dt;
            if self.hot_settle_secs >= HOT_COMPACT_SETTLE_SECS {
                self.pending_hot_compact = true;
                self.hot_settle_secs = 0.0;
            }
        }
        (
            self.has_more_dirty_visible || self.pending_hot_compact,
            !self.hot_ink_ids.is_empty(),
        )
    }

    /// Record that the host actually prepared/consumed pending bake `bake_idx`.
    pub(crate) fn mark_pending_bake_prepared(&mut self, bake_idx: usize) {
        if let Ok(shift) = u32::try_from(bake_idx)
            && shift < 8
        {
            self.pending_baked_mask |= 1_u8 << shift;
        }
    }

    /// Revert any scheduled-but-unprepared tile slots back to `ready = false` so unbaked GPU layers
    /// can never be composited as blank holes.
    fn clear_pending_bakes_reverting_unprepared(&mut self) {
        for (idx, spec) in self.pending_bakes.drain(..).enumerate() {
            let baked = u32::try_from(idx)
                .is_ok_and(|s| s < 8 && (self.pending_baked_mask & (1_u8 << s)) != 0);
            if !baked {
                self.pool.mark_slot_unready(spec.layer, spec.key);
            }
        }
        self.pending_baked_mask = 0;
    }

    /// Update complexity-driven hysteresis after a direct-vector static build observes `static_prims`.
    pub(crate) fn observe_direct_static_primitives(&mut self, static_prims: usize) {
        if self.pool.capacity() == 0 {
            self.active = false;
            return;
        }
        if !self.active && static_prims >= TILE_ENTER_PRIMITIVES {
            self.active = true;
            self.has_more_dirty_visible = true;
        } else if self.active && static_prims < TILE_EXIT_PRIMITIVES {
            self.active = false;
            self.clear_pending_bakes_reverting_unprepared();
            self.composite_floats.clear();
            self.has_more_dirty_visible = false;
        }
    }

    /// Plan tile bakes & composite quads for one frame.
    pub(crate) fn plan_frame<T: TextCrdt>(
        &mut self,
        input: &FrameInput<'_, T>,
        spatial: &mut SpatialIndex,
        keys: (&StaticSceneKey, u64, &FastSet<NodeId>),
        view: (Rect, f64),
    ) -> TilePlanOutcome {
        let (static_key, media_all_hash, excluded) = keys;
        let (view_world, zoom) = view;
        self.clear_pending_bakes_reverting_unprepared();
        self.composite_quads.clear();
        self.composite_floats.clear();
        self.has_more_dirty_visible = false;

        if self.pool.capacity() == 0 || has_live_tile_blockers(input, spatial) {
            return TilePlanOutcome::DirectVector;
        }
        let _ = media_all_hash;
        self.sync_state(
            input.doc,
            spatial,
            (static_key, input.media_statuses, excluded),
        );
        if self.active
            && spatial.is_below_primitive_threshold(input.doc, view_world, TILE_EXIT_PRIMITIVES)
        {
            self.active = false;
        }
        if !self.active {
            return TilePlanOutcome::DirectVector;
        }

        let dpr = if input.dpr.is_finite() && input.dpr > 0.0 {
            input.dpr
        } else {
            1.0
        };
        let Some((level, range)) =
            choose_pool_fitting_level(view_world, zoom, dpr, self.pool.capacity())
        else {
            return TilePlanOutcome::DirectVector;
        };

        self.pool.advance_clock();
        let protected = self.pool.collect_protected(level, range);
        self.schedule_center_first_bakes(
            spatial,
            (level, range),
            (view_world, dpr, input.is_dark),
            &protected,
        );

        if self.pool.resolve_coverage(
            level,
            range,
            |rect| spatial.has_any_in_rect(rect),
            &mut self.composite_quads,
        ) {
            pack_tile_quad_floats(
                &self.composite_quads,
                input.camera.origin,
                &mut self.composite_floats,
            );
            TilePlanOutcome::CompositeTiles
        } else {
            self.has_more_dirty_visible = true;
            TilePlanOutcome::DirectVector
        }
    }

    fn sync_state(
        &mut self,
        doc: &BoardDoc,
        spatial: &SpatialIndex,
        keys: (&StaticSceneKey, &MediaStatusMap, &FastSet<NodeId>),
    ) {
        let (static_key, media_statuses, excluded) = keys;
        let next_env = TileEnvSig::from_static_key(static_key);
        if next_env != self.env_sig || spatial.layout_epoch() != self.synced_layout_epoch {
            self.invalidate_all();
            self.env_sig = next_env;
            self.synced_doc_rev = doc.revision;
            self.synced_doc_len = doc.nodes.len();
            self.synced_layout_epoch = spatial.layout_epoch();
            self.last_excluded.clone_from(excluded);
            self.last_media_statuses.clear();
            for (k, &v) in media_statuses {
                self.last_media_statuses.insert(k.clone(), v);
            }
            return;
        }
        self.pool.sync_media_status_deltas(
            doc,
            spatial,
            &mut self.last_media_statuses,
            media_statuses,
        );
        if self.pending_hot_compact {
            self.compact_hot_strokes(doc);
        }
        self.sync_excluded_diff(doc, excluded);
        if self.synced_doc_rev != doc.revision || self.synced_doc_len != doc.nodes.len() {
            self.sync_doc_deltas(doc, excluded);
        }
    }

    fn compact_hot_strokes(&mut self, doc: &BoardDoc) {
        self.pending_hot_compact = false;
        self.hot_settle_secs = 0.0;
        let ids = core::mem::take(&mut self.hot_ink_ids);
        self.hot_ink_set.clear();
        for id in ids {
            if let Some(node) = doc.nodes.get(&id) {
                self.pool.invalidate_world_rect(node.bounds);
            } else {
                self.invalidate_all();
                return;
            }
        }
    }

    fn sync_excluded_diff(&mut self, doc: &BoardDoc, excluded: &FastSet<NodeId>) {
        if self.last_excluded == *excluded {
            return;
        }
        let mut dirty_rects = Vec::new();
        for id in excluded.symmetric_difference(&self.last_excluded) {
            if let Some(node) = doc.nodes.get(id) {
                dirty_rects.push(node.bounds);
            } else {
                self.invalidate_all();
                self.last_excluded.clone_from(excluded);
                return;
            }
        }
        for rect in dirty_rects {
            self.pool.invalidate_world_rect(rect);
        }
        self.last_excluded.clone_from(excluded);
    }

    fn sync_doc_deltas(&mut self, doc: &BoardDoc, excluded: &FastSet<NodeId>) {
        let prev_rev = self.synced_doc_rev;
        self.synced_doc_rev = doc.revision;
        self.synced_doc_len = doc.nodes.len();
        let Some(deltas) = doc.deltas_since(prev_rev) else {
            self.invalidate_all();
            return;
        };
        if deltas.is_empty() || self.try_buffer_hot_ink_deltas(doc, deltas, excluded) {
            return;
        }
        self.compact_hot_strokes(doc);
        for delta in deltas {
            if !delta.removed.is_empty() {
                self.invalidate_all();
                return;
            }
            for id in &delta.upserted {
                if let Some(node) = doc.nodes.get(id) {
                    self.pool.invalidate_world_rect(node.bounds);
                } else {
                    self.invalidate_all();
                    return;
                }
            }
        }
    }

    fn try_buffer_hot_ink_deltas(
        &mut self,
        doc: &BoardDoc,
        deltas: &[canvas_sync::BoardDelta],
        excluded: &FastSet<NodeId>,
    ) -> bool {
        let mut candidate_ids = Vec::new();
        for delta in deltas {
            if !delta.removed.is_empty() {
                return false;
            }
            for id in &delta.upserted {
                if excluded.contains(id) {
                    return false;
                }
                let Some(node) = doc.nodes.get(id) else {
                    return false;
                };
                if node.parent.is_some() || !matches!(node.kind, NodeKind::Ink(_)) {
                    return false;
                }
                if !self.hot_ink_set.contains(id) {
                    candidate_ids.push(id.clone());
                }
            }
        }
        if self.hot_ink_ids.len().saturating_add(candidate_ids.len()) > MAX_HOT_UNCOMPACTED_INKS {
            return false;
        }
        for id in candidate_ids {
            self.hot_ink_set.insert(id.clone());
            self.hot_ink_ids.push(id);
        }
        self.hot_settle_secs = 0.0;
        true
    }

    fn schedule_center_first_bakes(
        &mut self,
        spatial: &SpatialIndex,
        target: (i8, (i32, i32, i32, i32)),
        view: (Rect, f64, bool),
        protected: &FastSet<u16>,
    ) {
        let (level, range) = target;
        let (view_world, dpr, is_dark) = view;
        let cx = view_world.x + view_world.width * 0.5;
        let cy = view_world.y + view_world.height * 0.5;
        let mut missing: Vec<(f64, TileKey, Rect)> = Vec::new();
        for ty in range.2..=range.3 {
            for tx in range.0..=range.1 {
                let key = TileKey { level, tx, ty };
                let r = tile_world_rect(key);
                if !spatial.has_any_in_rect(r) {
                    continue;
                }
                if self.pool.ready_slot_for(key).is_none() {
                    let dx = (r.x + r.width * 0.5) - cx;
                    let dy = (r.y + r.height * 0.5) - cy;
                    missing.push((dx * dx + dy * dy, key, r));
                }
            }
        }
        if missing.is_empty() {
            return;
        }
        missing.sort_by(|a, b| a.0.total_cmp(&b.0));
        let tile_logical_px = f64::from(TILE_PX) / dpr;
        let tile_zoom = tile_logical_px / tile_world_size(level);
        let mut newly_pinned = protected.clone();
        let total_missing = missing.len();
        let mut scheduled = 0_usize;
        for (_, key, world_rect) in missing.into_iter().take(MAX_BAKE_TILES_PER_FRAME) {
            if scheduled > 0
                && spatial.estimate_count_in_rect(world_rect) >= HEAVY_TILE_NODE_THRESHOLD
            {
                break;
            }
            let Some(layer) = self.pool.alloc_slot_for(key, &newly_pinned) else {
                self.has_more_dirty_visible = true;
                break;
            };
            newly_pinned.insert(layer);
            self.pending_bakes.push(TileBakeSpec {
                layer,
                key,
                world_rect,
                tile_px: TILE_PX,
                tile_logical_px,
                tile_zoom,
                dpr,
                is_dark,
            });
            scheduled += 1;
            if spatial.estimate_count_in_rect(world_rect) >= HEAVY_TILE_NODE_THRESHOLD {
                break;
            }
        }
        if scheduled < total_missing {
            self.has_more_dirty_visible = true;
        }
    }
}

fn has_live_tile_blockers<T: TextCrdt>(input: &FrameInput<'_, T>, spatial: &SpatialIndex) -> bool {
    input.html_in_canvas_enabled && spatial.has_widgets(input.doc)
}
