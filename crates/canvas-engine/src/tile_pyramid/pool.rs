//! Fixed-capacity LRU tile layer pool with spatial dirty-rect invalidation and mip lookup.

use super::{TileCompositeQuad, TileKey, ancestor_tile_uv, child_tile_keys, tile_world_rect};
use crate::pack_media::MediaAssetStatus;
use crate::pack_viewport::cache::{FastMap, FastSet};
use crate::spatial::SpatialIndex;
use canvas_math::Rect;
use canvas_schema::{MediaSource, NodeKind};
use canvas_sync::BoardDoc;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Default)]
struct TileSlot {
    key: Option<TileKey>,
    ready: bool,
    last_used: u64,
}

/// Fixed-capacity LRU pool mapping world-space `TileKey`s to `texture_2d_array` layer indices.
#[derive(Debug, Default)]
pub(crate) struct TileSlotPool {
    capacity: u16,
    clock: u64,
    slots: Vec<TileSlot>,
    key_to_slot: FastMap<TileKey, u16>,
}

impl TileSlotPool {
    pub(crate) fn set_capacity(&mut self, capacity: u16) -> bool {
        if self.capacity == capacity {
            return false;
        }
        self.capacity = capacity;
        self.slots = vec![TileSlot::default(); usize::from(capacity)];
        self.invalidate_all();
        true
    }

    #[must_use]
    pub(crate) const fn capacity(&self) -> u16 {
        self.capacity
    }

    pub(crate) fn advance_clock(&mut self) {
        self.clock = self.clock.saturating_add(1);
    }

    pub(crate) fn invalidate_all(&mut self) {
        self.key_to_slot.clear();
        for slot in &mut self.slots {
            *slot = TileSlot::default();
        }
    }

    /// Revert an allocated slot back to unready when its scheduled bake was cancelled or skipped.
    pub(crate) fn mark_slot_unready(&mut self, layer: u16, key: TileKey) {
        if let Some(slot) = self.slots.get_mut(usize::from(layer))
            && slot.key == Some(key)
        {
            slot.ready = false;
        }
    }

    pub(crate) fn invalidate_world_rect(&mut self, dirty: Rect) {
        let pad = 8.0;
        let expanded = Rect::new(
            dirty.x - pad,
            dirty.y - pad,
            dirty.width.max(0.0) + pad * 2.0,
            dirty.height.max(0.0) + pad * 2.0,
        );
        for slot in &mut self.slots {
            if let Some(key) = slot.key
                && tile_world_rect(key).intersects(expanded)
            {
                slot.ready = false;
            }
        }
    }

    #[must_use]
    pub(crate) fn ready_slot_for(&self, key: TileKey) -> Option<u16> {
        let &idx = self.key_to_slot.get(&key)?;
        let slot = self.slots.get(usize::from(idx))?;
        (slot.key == Some(key) && slot.ready).then_some(idx)
    }

    pub(crate) fn touch(&mut self, idx: u16) {
        if let Some(slot) = self.slots.get_mut(usize::from(idx)) {
            slot.last_used = self.clock;
        }
    }

    /// Collect all layer indices currently needed to cover `range` so LRU eviction never steals them.
    pub(crate) fn collect_protected(
        &mut self,
        level: i8,
        range: (i32, i32, i32, i32),
    ) -> FastSet<u16> {
        let mut protected = FastSet::default();
        for ty in range.2..=range.3 {
            for tx in range.0..=range.1 {
                let key = TileKey { level, tx, ty };
                if let Some(idx) = self.ready_slot_for(key) {
                    self.touch(idx);
                    protected.insert(idx);
                } else if let Some((idx, _)) = self.find_ready_ancestor(key) {
                    self.touch(idx);
                    protected.insert(idx);
                } else if let Some(children) = self.find_ready_children(key) {
                    for c in children {
                        self.touch(c.layer);
                        protected.insert(c.layer);
                    }
                }
            }
        }
        protected
    }

    /// Claim or LRU-evict a layer slot for `key`, marking it ready for this frame's bake pass.
    pub(crate) fn alloc_slot_for(&mut self, key: TileKey, protected: &FastSet<u16>) -> Option<u16> {
        if let Some(&existing) = self.key_to_slot.get(&key) {
            if let Some(slot) = self.slots.get_mut(usize::from(existing)) {
                slot.key = Some(key);
                slot.ready = true;
                slot.last_used = self.clock;
            }
            return Some(existing);
        }
        let mut best: Option<(u16, u64)> = None;
        for (i, slot) in self.slots.iter().enumerate() {
            let Ok(idx) = u16::try_from(i) else {
                break;
            };
            if protected.contains(&idx) {
                continue;
            }
            if slot.key.is_none() || !slot.ready {
                best = Some((idx, 0));
                break;
            }
            if best.is_none_or(|(_, old_ts)| slot.last_used < old_ts) {
                best = Some((idx, slot.last_used));
            }
        }
        let (layer, _) = best?;
        if let Some(slot) = self.slots.get_mut(usize::from(layer)) {
            if let Some(old_key) = slot.key {
                self.key_to_slot.remove(&old_key);
            }
            slot.key = Some(key);
            slot.ready = true;
            slot.last_used = self.clock;
        }
        self.key_to_slot.insert(key, layer);
        Some(layer)
    }

