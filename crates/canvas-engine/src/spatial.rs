//! Slice 6A spatial tile index with incremental delta sync for 10k+ stroke boards.

#[path = "spatial_dynamic.rs"]
mod dynamic;
#[path = "spatial_grid.rs"]
mod grid;

use crate::pack_viewport::cache::FastMap;
use crate::selection_style::section_nested::SectionHierarchyCache;
use canvas_math::Rect;
use canvas_schema::{BoardId, Node, NodeId, NodeKind};
use canvas_sync::{BoardDelta, BoardDoc};
use grid::{
    CELL_SIZE, MACRO_CELL_SIZE, MAX_QUERY_CELLS, cell_bounds_sized, collect_grid_span,
    insert_grid_cells, is_dynamic_bounds_node, mark_rank, remove_grid_cells, static_node_aabb,
};

pub(super) const FLAG_ALIVE: u8 = 1 << 0;
const FLAG_SECTION: u8 = 1 << 1;
const FLAG_WIDGET: u8 = 1 << 2;
pub(super) const FLAG_ALWAYS_CHECK: u8 = 1 << 3;
const FLAG_HAS_PARENT: u8 = 1 << 4;
const FLAG_INK: u8 = 1 << 5;
const FLAG_DYNAMIC: u8 = 1 << 6;
const FLAG_COMMENT: u8 = 1 << 7;

#[derive(Debug, Clone)]
pub(super) struct IndexedNode {
    pub(super) id: NodeId,
    z_order: String,
    pub(super) flags: u8,
    pub(super) static_aabb: Rect,
}

impl IndexedNode {
    fn from_node(node: &Node, in_always_check: bool, is_dynamic: bool, static_aabb: Rect) -> Self {
        let flags = FLAG_ALIVE
            | (u8::from(matches!(node.kind, NodeKind::Section { .. })) * FLAG_SECTION)
            | (u8::from(matches!(node.kind, NodeKind::Widget { .. })) * FLAG_WIDGET)
            | (u8::from(in_always_check) * FLAG_ALWAYS_CHECK)
            | (u8::from(node.parent.is_some()) * FLAG_HAS_PARENT)
            | (u8::from(matches!(node.kind, NodeKind::Ink(_))) * FLAG_INK)
            | (u8::from(is_dynamic) * FLAG_DYNAMIC)
            | (u8::from(node.is_comment()) * FLAG_COMMENT);
        Self {
            id: node.id.clone(),
            z_order: node.z_order.clone(),
            flags,
            static_aabb,
        }
    }

    pub(super) const fn has_flag(&self, mask: u8) -> bool {
        (self.flags & mask) != 0
    }

    pub(super) fn set_flag(&mut self, mask: u8, on: bool) {
        self.flags = if on {
            self.flags | mask
        } else {
            self.flags & !mask
        };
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
    layout_epoch: u64,
    tombstones: usize,
    widget_count: usize,
    comment_count: usize,
    pub(super) ordered: Vec<IndexedNode>,
    pub(super) rank_by_id: FastMap<NodeId, u32>,
    pub(super) cells: FastMap<(i32, i32), Vec<u32>>,
    pub(super) macro_cells: FastMap<(i32, i32), Vec<u32>>,
    pub(super) always_check: Vec<u32>,
    pub(super) dynamic_ranks: Vec<u32>,
    pub(super) synced_dynamic_text: Option<(u64, u64)>,
    pub(super) cards_dirty: bool,
    pub(super) connectors_dirty: bool,
    media_ranks: Vec<u32>,
    pub(super) seen_gen: Vec<u32>,
    query_gen: u32,
    pub(crate) hierarchy: SectionHierarchyCache,
}

impl SpatialIndex {
    /// Return whether `doc` contains any widgets (`O(1)` when synced, falling back to scan once).
    #[must_use]
    pub(crate) fn has_widgets(&self, doc: &BoardDoc) -> bool {
        if self.is_synced(doc) {
            return self.widget_count > 0;
        }
        doc.nodes
            .values()
            .any(|n| matches!(n.kind, NodeKind::Widget { .. }))
    }

    /// Return whether `doc` contains any comment threads (`O(1)` when synced, falling back to scan once).
    #[must_use]
    pub(crate) fn has_comments(&self, doc: &BoardDoc) -> bool {
        if self.is_synced(doc) {
            return self.comment_count > 0;
        }
        doc.nodes.values().any(Node::is_comment)
    }

    fn is_synced(&self, doc: &BoardDoc) -> bool {
        self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
    }

