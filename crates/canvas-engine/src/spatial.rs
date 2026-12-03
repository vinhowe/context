//! Slice 6A spatial tile index and cached multi-LOD ink tessellation for 10k+ stroke boards.

use crate::geometry::{SECTION_HEADER_GAP, SECTION_HEADER_HEIGHT, rotated_rect_aabb};
use crate::ink::{CachedInkSeg, InkLodTier, tessellate_world_segments};
use crate::pack_viewport::FxHasher;
use canvas_math::Rect;
use canvas_schema::{BoardId, InkStroke, Node, NodeId, NodeKind, TextSizing};
use canvas_sync::BoardDoc;
use core::hash::{BuildHasherDefault, Hasher};
use std::collections::HashMap;

const CELL_SIZE: f64 = 512.0;
const MAX_CELLS_PER_NODE: usize = 16;
const MAX_QUERY_CELLS: usize = 512;
const MAX_CACHED_INK_SEGMENTS: usize = 1_500_000;

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;

#[derive(Debug, Clone)]
struct IndexedNode {
    id: NodeId,
    static_aabb: Rect,
}

/// Dirty-tracked world-space spatial tile grid + pre-sorted dense z-order rank table.
/// Rebuilt only when `BoardDoc` mutates; warm pan/zoom queries touch only visible tiles.
#[derive(Debug, Default)]
pub(crate) struct SpatialIndex {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    ordered: Vec<IndexedNode>,
    rank_by_id: FastMap<NodeId, u32>,
    cells: FastMap<(i32, i32), Vec<u32>>,
    always_check: Vec<u32>,
    media_ranks: Vec<u32>,
    seen_gen: Vec<u32>,
    query_gen: u32,
}

impl SpatialIndex {
    /// Ensure the index matches `doc`, rebuilding only if the board or revision changed.
    pub(crate) fn sync(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return;
        }
        self.rebuild(doc);
    }

    fn rebuild(&mut self, doc: &BoardDoc) {
        self.ordered.clear();
        self.rank_by_id.clear();
        self.cells.clear();
        self.always_check.clear();
        self.media_ranks.clear();

        let mut refs: Vec<&Node> = doc.nodes.values().collect();
        refs.sort_by(|a, b| {
            let a_sec = usize::from(!matches!(a.kind, NodeKind::Section { .. }));
            let b_sec = usize::from(!matches!(b.kind, NodeKind::Section { .. }));
            a_sec
                .cmp(&b_sec)
                .then_with(|| a.z_order.cmp(&b.z_order))
                .then_with(|| a.id.0.cmp(&b.id.0))
        });

        self.ordered.reserve(refs.len());
        self.rank_by_id.reserve(refs.len());
        for (idx, node) in refs.into_iter().enumerate() {
            let Ok(rank) = u32::try_from(idx) else {
                break;
            };
            let aabb = static_node_aabb(node);
            self.rank_by_id.insert(node.id.clone(), rank);
            self.ordered.push(IndexedNode {
                id: node.id.clone(),
                static_aabb: aabb,
            });
            if matches!(node.kind, NodeKind::Media { .. }) {
                self.media_ranks.push(rank);
            }
            if is_dynamic_bounds_node(node) {
                self.always_check.push(rank);
            } else {
                self.insert_into_grid(rank, aabb);
            }
        }

        self.seen_gen.resize(self.ordered.len(), 0);
        self.seen_gen.fill(0);
        self.query_gen = 0;
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    fn insert_into_grid(&mut self, rank: u32, aabb: Rect) {
        let Some(span) = cell_bounds(aabb) else {
            self.always_check.push(rank);
            return;
        };
        let cell_count = span.cell_count();
        if cell_count == 0 || cell_count > MAX_CELLS_PER_NODE {
            self.always_check.push(rank);
            return;
        }
        for row in span.row_min..=span.row_max {
            for col in span.col_min..=span.col_max {
                self.cells.entry((col, row)).or_default().push(rank);
            }
        }
    }

    /// Populate `out_ranks` with candidate visible node ranks in exact sorted z-order.
    pub(crate) fn query_visible_ranks(
        &mut self,
        view_world: Rect,
        live_override_ids: &[NodeId],
        out_ranks: &mut Vec<u32>,
    ) {
        out_ranks.clear();
        if self.ordered.is_empty() {
            return;
        }
        let Some(span) = cell_bounds(view_world) else {
            self.push_all_intersecting(view_world, live_override_ids, out_ranks);
            return;
        };
        if span.cell_count() > MAX_QUERY_CELLS {
            self.push_all_intersecting(view_world, live_override_ids, out_ranks);
            return;
        }

        let gen_tag = self.next_query_gen();
        for row in span.row_min..=span.row_max {
            for col in span.col_min..=span.col_max {
                if let Some(bucket) = self.cells.get(&(col, row)) {
                    for &rank in bucket {
                        mark_rank(rank, gen_tag, &mut self.seen_gen, out_ranks);
                    }
                }
            }
        }
        for &rank in &self.always_check {
            mark_rank(rank, gen_tag, &mut self.seen_gen, out_ranks);
        }
        for id in live_override_ids {
            if let Some(&rank) = self.rank_by_id.get(id) {
                mark_rank(rank, gen_tag, &mut self.seen_gen, out_ranks);
            }
        }
        out_ranks.sort_unstable();
    }

    fn push_all_intersecting(
        &mut self,
        view_world: Rect,
        live_override_ids: &[NodeId],
        out_ranks: &mut Vec<u32>,
    ) {
        let gen_tag = self.next_query_gen();
        for id in live_override_ids {
            if let Some(&rank) = self.rank_by_id.get(id)
                && let Some(slot) = self.seen_gen.get_mut(rank as usize)
            {
                *slot = gen_tag;
            }
        }
        for &rank in &self.always_check {
            if let Some(slot) = self.seen_gen.get_mut(rank as usize) {
                *slot = gen_tag;
            }
        }
        for (idx, item) in self.ordered.iter().enumerate() {
            let Ok(rank) = u32::try_from(idx) else {
                break;
            };
            let forced = self.seen_gen.get(idx).copied() == Some(gen_tag);
            if forced || item.static_aabb.intersects(view_world) {
                out_ranks.push(rank);
            }
        }
    }

    fn next_query_gen(&mut self) -> u32 {
        self.query_gen = self.query_gen.wrapping_add(1);
        if self.query_gen == 0 {
            self.seen_gen.fill(0);
            self.query_gen = 1;
        }
        self.query_gen
    }

    #[must_use]
    pub(crate) fn node_id_at(&self, rank: u32) -> Option<&NodeId> {
        self.ordered.get(rank as usize).map(|item| &item.id)
    }

    #[must_use]
    pub(crate) fn media_ranks(&self) -> &[u32] {
        &self.media_ranks
    }
}

