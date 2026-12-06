//! Persistent world-space ink segment cache keyed by `(InkLodTier, NodeId)`.

use super::{CachedInkSeg, InkLodTier, tessellate_world_segments};
use crate::pack_viewport::cache::{FastMap, FxHasher};
use canvas_schema::{BoardId, InkStroke, NodeId};
use canvas_sync::BoardDoc;
use core::hash::Hasher;

const MAX_CACHED_INK_SEGMENTS: usize = 1_500_000;

#[derive(Debug, Clone)]
struct CachedInkEntry {
    fingerprint: u64,
    segments: Vec<CachedInkSeg>,
}

/// Persistent world-space ink segment cache partitioned by `InkLodTier` so hits borrow `&NodeId`
/// with zero `String` allocations and delta-sync in `O(|removed|)`.
#[derive(Debug, Default)]
pub(crate) struct InkTessCache {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    total_segments: usize,
    tiers: [FastMap<NodeId, CachedInkEntry>; 4],
}

impl InkTessCache {
    /// Drop entries for deleted strokes or board switches while keeping unchanged strokes hot.
    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() != Some(&doc.id) {
            self.clear_all();
            self.synced_board = Some(doc.id.clone());
            self.synced_rev = doc.revision;
            return;
        }
        if self.synced_rev == doc.revision {
            return;
        }
        let prev_rev = self.synced_rev;
        self.synced_rev = doc.revision;
        if self.total_segments == 0 {
            return;
        }
        if let Some(deltas) = doc.deltas_since(prev_rev) {
            for delta in deltas {
                for id in &delta.removed {
                    if !doc.nodes.contains_key(id) {
                        self.remove_id(id);
                    }
                }
            }
            return;
        }
        let mut total = 0_usize;
        for map in &mut self.tiers {
            map.retain(|id, entry| {
                let keep = doc.nodes.contains_key(id);
                if keep {
                    total = total.saturating_add(entry.segments.len());
                }
                keep
            });
        }
        self.total_segments = total;
    }

    fn clear_all(&mut self) {
        for map in &mut self.tiers {
            map.clear();
        }
        self.total_segments = 0;
    }

    fn remove_id(&mut self, id: &NodeId) {
        for map in &mut self.tiers {
            if let Some(prev) = map.remove(id) {
                self.total_segments = self.total_segments.saturating_sub(prev.segments.len());
            }
        }
    }

    /// Return cached world-space capsule segments for `stroke` at `lod`, tessellating on miss.
    pub(crate) fn get_or_tessellate(
        &mut self,
        id: &NodeId,
        stroke: &InkStroke,
        lod: InkLodTier,
    ) -> &[CachedInkSeg] {
        let fp = stroke_fingerprint(stroke);
        let tier_idx = lod as usize;
        let hit = self
            .tiers
            .get(tier_idx)
            .and_then(|map| map.get(id))
            .is_some_and(|entry| entry.fingerprint == fp);
        if !hit {
            let segs = tessellate_world_segments(stroke, lod);
            if self.total_segments.saturating_add(segs.len()) > MAX_CACHED_INK_SEGMENTS {
                self.clear_all();
            }
            let added = segs.len();
            if let Some(map) = self.tiers.get_mut(tier_idx) {
                if let Some(prev) = map.insert(
                    id.clone(),
                    CachedInkEntry {
                        fingerprint: fp,
                        segments: segs,
                    },
                ) {
                    self.total_segments = self.total_segments.saturating_sub(prev.segments.len());
                }
                self.total_segments = self.total_segments.saturating_add(added);
            }
        }
        self.tiers
            .get(tier_idx)
            .and_then(|map| map.get(id))
            .map_or(&[], |entry| entry.segments.as_slice())
    }
}

fn stroke_fingerprint(stroke: &InkStroke) -> u64 {
    let mut h = FxHasher::default();
    h.write_usize(stroke.points.len());
    h.write_u64(stroke.origin.x.to_bits());
    h.write_u64(stroke.origin.y.to_bits());
    h.write_u32(stroke.base_width.to_bits());
    if let Some(first) = stroke.points.first() {
        h.write_u32(first.dx.to_bits());
        h.write_u32(first.dy.to_bits());
        h.write_u32(first.pressure.to_bits());
    }
    if let Some(mid) = stroke.points.get(stroke.points.len() / 2) {
        h.write_u32(mid.dx.to_bits());
        h.write_u32(mid.dy.to_bits());
    }
    if let Some(last) = stroke.points.last() {
        h.write_u32(last.dx.to_bits());
        h.write_u32(last.dy.to_bits());
        h.write_u32(last.pressure.to_bits());
    }
    h.finish()
}