    /// Ensure the index matches `doc`, applying incremental deltas when possible.
    pub(crate) fn sync(&mut self, doc: &BoardDoc) {
        if self.is_synced(doc) {
            return;
        }
        let same_board = self.synced_board.as_ref() == Some(&doc.id);
        let (ranks, ordered) = (&self.rank_by_id, &self.ordered);
        let mask = FLAG_HAS_PARENT | FLAG_SECTION;
        self.hierarchy.sync(doc, same_board, |id| {
            ranks
                .get(id)
                .and_then(|&r| ordered.get(r as usize))
                .is_some_and(|e| e.has_flag(FLAG_ALIVE) && (e.flags & mask) != 0)
        });
        if same_board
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
        if !entry.has_flag(FLAG_ALIVE) {
            return;
        }
        let old_aabb = entry.static_aabb;
        let was_always = entry.has_flag(FLAG_ALWAYS_CHECK);
        let was_widget = entry.has_flag(FLAG_WIDGET);
        let was_comment = entry.has_flag(FLAG_COMMENT);
        let was_ink = entry.has_flag(FLAG_INK);
        let was_dynamic = entry.has_flag(FLAG_DYNAMIC);
        entry.set_flag(FLAG_ALIVE, false);
        entry.set_flag(FLAG_ALWAYS_CHECK, false);
        self.tombstones = self.tombstones.saturating_add(1);
        if was_widget {
            self.widget_count = self.widget_count.saturating_sub(1);
        }
        if was_comment {
            self.comment_count = self.comment_count.saturating_sub(1);
        }
        if !was_ink {
            self.connectors_dirty = true;
        }
        if was_dynamic {
            self.cards_dirty = true;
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
        if let Some(last) = self.ordered.iter().rev().find(|e| e.has_flag(FLAG_ALIVE))
            && !sort_key_gt(node, is_section, last)
        {
            return false;
        }
        let Ok(rank) = u32::try_from(self.ordered.len()) else {
            return false;
        };
        self.register_new_rank(rank, node, aabb);
        self.seen_gen.push(0);
        true
    }

    fn register_new_rank(&mut self, rank: u32, node: &Node, aabb: Rect) {
        let is_dynamic = is_dynamic_bounds_node(node);
        let in_always_check = is_dynamic || !self.try_insert_into_grid(rank, aabb);
        if in_always_check {
            self.always_check.push(rank);
        }
        if is_dynamic {
            self.dynamic_ranks.push(rank);
            if matches!(node.kind, NodeKind::Card { .. }) {
                self.cards_dirty = true;
            }
            self.connectors_dirty = true;
        } else if !matches!(node.kind, NodeKind::Ink(_)) {
            self.connectors_dirty = true;
        }
        if matches!(node.kind, NodeKind::Media { .. }) {
            self.media_ranks.push(rank);
        }
        if matches!(node.kind, NodeKind::Widget { .. }) {
            self.widget_count = self.widget_count.saturating_add(1);
        }
        if node.is_comment() {
            self.comment_count = self.comment_count.saturating_add(1);
        }
        self.rank_by_id.insert(node.id.clone(), rank);
        self.ordered.push(IndexedNode::from_node(
            node,
            in_always_check,
            is_dynamic,
            aabb,
        ));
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
        if !entry.has_flag(FLAG_ALIVE)
            || entry.has_flag(FLAG_SECTION) != is_section
            || entry.z_order != node.z_order
        {
            return false;
        }
        let old_aabb = entry.static_aabb;
        let was_always = entry.has_flag(FLAG_ALWAYS_CHECK);
        let was_widget = entry.has_flag(FLAG_WIDGET);
        let was_comment = entry.has_flag(FLAG_COMMENT);
        let was_dynamic = entry.has_flag(FLAG_DYNAMIC);
        let is_comment = node.is_comment();

        if was_always {
            self.always_check.retain(|&r| r != rank);
        } else {
            self.remove_from_grid(rank, old_aabb);
        }
        let in_always_check = dynamic || !self.try_insert_into_grid(rank, aabb);
        if in_always_check {
            self.always_check.push(rank);
        }
        if dynamic && !was_dynamic {
            self.dynamic_ranks.push(rank);
        }
        if matches!(node.kind, NodeKind::Card { .. }) {
            self.cards_dirty = true;
            self.connectors_dirty = true;
        } else if !matches!(node.kind, NodeKind::Ink(_)) {
            self.connectors_dirty = true;
        }
        if was_widget != is_widget {
            self.widget_count =
                self.widget_count
                    .saturating_add_signed(if is_widget { 1 } else { -1 });
        }
        if was_comment != is_comment {
            self.comment_count =
                self.comment_count
                    .saturating_add_signed(if is_comment { 1 } else { -1 });
        }
        if let Some(slot) = self.ordered.get_mut(rank as usize) {
            slot.static_aabb = aabb;
            slot.set_flag(FLAG_WIDGET, is_widget);
            slot.set_flag(FLAG_COMMENT, is_comment);
            slot.set_flag(FLAG_ALWAYS_CHECK, in_always_check);
            slot.set_flag(FLAG_HAS_PARENT, node.parent.is_some());
            slot.set_flag(FLAG_INK, matches!(node.kind, NodeKind::Ink(_)));
            slot.set_flag(FLAG_DYNAMIC, dynamic);
        }
        true
    }

    fn rebuild(&mut self, doc: &BoardDoc) {
        self.layout_epoch = self.layout_epoch.saturating_add(1);
        self.ordered.clear();
        self.rank_by_id.clear();
        self.cells.clear();
        self.macro_cells.clear();
        self.always_check.clear();
        self.dynamic_ranks.clear();
        self.synced_dynamic_text = None;
        self.cards_dirty = true;
        self.connectors_dirty = true;
        self.media_ranks.clear();
        self.tombstones = 0;
        self.widget_count = 0;
        self.comment_count = 0;

        let mut refs: Vec<&Node> = doc.nodes.values().collect();
        refs.sort_by_key(|n| {
            (
                !matches!(n.kind, NodeKind::Section { .. }),
                n.z_order.as_str(),
                n.id.0.as_str(),
            )
        });

        self.ordered.reserve(refs.len());
        self.rank_by_id.reserve(refs.len());
        for (idx, node) in refs.into_iter().enumerate() {
            let Ok(rank) = u32::try_from(idx) else {
                break;
            };
            self.register_new_rank(rank, node, static_node_aabb(node));
        }

        self.seen_gen.resize(self.ordered.len(), 0);
        self.seen_gen.fill(0);
        self.query_gen = 0;
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    pub(super) fn try_insert_into_grid(&mut self, rank: u32, aabb: Rect) -> bool {
        if !insert_grid_cells(&mut self.cells, rank, aabb, CELL_SIZE) {
            return false;
        }
        let _ = insert_grid_cells(&mut self.macro_cells, rank, aabb, MACRO_CELL_SIZE);
        true
    }

    pub(super) fn remove_from_grid(&mut self, rank: u32, aabb: Rect) {
        remove_grid_cells(&mut self.cells, rank, aabb, CELL_SIZE);
        remove_grid_cells(&mut self.macro_cells, rank, aabb, MACRO_CELL_SIZE);
    }

    /// Query candidate ranks intersecting `area` (syncing first unless `sync_if_stale == false` and already on `doc.id`).
    pub(crate) fn query_area_ranks(
        &mut self,
        doc: &BoardDoc,
        area: Rect,
        sync_if_stale: bool,
        out_ranks: &mut Vec<u32>,
    ) {
        if sync_if_stale || self.synced_board.as_ref() != Some(&doc.id) {
            self.sync(doc);
        }
        self.query_visible_ranks(area, &[], out_ranks);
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
        let fine =
            cell_bounds_sized(view_world, CELL_SIZE).filter(|s| s.cell_count() <= MAX_QUERY_CELLS);
        let macro_span = if fine.is_none() {
            cell_bounds_sized(view_world, MACRO_CELL_SIZE)
                .filter(|s| s.cell_count() <= MAX_QUERY_CELLS)
        } else {
            None
        };
        if fine.is_none() && macro_span.is_none() {
            self.push_all_intersecting(view_world, live_override_ids, out_ranks);
            return;
        }

        let gen_tag = self.next_query_gen();
        if let Some(span) = fine {
            collect_grid_span(&self.cells, span, gen_tag, &mut self.seen_gen, out_ranks);
        } else if let Some(span) = macro_span {
            collect_grid_span(
                &self.macro_cells,
                span,
                gen_tag,
                &mut self.seen_gen,
                out_ranks,
            );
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

    pub(super) fn next_query_gen(&mut self) -> u32 {
        self.query_gen = self.query_gen.wrapping_add(1);
        if self.query_gen == 0 {
            self.seen_gen.fill(0);
            self.query_gen = 1;
        }
        self.query_gen
    }

    #[must_use]
    pub(crate) const fn layout_epoch(&self) -> u64 {
        self.layout_epoch
    }

    #[must_use]
    pub(crate) fn rank_len(&self) -> usize {
        self.ordered.len()
    }

    #[must_use]
    pub(crate) fn rank_of(&self, id: &NodeId) -> Option<u32> {
        self.rank_by_id.get(id).copied()
    }

    #[must_use]
    pub(crate) fn static_ink_at(&self, rank: u32) -> Option<(&NodeId, Rect)> {
        let item = self.ordered.get(rank as usize)?;
        if (item.flags & (FLAG_ALIVE | FLAG_INK)) == (FLAG_ALIVE | FLAG_INK) {
            Some((&item.id, item.static_aabb))
        } else {
            None
        }
    }

    #[must_use]
    pub(crate) fn node_id_at(&self, rank: u32) -> Option<&NodeId> {
        self.ordered
            .get(rank as usize)
            .filter(|item| item.has_flag(FLAG_ALIVE))
            .map(|item| &item.id)
    }

    #[must_use]
    pub(crate) fn media_ranks(&self) -> &[u32] {
        &self.media_ranks
    }
}

fn sort_key_gt(node: &Node, is_section: bool, prev: &IndexedNode) -> bool {
    (!is_section, node.z_order.as_str(), node.id.0.as_str())
        > (
            !prev.has_flag(FLAG_SECTION),
            prev.z_order.as_str(),
            prev.id.0.as_str(),
        )
}

#[cfg(test)]
#[path = "spatial_tests.rs"]
mod tests;
