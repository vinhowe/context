//! Lazy dynamic-bounds spatial indexing (auto-sized cards & connectors) and closeup primitive bounds.

use super::grid::{
    CELL_SIZE, MACRO_CELL_SIZE, cell_bounds_sized, estimate_count_in_macro_grid, has_any_in_grid,
    has_any_in_macro_grid,
};
use super::{FLAG_ALIVE, FLAG_ALWAYS_CHECK, SpatialIndex};
use crate::geometry::rotated_rect_aabb;
use canvas_math::{Rect, Vec2};
use canvas_schema::{ConnectorEndpoint, Node, NodeId, NodeKind};
use canvas_sync::BoardDoc;

const MAX_FINE_PRIMITIVE_CELLS: usize = 64;
const CONNECTOR_AUTO_HEIGHT_PAD: f64 = 512.0;

impl SpatialIndex {
    /// Keep dynamic spatial indexing consistent with `(doc, text_rev, font_gen)` with zero eager text layout.
    /// - When `text_rev` or `font_gen` changes, previously promoted dynamic cards return to `always_check`
    ///   until lazily re-measured on visibility.
    /// - Connectors are indexed immediately from endpoint raw bounds (zero text layout).
    pub(crate) fn sync_dynamic_bounds(&mut self, doc: &BoardDoc, text_rev: u64, font_gen: u64) {
        let text_key = (text_rev, font_gen);
        let text_changed = self.synced_dynamic_text != Some(text_key);
        if text_changed && self.synced_dynamic_text.is_some() {
            self.demote_dynamic_cards_to_always(doc);
        }
        self.synced_dynamic_text = Some(text_key);
        let refresh_connectors = self.connectors_dirty || self.cards_dirty || text_changed;
        self.cards_dirty = false;
        self.connectors_dirty = false;
        if !refresh_connectors || self.dynamic_ranks.is_empty() {
            return;
        }
        let ranks = core::mem::take(&mut self.dynamic_ranks);
        let mut any_demoted = false;
        for &rank in &ranks {
            if let Some(aabb) = self.conservative_connector_aabb(rank, doc) {
                any_demoted |= self.relocate_dynamic_rank(rank, aabb);
            }
        }
        self.dynamic_ranks = ranks;
        if any_demoted {
            self.compact_always_check();
        }
    }

    /// Lazily promote dynamic cards whose exact measured AABB was just computed during culling
    /// out of `always_check` into the fine/macro spatial grids.
    pub(crate) fn promote_measured_cards(&mut self, measured: &[(u32, Rect)]) {
        if measured.is_empty() {
            return;
        }
        let mut any_demoted = false;
        for &(rank, aabb) in measured {
            any_demoted |= self.relocate_dynamic_rank(rank, aabb);
        }
        if any_demoted {
            self.compact_always_check();
        }
    }