fn mark_rank(rank: u32, gen_tag: u32, seen_gen: &mut [u32], out_ranks: &mut Vec<u32>) {
    if let Some(slot) = seen_gen.get_mut(rank as usize)
        && *slot != gen_tag
    {
        *slot = gen_tag;
        out_ranks.push(rank);
    }
}

fn is_dynamic_bounds_node(node: &Node) -> bool {
    match &node.kind {
        NodeKind::Connector { .. } => true,
        NodeKind::Card { style, .. } => style.sizing != TextSizing::Fixed,
        _ => false,
    }
}

fn static_node_aabb(node: &Node) -> Rect {
    let base = rotated_rect_aabb(node.bounds, node.rotation_rad);
    let extra_top = match &node.kind {
        NodeKind::Section { .. } => SECTION_HEADER_HEIGHT + SECTION_HEADER_GAP + 4.0,
        NodeKind::Widget { .. } => crate::widget_header::WIDGET_HEADER_MAX_TOP_WORLD,
        _ => return base,
    };
    Rect::new(
        base.x,
        base.y - extra_top,
        base.width,
        base.height + extra_top,
    )
}

#[derive(Debug, Clone, Copy)]
struct CellSpan {
    col_min: i32,
    col_max: i32,
    row_min: i32,
    row_max: i32,
}

impl CellSpan {
    fn cell_count(self) -> usize {
        let cols = (i64::from(self.col_max) - i64::from(self.col_min) + 1).max(0);
        let rows = (i64::from(self.row_max) - i64::from(self.row_min) + 1).max(0);
        usize::try_from(cols.saturating_mul(rows)).unwrap_or(usize::MAX)
    }
}

#[expect(clippy::cast_possible_truncation, reason = "clamped grid cell i32")]
fn cell_bounds(rect: Rect) -> Option<CellSpan> {
    if !(rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite())
    {
        return None;
    }
    let col_min = (rect.x / CELL_SIZE).floor();
    let col_max = ((rect.x + rect.width.max(0.0)) / CELL_SIZE).floor();
    let row_min = (rect.y / CELL_SIZE).floor();
    let row_max = ((rect.y + rect.height.max(0.0)) / CELL_SIZE).floor();
    let limit = f64::from(i32::MAX - 2);
    if col_min.abs() > limit
        || col_max.abs() > limit
        || row_min.abs() > limit
        || row_max.abs() > limit
    {
        return None;
    }
    Some(CellSpan {
        col_min: col_min as i32,
        col_max: col_max as i32,
        row_min: row_min as i32,
        row_max: row_max as i32,
    })
}