    /// Resolve every non-empty tile in `range` to an exact layer, cropped ancestor mip, or 4 child layers.
    /// Empty tiles (where `is_non_empty` returns `false`) are skipped with zero GPU slots or quads.
    /// Returns `true` if 100% of non-empty tiles in `range` are covered with zero blank gaps.
    pub(crate) fn resolve_coverage<F>(
        &mut self,
        level: i8,
        range: (i32, i32, i32, i32),
        mut is_non_empty: F,
        out: &mut Vec<TileCompositeQuad>,
    ) -> bool
    where
        F: FnMut(Rect) -> bool,
    {
        let mut complete = true;
        for ty in range.2..=range.3 {
            for tx in range.0..=range.1 {
                let key = TileKey { level, tx, ty };
                let world_rect = tile_world_rect(key);
                if !is_non_empty(world_rect) {
                    continue;
                }
                if let Some(layer) = self.ready_slot_for(key) {
                    self.touch(layer);
                    out.push(TileCompositeQuad {
                        world_rect,
                        uv: [0.0, 0.0, 1.0, 1.0],
                        layer,
                        opacity: 1.0,
                    });
                } else if let Some((layer, uv)) = self.find_ready_ancestor(key) {
                    self.touch(layer);
                    out.push(TileCompositeQuad {
                        world_rect,
                        uv,
                        layer,
                        opacity: 1.0,
                    });
                } else if let Some(children) = self.find_ready_children(key) {
                    for c in children {
                        self.touch(c.layer);
                        out.push(c);
                    }
                } else {
                    complete = false;
                }
            }
        }
        complete && !out.is_empty()
    }

    fn find_ready_ancestor(&self, key: TileKey) -> Option<(u16, [f32; 4])> {
        for steps in 1..=6_i8 {
            if let Some((anc, uv)) = ancestor_tile_uv(key, steps)
                && let Some(layer) = self.ready_slot_for(anc)
            {
                return Some((layer, uv));
            }
        }
        None
    }

    /// Return the ready child layer indices for every non-empty quadrant of `key` when 100% of
    /// non-empty children are already cached in the pool (enabling zero-CPU 2×2 GPU downsampling).
    pub(crate) fn ready_children_for_downsample<F>(
        &self,
        key: TileKey,
        mut is_non_empty: F,
    ) -> Option<[Option<u16>; 4]>
    where
        F: FnMut(Rect) -> bool,
    {
        let keys = child_tile_keys(key)?;
        let mut layers = [None; 4];
        let mut any_ready = false;
        for (ck, out) in keys.into_iter().zip(layers.iter_mut()) {
            if !is_non_empty(tile_world_rect(ck)) {
                continue;
            }
            let layer = self.ready_slot_for(ck)?;
            *out = Some(layer);
            any_ready = true;
        }
        any_ready.then_some(layers)
    }

    fn find_ready_children(&self, key: TileKey) -> Option<[TileCompositeQuad; 4]> {
        let keys = child_tile_keys(key)?;
        let mut layers = [0_u16; 4];
        for (k, out_layer) in keys.iter().zip(layers.iter_mut()) {
            *out_layer = self.ready_slot_for(*k)?;
        }
        Some([
            full_tile_quad(keys[0], layers[0]),
            full_tile_quad(keys[1], layers[1]),
            full_tile_quad(keys[2], layers[2]),
            full_tile_quad(keys[3], layers[3]),
        ])
    }
    /// Diff media statuses against `prev_statuses` and invalidate only tiles intersecting changed media nodes.
    pub(crate) fn sync_media_status_deltas(
        &mut self,
        doc: &BoardDoc,
        spatial: &SpatialIndex,
        prev_statuses: &mut FastMap<(String, Option<u32>), MediaAssetStatus>,
        next_statuses: &HashMap<(String, Option<u32>), MediaAssetStatus>,
    ) {
        if next_statuses.len() == prev_statuses.len()
            && next_statuses
                .iter()
                .all(|(k, v)| prev_statuses.get(k) == Some(v))
        {
            return;
        }
        let mut changed: FastSet<(String, Option<u32>)> = FastSet::default();
        for (k, &v) in next_statuses {
            if prev_statuses.get(k) != Some(&v) {
                changed.insert(k.clone());
            }
        }
        for k in prev_statuses.keys() {
            if !next_statuses.contains_key(k) {
                changed.insert(k.clone());
            }
        }
        prev_statuses.clear();
        for (k, &v) in next_statuses {
            prev_statuses.insert(k.clone(), v);
        }
        for &rank in spatial.media_ranks() {
            let Some(node) = spatial.node_id_at(rank).and_then(|id| doc.nodes.get(id)) else {
                continue;
            };
            if let NodeKind::Media { source, .. } = &node.kind {
                let key = match source {
                    MediaSource::Image { blob, .. } => (blob.0.clone(), None),
                    MediaSource::PdfPage { blob, page_index } => {
                        (blob.0.clone(), Some(*page_index))
                    }
                };
                if changed.contains(&key) {
                    self.invalidate_world_rect(node.bounds);
                }
            }
        }
    }
}

fn full_tile_quad(key: TileKey, layer: u16) -> TileCompositeQuad {
    TileCompositeQuad {
        world_rect: tile_world_rect(key),
        uv: [0.0, 0.0, 1.0, 1.0],
        layer,
        opacity: 1.0,
    }
}