    fn demote_dynamic_cards_to_always(&mut self, doc: &BoardDoc) {
        let ranks = core::mem::take(&mut self.dynamic_ranks);
        for &rank in &ranks {
            let Some((id, old_aabb, was_always)) = self
                .ordered
                .get(rank as usize)
                .filter(|e| e.has_flag(FLAG_ALIVE))
                .map(|e| (e.id.clone(), e.static_aabb, e.has_flag(FLAG_ALWAYS_CHECK)))
            else {
                continue;
            };
            if was_always {
                continue;
            }
            if doc
                .nodes
                .get(&id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. }))
            {
                self.remove_from_grid(rank, old_aabb);
                self.always_check.push(rank);
                if let Some(slot) = self.ordered.get_mut(rank as usize) {
                    slot.set_flag(FLAG_ALWAYS_CHECK, true);
                }
            }
        }
        self.dynamic_ranks = ranks;
    }

    fn conservative_connector_aabb(&self, rank: u32, doc: &BoardDoc) -> Option<Rect> {
        let entry = self.ordered.get(rank as usize)?;
        if !entry.has_flag(FLAG_ALIVE) {
            return None;
        }
        let node = doc.nodes.get(&entry.id)?;
        let NodeKind::Connector {
            start, end, width, ..
        } = &node.kind
        else {
            return None;
        };
        let a = endpoint_aabb(doc, start, &self.ordered, &self.rank_by_id);
        let b = endpoint_aabb(doc, end, &self.ordered, &self.rank_by_id);
        let rect = rect_union(rect_union(a, b), node.bounds);
        let pad = f64::from(width.max(4.0)) * 2.5 + 96.0;
        Some(Rect::new(
            rect.x - pad,
            rect.y - pad,
            rect.width + pad * 2.0,
            rect.height + pad * 2.0,
        ))
    }

    fn compact_always_check(&mut self) {
        let ordered = &self.ordered;
        self.always_check.retain(|&rank| {
            ordered.get(rank as usize).is_some_and(|e| {
                (e.flags & (FLAG_ALIVE | FLAG_ALWAYS_CHECK)) == (FLAG_ALIVE | FLAG_ALWAYS_CHECK)
            })
        });
    }

    fn relocate_dynamic_rank(&mut self, rank: u32, new_aabb: Rect) -> bool {
        let Some((old_aabb, was_always)) = self
            .ordered
            .get(rank as usize)
            .filter(|e| e.has_flag(FLAG_ALIVE))
            .map(|e| (e.static_aabb, e.has_flag(FLAG_ALWAYS_CHECK)))
        else {
            return false;
        };
        if !was_always && rects_close(old_aabb, new_aabb) {
            return false;
        }
        if !was_always {
            self.remove_from_grid(rank, old_aabb);
        }
        let in_always = !self.try_insert_into_grid(rank, new_aabb);
        if in_always && !was_always {
            self.always_check.push(rank);
        }
        if let Some(slot) = self.ordered.get_mut(rank as usize) {
            slot.static_aabb = new_aabb;
            slot.set_flag(FLAG_ALWAYS_CHECK, in_always);
        }
        was_always && !in_always
    }

    /// Fast `O(visible nodes)` primitive-weight upper bound for zoomed-in viewports (`<= 64` fine cells),
    /// early-exiting at `limit`. Returns `None` for macro viewports covering `> 64` fine cells.
    pub(crate) fn visible_primitive_bound(
        &mut self,
        doc: &BoardDoc,
        area: Rect,
        limit: usize,
    ) -> Option<usize> {
        let span = cell_bounds_sized(area, CELL_SIZE)
            .filter(|s| s.cell_count() <= MAX_FINE_PRIMITIVE_CELLS)?;
        let gen_tag = self.next_query_gen();
        let mut total = 0_usize;
        for row in span.row_min..=span.row_max {
            for col in span.col_min..=span.col_max {
                if let Some(bucket) = self.cells.get(&(col, row)) {
                    for &rank in bucket {
                        total = accumulate_rank_weight(
                            rank,
                            gen_tag,
                            area,
                            (&self.ordered, &mut self.seen_gen, doc),
                            total,
                        );
                        if total >= limit {
                            return Some(total);
                        }
                    }
                }
            }
        }
        for &rank in &self.always_check {
            total = accumulate_rank_weight(
                rank,
                gen_tag,
                area,
                (&self.ordered, &mut self.seen_gen, doc),
                total,
            );
            if total >= limit {
                return Some(total);
            }
        }
        Some(total)
    }

    /// Fast `O(macro cells)` check whether any alive node may intersect `area`.
    #[must_use]
    pub(crate) fn has_any_in_rect(&self, area: Rect) -> bool {
        if self.ordered.is_empty() {
            return false;
        }
        let padded = Rect::new(
            area.x - 128.0,
            area.y - 128.0,
            area.width + 256.0,
            area.height + 256.0,
        );
        if self.always_check.iter().any(|&rank| {
            self.ordered
                .get(rank as usize)
                .is_some_and(|e| e.has_flag(FLAG_ALIVE) && e.static_aabb.intersects(padded))
        }) {
            return true;
        }
        has_any_in_macro_grid(&self.macro_cells, area, |rank| {
            self.ordered
                .get(rank as usize)
                .is_some_and(|e| e.has_flag(FLAG_ALIVE) && e.static_aabb.intersects(area))
        })
    }

    /// Exact early-exit check whether any alive node's AABB intersects `area`.
    #[must_use]
    pub(crate) fn has_exact_in_rect(&self, area: Rect) -> bool {
        if self.ordered.is_empty() {
            return false;
        }
        let hits = |rank: u32| {
            self.ordered
                .get(rank as usize)
                .is_some_and(|e| e.has_flag(FLAG_ALIVE) && e.static_aabb.intersects(area))
        };
        if self.always_check.iter().copied().any(hits) {
            return true;
        }
        if let Some(found) = has_any_in_grid(&self.cells, CELL_SIZE, area, hits) {
            return found;
        }
        if let Some(found) = has_any_in_grid(&self.macro_cells, MACRO_CELL_SIZE, area, hits) {
            return found;
        }
        self.ordered
            .iter()
            .any(|e| e.has_flag(FLAG_ALIVE) && e.static_aabb.intersects(area))
    }

    /// Fast `O(macro cells)` upper-bound estimate of node count intersecting `area`.
    #[must_use]
    pub(crate) fn estimate_count_in_rect(&self, area: Rect) -> usize {
        estimate_count_in_macro_grid(&self.macro_cells, area, self.ordered.len())
    }

    /// True when the zoomed-in viewport (or whole board) has strictly fewer than `limit` primitives.
    pub(crate) fn is_below_primitive_threshold(
        &mut self,
        doc: &BoardDoc,
        view_world: Rect,
        limit: usize,
    ) -> bool {
        if self
            .visible_primitive_bound(doc, view_world, limit)
            .is_some_and(|prims| prims < limit)
        {
            return true;
        }
        if doc.nodes.len() < limit {
            let mut total = 0_usize;
            for node in doc.nodes.values() {
                total = total.saturating_add(node_primitive_weight(node));
                if total >= limit {
                    return false;
                }
            }
            return true;
        }
        false
    }

    pub(super) fn push_all_intersecting(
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
            if !item.has_flag(FLAG_ALIVE) {
                continue;
            }
            let Ok(rank) = u32::try_from(idx) else {
                break;
            };
            let forced = self.seen_gen.get(idx).copied() == Some(gen_tag);
            if forced || item.static_aabb.intersects(view_world) {
                out_ranks.push(rank);
            }
        }
    }
}

