//! Slice 6A spatial tile index with incremental delta sync for 10k+ stroke boards.

use crate::geometry::{SECTION_HEADER_GAP, SECTION_HEADER_HEIGHT, rotated_rect_aabb};
use crate::pack_viewport::cache::FastMap;
use canvas_math::Rect;
use canvas_schema::{BoardId, Node, NodeId, NodeKind, TextSizing};
use canvas_sync::{BoardDelta, BoardDoc};

const CELL_SIZE: f64 = 512.0;
const MAX_CELLS_PER_NODE: usize = 16;
const MAX_QUERY_CELLS: usize = 512;

const FLAG_ALIVE: u8 = 1 << 0;
const FLAG_SECTION: u8 = 1 << 1;
const FLAG_WIDGET: u8 = 1 << 2;
const FLAG_ALWAYS_CHECK: u8 = 1 << 3;

#[derive(Debug, Clone)]
struct IndexedNode {
    id: NodeId,
    z_order: String,
    flags: u8,
    static_aabb: Rect,
}

impl IndexedNode {
    fn from_node(node: &Node, in_always_check: bool, static_aabb: Rect) -> Self {
        let mut flags = FLAG_ALIVE;
        if matches!(node.kind, NodeKind::Section { .. }) {
            flags |= FLAG_SECTION;
        }
        if matches!(node.kind, NodeKind::Widget { .. }) {
            flags |= FLAG_WIDGET;
        }
        if in_always_check {
            flags |= FLAG_ALWAYS_CHECK;
        }
        Self {
            id: node.id.clone(),
            z_order: node.z_order.clone(),
            flags,
            static_aabb,
        }
    }

    const fn is_alive(&self) -> bool {
        (self.flags & FLAG_ALIVE) != 0
    }

    const fn is_section(&self) -> bool {
        (self.flags & FLAG_SECTION) != 0
    }

    const fn is_widget(&self) -> bool {
        (self.flags & FLAG_WIDGET) != 0
    }

    const fn in_always_check(&self) -> bool {
        (self.flags & FLAG_ALWAYS_CHECK) != 0
    }

    fn set_flag(&mut self, mask: u8, on: bool) {
        if on {
            self.flags |= mask;
        } else {
            self.flags &= !mask;
        }
    }
}

/// Dirty-tracked world-space spatial tile grid + pre-sorted dense z-order rank table.
/// Applies `O(|ops|)` incremental delta updates on append/edit/delete commits and falls
/// back to full rebuild only on board switch, out-of-order z-order change, or compaction.
#[derive(Debug, Default)]
pub(crate) struct SpatialIndex {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    tombstones: usize,
    widget_count: usize,
    ordered: Vec<IndexedNode>,
    rank_by_id: FastMap<NodeId, u32>,
    cells: FastMap<(i32, i32), Vec<u32>>,
    always_check: Vec<u32>,
    media_ranks: Vec<u32>,
    seen_gen: Vec<u32>,
    query_gen: u32,
}