#[derive(Debug, Clone)]
struct CachedInkEntry {
    fingerprint: u64,
    segments: Vec<CachedInkSeg>,
}

/// Persistent world-space ink segment cache keyed by `(NodeId, InkLodTier)`.
#[derive(Debug, Default)]
pub(crate) struct InkTessCache {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    total_segments: usize,
    entries: FastMap<(NodeId, InkLodTier), CachedInkEntry>,
}

impl InkTessCache {
    /// Drop entries for deleted strokes or board switches while keeping unchanged strokes hot.
    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() != Some(&doc.id) {
            self.entries.clear();
            self.total_segments = 0;
            self.synced_board = Some(doc.id.clone());
            self.synced_rev = doc.revision;
            return;
        }
        if self.synced_rev == doc.revision {
            return;
        }
        self.synced_rev = doc.revision;
        if self.entries.is_empty() {
            return;
        }
        let mut total = 0_usize;
        self.entries.retain(|(id, _), entry| {
            let keep = doc.nodes.contains_key(id);
            if keep {
                total = total.saturating_add(entry.segments.len());
            }
            keep
        });
        self.total_segments = total;
    }

    /// Return cached world-space capsule segments for `stroke` at `lod`, tessellating on miss.
    pub(crate) fn get_or_tessellate(
        &mut self,
        id: &NodeId,
        stroke: &InkStroke,
        lod: InkLodTier,
    ) -> &[CachedInkSeg] {
        let fp = stroke_fingerprint(stroke);
        let key = (id.clone(), lod);
        let hit = self
            .entries
            .get(&key)
            .is_some_and(|entry| entry.fingerprint == fp);
        if !hit {
            let segs = tessellate_world_segments(stroke, lod);
            if self.total_segments.saturating_add(segs.len()) > MAX_CACHED_INK_SEGMENTS {
                self.entries.clear();
                self.total_segments = 0;
            }
            let added = segs.len();
            if let Some(prev) = self.entries.insert(
                key.clone(),
                CachedInkEntry {
                    fingerprint: fp,
                    segments: segs,
                },
            ) {
                self.total_segments = self.total_segments.saturating_sub(prev.segments.len());
            }
            self.total_segments = self.total_segments.saturating_add(added);
        }
        self.entries
            .get(&key)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::CanvasEngine;
    use crate::ink::stroke_bounds;
    use canvas_math::{Camera, Oklch, Vec2};
    use canvas_schema::{AtomicPatch, InkPointDelta, NodeOp};
    use std::collections::BTreeMap;
    use std::time::Instant;

    fn make_dense_stroke(idx: u32, x: f64, y: f64, pts: u32) -> Node {
        let mut points = Vec::with_capacity(pts as usize);
        for j in 0..pts {
            let phase = f32::from(u16::try_from(j).unwrap_or(0)) * 0.28;
            points.push(InkPointDelta {
                dx: if j == 0 { 0.0 } else { 2.4 },
                dy: if j == 0 { 0.0 } else { phase.sin() * 1.8 },
                dt_ms: 8,
                pressure: 0.45 + 0.35 * (phase * 0.5).cos().abs(),
                tilt_x: 0.0,
                tilt_y: 0.0,
            });
        }
        let stroke = InkStroke {
            origin: Vec2::new(x, y),
            created_at_ms: 1_700_000_000_000 + i64::from(idx),
            color: Oklch::new(
                0.25,
                0.08,
                f32::from(u16::try_from(idx % 360).unwrap_or(0)),
                1.0,
            ),
            base_width: 3.0,
            points,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        };
        let bounds = stroke_bounds(&stroke);
        Node {
            id: NodeId(format!("ink_{idx:05}")),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: format!("z_{idx:05}"),
            kind: NodeKind::Ink(stroke),
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn spatial_index_matches_exact_visible_z_order_and_live_overrides() {
        let mut doc = BoardDoc::new(BoardId("b-spatial".to_owned()));
        let mut ops = Vec::new();
        for i in 0_u32..120 {
            let x = f64::from(i % 12) * 320.0;
            let y = f64::from(i / 12) * 260.0;
            ops.push(NodeOp::Upsert(make_dense_stroke(i, x, y, 8)));
        }
        let _ = doc.apply_ops_sanitized(&ops);

        let mut index = SpatialIndex::default();
        index.sync(&doc);
        let view = Rect::new(280.0, 220.0, 700.0, 520.0);
        let forced = NodeId("ink_00119".to_owned());
        let mut ranks = Vec::new();
        index.query_visible_ranks(view, core::slice::from_ref(&forced), &mut ranks);

        let mut expected: Vec<NodeId> = doc
            .nodes
            .values()
            .filter(|n| n.bounds.intersects(view) || n.id == forced)
            .map(|n| n.id.clone())
            .collect();
        expected.sort();

        let actual: Vec<NodeId> = ranks
            .iter()
            .filter_map(|&r| index.node_id_at(r))
            .filter(|id| {
                doc.nodes
                    .get(*id)
                    .is_some_and(|n| n.bounds.intersects(view) || n.id == forced)
            })
            .cloned()
            .collect();
        assert_eq!(actual, expected);
    }

    #[test]
    fn ink_lod_tiers_reduce_segments_on_zoom_out_and_preserve_endpoints() {
        let node = make_dense_stroke(0, 100.0, 200.0, 64);
        let NodeKind::Ink(stroke) = &node.kind else {
            panic!("expected ink node");
        };
        let high = tessellate_world_segments(stroke, InkLodTier::High);
        let med = tessellate_world_segments(stroke, InkLodTier::Medium);
        let low = tessellate_world_segments(stroke, InkLodTier::Low);
        let mac = tessellate_world_segments(stroke, InkLodTier::Macro);

        assert!(
            high.len() > low.len() * 3,
            "high={} low={}",
            high.len(),
            low.len()
        );
        assert!(low.len() >= mac.len());
        assert!(med.len() >= low.len());

        let first_h = high.first().expect("high first");
        let first_m = mac.first().expect("macro first");
        let last_h = high.last().expect("high last");
        let last_m = mac.last().expect("macro last");
        assert!((first_h.x0 - first_m.x0).abs() < 1e-6);
        assert!((first_h.y0 - first_m.y0).abs() < 1e-6);
        assert!((last_h.x1 - last_m.x1).abs() < 1e-6);
        assert!((last_h.y1 - last_m.y1).abs() < 1e-6);
    }

    #[test]
    fn ten_thousand_stroke_board_culls_and_projects_fast_across_zooms() {
        let mut engine = CanvasEngine::new(BoardId("b-10k".to_owned()));
        let mut ops = Vec::with_capacity(10_000);
        for i in 0_u32..10_000 {
            let x = f64::from(i % 100) * 180.0;
            let y = f64::from(i / 100) * 140.0;
            ops.push(NodeOp::Upsert(make_dense_stroke(i, x, y, 25)));
        }
        let _ = engine.sync.queue_local_patch(AtomicPatch {
            ops,
            inverse: Vec::new(),
            agent_turn: None,
        });

        // 100% zoom viewport sees only a tiny spatial window (~70-120 strokes out of 10,000).
        engine.camera = Camera {
            origin: Vec2::new(2_000.0, 2_000.0),
            zoom: 1.0,
        };
        let _ = engine.prepare_frame(Vec2::new(1440.0, 900.0));

        #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
        let t0 = Instant::now();
        let mut segs_100 = 0_usize;
        for step in 0..20 {
            engine.camera.origin.x = 2_000.0 + f64::from(step) * 24.0;
            let frame = engine.prepare_frame(Vec2::new(1440.0, 900.0));
            segs_100 = frame.ink_segment_count();
            assert!(segs_100 > 0);
            assert!(
                segs_100 < 8_000,
                "spatial culling should avoid packing offscreen strokes: {segs_100}"
            );
        }
        let avg_100_ms = t0.elapsed().as_secs_f64() * 1000.0 / 20.0;

        // Macro overview zoom (`0.10`): all 10,000 strokes visible, LOD Macro shrinks segment count dramatically!
        engine.camera = Camera {
            origin: Vec2::new(0.0, 0.0),
            zoom: 0.10,
        };
        let _ = engine.prepare_frame(Vec2::new(1920.0, 1440.0));
        #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
        let t1 = Instant::now();
        let mut segs_macro = 0_usize;
        for step in 0..5 {
            engine.camera.origin.x = f64::from(step) * 10.0;
            let frame = engine.prepare_frame(Vec2::new(1920.0, 1440.0));
            segs_macro = frame.ink_segment_count();
        }
        let avg_macro_ms = t1.elapsed().as_secs_f64() * 1000.0 / 5.0;
        // 10,000 strokes * 25 points = 250,000 raw segments; Macro LOD should drop well below 80,000!
        assert!(
            segs_macro > 10_000 && segs_macro < 80_000,
            "Macro LOD should simplify 250k raw points cleanly (got {segs_macro})"
        );
        #[expect(clippy::disallowed_macros, reason = "benchmark test diagnostic output")]
        {
            eprintln!(
                "[6A-bench] 10k strokes (250k pts): 100%-zoom={avg_100_ms:.3}ms ({segs_100} segs), macro-overview={avg_macro_ms:.3}ms ({segs_macro} segs)"
            );
        }
    }
}