fn rect_union(a: Rect, b: Rect) -> Rect {
    let min_x = a.x.min(b.x);
    let min_y = a.y.min(b.y);
    let max_x = (a.x + a.width.max(0.0)).max(b.x + b.width.max(0.0));
    let max_y = (a.y + a.height.max(0.0)).max(b.y + b.height.max(0.0));
    Rect::new(
        min_x,
        min_y,
        (max_x - min_x).max(0.0),
        (max_y - min_y).max(0.0),
    )
}

fn endpoint_aabb(
    doc: &BoardDoc,
    endpoint: &ConnectorEndpoint,
    ordered: &[super::IndexedNode],
    rank_by_id: &crate::pack_viewport::cache::FastMap<NodeId, u32>,
) -> Rect {
    match endpoint {
        ConnectorEndpoint::Free { pos: Vec2 { x, y } } => Rect::new(*x, *y, 0.0, 0.0),
        ConnectorEndpoint::Bound { node_id, .. } => {
            if let Some(&rank) = rank_by_id.get(node_id)
                && let Some(entry) = ordered.get(rank as usize)
                && entry.has_flag(FLAG_ALIVE)
            {
                let base = entry.static_aabb;
                if entry.has_flag(FLAG_ALWAYS_CHECK) {
                    return Rect::new(
                        base.x,
                        base.y,
                        base.width + CONNECTOR_AUTO_HEIGHT_PAD,
                        base.height + CONNECTOR_AUTO_HEIGHT_PAD,
                    );
                }
                return base;
            }
            doc.nodes
                .get(node_id)
                .map_or(Rect::new(0.0, 0.0, 0.0, 0.0), |n| {
                    let r = rotated_rect_aabb(n.bounds, n.rotation_rad);
                    Rect::new(
                        r.x,
                        r.y,
                        r.width + CONNECTOR_AUTO_HEIGHT_PAD,
                        r.height + CONNECTOR_AUTO_HEIGHT_PAD,
                    )
                })
        }
    }
}

fn accumulate_rank_weight(
    rank: u32,
    gen_tag: u32,
    area: Rect,
    ctx: (&[super::IndexedNode], &mut [u32], &BoardDoc),
    total: usize,
) -> usize {
    let (ordered, seen_gen, doc) = ctx;
    let Some(slot) = seen_gen.get_mut(rank as usize) else {
        return total;
    };
    if *slot == gen_tag {
        return total;
    }
    *slot = gen_tag;
    let Some(entry) = ordered.get(rank as usize) else {
        return total;
    };
    if !entry.has_flag(FLAG_ALIVE) || !entry.static_aabb.intersects(area) {
        return total;
    }
    let Some(node) = doc.nodes.get(&entry.id) else {
        return total;
    };
    total.saturating_add(node_primitive_weight(node))
}

pub(crate) fn node_primitive_weight(node: &Node) -> usize {
    match &node.kind {
        NodeKind::Ink(stroke) => stroke.points.len().saturating_sub(1).max(1),
        NodeKind::Card { .. } => 32,
        _ => 4,
    }
}

fn rects_close(a: Rect, b: Rect) -> bool {
    (a.x - b.x).abs() < 0.25
        && (a.y - b.y).abs() < 0.25
        && (a.width - b.width).abs() < 0.25
        && (a.height - b.height).abs() < 0.25
}