impl SpatialIndex {
    /// Return whether `doc` contains any widgets (`O(1)` when synced, falling back to scan once).
    #[must_use]
    pub(crate) fn has_widgets(&self, doc: &BoardDoc) -> bool {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return self.widget_count > 0;
        }
        doc.nodes
            .values()
            .any(|n| matches!(n.kind, NodeKind::Widget { .. }))
    }

    /// Ensure the index matches `doc`, applying incremental deltas when possible.
    pub(crate) fn sync(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return;
        }
        if self.synced_board.as_ref() == Some(&doc.id)
            && let Some(deltas) = doc.deltas_since(self.synced_rev)
            && !deltas.is_empty()
            && self.try_apply_deltas(doc, deltas)
        {
            self.synced_rev = doc.revision;
            self.synced_len = doc.nodes.len();
            return;
        }
        self.rebuild(doc);
    }

    fn try_apply_deltas(&mut self, doc: &BoardDoc, deltas: &[BoardDelta]) -> bool {
        for delta in deltas {
            for id in &delta.removed {
                if !doc.nodes.contains_key(id) {
                    self.remove_existing(id);
                }
            }
            for id in &delta.upserted {
                let Some(node) = doc.nodes.get(id) else {
                    self.remove_existing(id);
                    continue;
                };
                if !self.upsert_incremental(node) {
                    return false;
                }
            }
        }
        let live_count = self.ordered.len().saturating_sub(self.tombstones);
        if live_count != doc.nodes.len() {
            return false;
        }
        !(self.tombstones > 64 && self.tombstones.saturating_mul(4) > self.ordered.len())
    }

    fn remove_existing(&mut self, id: &NodeId) {
        let Some(rank) = self.rank_by_id.remove(id) else {
            return;
        };
        let Some(entry) = self.ordered.get_mut(rank as usize) else {
            return;
        };
        if !entry.is_alive() {
            return;
        }
        let old_aabb = entry.static_aabb;
        let was_always = entry.in_always_check();
        let was_widget = entry.is_widget();
        entry.set_flag(FLAG_ALIVE, false);
        entry.set_flag(FLAG_ALWAYS_CHECK, false);
        self.tombstones = self.tombstones.saturating_add(1);
        if was_widget {
            self.widget_count = self.widget_count.saturating_sub(1);
        }
        if was_always {
            self.always_check.retain(|&r| r != rank);
        } else {
            self.remove_from_grid(rank, old_aabb);
        }
    }

    fn upsert_incremental(&mut self, node: &Node) -> bool {
        let is_section = matches!(node.kind, NodeKind::Section { .. });
        let is_widget = matches!(node.kind, NodeKind::Widget { .. });
        let aabb = static_node_aabb(node);
        let dynamic = is_dynamic_bounds_node(node);

        if let Some(&rank) = self.rank_by_id.get(&node.id) {
            return self.update_existing_rank(rank, node, (is_section, is_widget, dynamic), aabb);
        }
        if let Some(last) = self.ordered.iter().rev().find(|e| e.is_alive())
            && !sort_key_gt(node, is_section, last)
        {
            return false;
        }
        let Ok(rank) = u32::try_from(self.ordered.len()) else {
            return false;
        };
        let placed_in_grid = !dynamic && self.try_insert_into_grid(rank, aabb);
        let in_always_check = !placed_in_grid;
        if in_always_check {
            self.always_check.push(rank);
        }
        if matches!(node.kind, NodeKind::Media { .. }) {
            self.media_ranks.push(rank);
        }
        if is_widget {
            self.widget_count = self.widget_count.saturating_add(1);
        }
        self.rank_by_id.insert(node.id.clone(), rank);
        self.ordered
            .push(IndexedNode::from_node(node, in_always_check, aabb));
        self.seen_gen.push(0);
        true
    }

    fn update_existing_rank(
        &mut self,
        rank: u32,
        node: &Node,
        flags: (bool, bool, bool),
        aabb: Rect,
    ) -> bool {
        let (is_section, is_widget, dynamic) = flags;
        let Some(entry) = self.ordered.get(rank as usize) else {
            return false;
        };
        if !entry.is_alive() || entry.is_section() != is_section || entry.z_order != node.z_order {
            return false;
        }
        let old_aabb = entry.static_aabb;
        let was_always = entry.in_always_check();
        let was_widget = entry.is_widget();

        if was_always {
            self.always_check.retain(|&r| r != rank);
        } else {
            self.remove_from_grid(rank, old_aabb);
        }
        let placed_in_grid = !dynamic && self.try_insert_into_grid(rank, aabb);
        let in_always_check = !placed_in_grid;
        if in_always_check {
            self.always_check.push(rank);
        }
        if was_widget != is_widget {
            if is_widget {
                self.widget_count = self.widget_count.saturating_add(1);
            } else {
                self.widget_count = self.widget_count.saturating_sub(1);
            }
        }
        if let Some(slot) = self.ordered.get_mut(rank as usize) {
            slot.static_aabb = aabb;
            slot.set_flag(FLAG_WIDGET, is_widget);
            slot.set_flag(FLAG_ALWAYS_CHECK, in_always_check);
        }
        true
    }

    fn rebuild(&mut self, doc: &BoardDoc) {
        self.ordered.clear();
        self.rank_by_id.clear();
        self.cells.clear();
        self.always_check.clear();
        self.media_ranks.clear();
        self.tombstones = 0;
        self.widget_count = 0;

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
            let is_widget = matches!(node.kind, NodeKind::Widget { .. });
            let placed = !is_dynamic_bounds_node(node) && self.try_insert_into_grid(rank, aabb);
            let in_always_check = !placed;
            if in_always_check {
                self.always_check.push(rank);
            }
            if matches!(node.kind, NodeKind::Media { .. }) {
                self.media_ranks.push(rank);
            }
            if is_widget {
                self.widget_count = self.widget_count.saturating_add(1);
            }
            self.rank_by_id.insert(node.id.clone(), rank);
            self.ordered
                .push(IndexedNode::from_node(node, in_always_check, aabb));
        }

        self.seen_gen.resize(self.ordered.len(), 0);
        self.seen_gen.fill(0);
        self.query_gen = 0;
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    fn try_insert_into_grid(&mut self, rank: u32, aabb: Rect) -> bool {
        let Some(span) = cell_bounds(aabb) else {
            return false;
        };
        let cell_count = span.cell_count();
        if cell_count == 0 || cell_count > MAX_CELLS_PER_NODE {
            return false;
        }
        for row in span.row_min..=span.row_max {
            for col in span.col_min..=span.col_max {
                self.cells.entry((col, row)).or_default().push(rank);
            }
        }
        true
    }

    fn remove_from_grid(&mut self, rank: u32, aabb: Rect) {
        let Some(span) = cell_bounds(aabb) else {
            return;
        };
        if span.cell_count() > MAX_CELLS_PER_NODE {
            return;
        }
        for row in span.row_min..=span.row_max {
            for col in span.col_min..=span.col_max {
                if let Some(bucket) = self.cells.get_mut(&(col, row)) {
                    bucket.retain(|&r| r != rank);
                }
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
            if !item.is_alive() {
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
        self.ordered
            .get(rank as usize)
            .filter(|item| item.is_alive())
            .map(|item| &item.id)
    }

    #[must_use]
    pub(crate) fn media_ranks(&self) -> &[u32] {
        &self.media_ranks
    }
}

fn sort_key_gt(node: &Node, is_section: bool, prev: &IndexedNode) -> bool {
    let a_sec = usize::from(!is_section);
    let b_sec = usize::from(!prev.is_section());
    (a_sec, node.z_order.as_str(), node.id.0.as_str())
        > (b_sec, prev.z_order.as_str(), prev.id.0.as_str())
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

#[cfg(test)]
#[path = "spatial_tests.rs"]
mod tests;
