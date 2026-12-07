//! Nested `FigJam` Section depth ordering and masked-cover hidden section semantics.

use crate::CanvasEngine;
use crate::geometry::section_header_rect;
use crate::pack_viewport::cache::FastSet;
use crate::selection_style::{
    PropertyFold, PropertyState, fold_selected_nodes, is_selection_style_active,
    mutate_selected_nodes, oklch_eq, sanitize_oklch,
};
use canvas_math::{Oklch, Vec2};
use canvas_schema::{BoardId, Command, Node, NodeId, NodeKind};
use canvas_sync::BoardDoc;
use serde::Serialize;
use std::collections::BTreeSet;

/// Doc-revision-cached parent-children & hidden-section mask sets for O(1) render & hover queries.
#[derive(Debug, Default)]
pub(crate) struct SectionHierarchyCache {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    has_hidden_sections: bool,
    parents_with_children: FastSet<NodeId>,
    masked_ids: FastSet<NodeId>,
}

impl SectionHierarchyCache {
    pub(crate) fn sync(
        &mut self,
        doc: &BoardDoc,
        allow_delta: bool,
        was_parented_or_section: impl Fn(&NodeId) -> bool,
    ) {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return;
        }
        if allow_delta
            && self.synced_board.as_ref() == Some(&doc.id)
            && let Some(deltas) = doc.deltas_since(self.synced_rev)
            && !deltas.is_empty()
            && self.try_apply_unparented_deltas(doc, deltas, &was_parented_or_section)
        {
            self.synced_rev = doc.revision;
            self.synced_len = doc.nodes.len();
            return;
        }
        self.rebuild(doc);
    }

    fn try_apply_unparented_deltas(
        &self,
        doc: &BoardDoc,
        deltas: &[canvas_sync::BoardDelta],
        was_parented_or_section: &impl Fn(&NodeId) -> bool,
    ) -> bool {
        for d in deltas {
            if !d.removed.is_empty() {
                return false;
            }
            for id in &d.upserted {
                let Some(n) = doc.nodes.get(id) else {
                    return false;
                };
                if n.parent.is_some()
                    || was_parented_or_section(id)
                    || matches!(
                        n.kind,
                        NodeKind::Section { .. } | NodeKind::Connector { .. }
                    )
                    || self.parents_with_children.contains(id)
                    || self.masked_ids.contains(id)
                {
                    return false;
                }
            }
        }
        true
    }

    fn rebuild(&mut self, doc: &BoardDoc) {
        self.parents_with_children.clear();
        self.masked_ids.clear();
        self.has_hidden_sections = false;
        for node in doc.nodes.values() {
            if let Some(pid) = &node.parent {
                self.parents_with_children.insert(pid.clone());
            }
            if matches!(
                node.kind,
                NodeKind::Section {
                    is_hidden: true,
                    ..
                }
            ) {
                self.has_hidden_sections = true;
            }
        }
        if self.has_hidden_sections {
            for node in doc.nodes.values() {
                if is_node_masked(doc, node) {
                    self.masked_ids.insert(node.id.clone());
                }
            }
        }
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    #[must_use]
    pub(crate) const fn has_hidden_sections(&self) -> bool {
        self.has_hidden_sections
    }

    #[must_use]
    pub(crate) fn is_masked(&self, id: &NodeId) -> bool {
        self.has_hidden_sections && self.masked_ids.contains(id)
    }

    #[must_use]
    pub(crate) fn has_children(&self, id: &NodeId) -> bool {
        self.parents_with_children.contains(id)
    }
}

/// Aggregated section style projected when the selection includes one or more `Section` nodes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SectionStyleView {
    pub fill: PropertyState<Oklch>,
    pub is_hidden: PropertyState<bool>,
}

#[derive(Default)]
struct SectionStyleFold {
    fill: PropertyFold<Oklch>,
    is_hidden: PropertyFold<bool>,
}

#[must_use]
pub fn selected_section_style(engine: &CanvasEngine) -> Option<SectionStyleView> {
    if !is_selection_style_active(engine) {
        return None;
    }
    let fold = fold_selected_nodes(engine, |acc: &mut SectionStyleFold, node| {
        if let NodeKind::Section {
            fill, is_hidden, ..
        } = &node.kind
        {
            acc.fill.push(*fill, oklch_eq);
            acc.is_hidden.push_eq(*is_hidden);
        }
    });
    Some(SectionStyleView {
        fill: fold.fill.finish()?,
        is_hidden: fold.is_hidden.finish()?,
    })
}

/// Recolor targeted Sections atomically (preserving gentle `FigJam` translucent tint alpha).
pub fn set_selection_section_fill(engine: &mut CanvasEngine, color: Oklch) {
    let Some(clean) = sanitize_oklch(color) else {
        return;
    };
    let fill = Oklch::new(clean.l, clean.c, clean.h, 0.16);
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Section { .. }),
        |_, next| {
            if let NodeKind::Section { fill: f, .. } = &mut next.kind {
                *f = fill;
            }
            true
        },
    );
}

/// Hit-test visible (non-masked) Section title pills, preferring deepest nested section first.
#[must_use]
pub(crate) fn hit_section_header(doc: &BoardDoc, nodes: &[&Node], world: Vec2) -> Option<NodeId> {
    let mut sections: Vec<(usize, &Node)> = nodes
        .iter()
        .copied()
        .filter(|n| {
            matches!(n.kind, NodeKind::Section { .. }) && !has_hidden_section_ancestor(doc, n)
        })
        .map(|n| (section_depth(doc, &n.id), n))
        .collect();
    sections.sort_by(|(da, a), (db, b)| {
        da.cmp(db)
            .then_with(|| a.z_order.cmp(&b.z_order))
            .then_with(|| a.id.0.cmp(&b.id.0))
    });
    sections
        .into_iter()
        .rev()
        .find(|(_, n)| section_header_rect(n).contains_point(world))
        .map(|(_, n)| n.id.clone())
}

/// Collect visible (non-masked) sections sorted outermost-to-innermost `(depth, z_order, id)`.
#[must_use]
pub(crate) fn visible_sections_ordered<'a>(
    doc: &BoardDoc,
    nodes: impl Iterator<Item = &'a Node>,
) -> Vec<&'a Node> {
    let mut out: Vec<(usize, &'a Node)> = nodes
        .filter(|n| {
            matches!(n.kind, NodeKind::Section { .. }) && !has_hidden_section_ancestor(doc, n)
        })
        .map(|n| (section_depth(doc, &n.id), n))
        .collect();
    out.sort_by(|(da, a), (db, b)| {
        da.cmp(db)
            .then_with(|| a.z_order.cmp(&b.z_order))
            .then_with(|| a.id.0.cmp(&b.id.0))
    });
    out.into_iter().map(|(_, n)| n).collect()
}

const MAX_ANCESTOR_HOPS: usize = 64;

/// Count ancestor `NodeKind::Section` hops above `id` (0 for top-level sections), with cycle guard.
#[must_use]
pub(crate) fn section_depth(doc: &BoardDoc, id: &NodeId) -> usize {
    let mut depth = 0_usize;
    let mut cur = doc.nodes.get(id).and_then(|n| n.parent.as_ref());
    for _ in 0..MAX_ANCESTOR_HOPS {
        let Some(pid) = cur else {
            break;
        };
        let Some(parent) = doc.nodes.get(pid) else {
            break;
        };
        if matches!(parent.kind, NodeKind::Section { .. }) {
            depth += 1;
        }
        cur = parent.parent.as_ref();
    }
    depth
}

/// Returns `true` if any strict ancestor of `node` is a hidden `NodeKind::Section`.
#[must_use]
pub(crate) fn has_hidden_section_ancestor(doc: &BoardDoc, node: &Node) -> bool {
    let mut cur = node.parent.as_ref();
    for _ in 0..MAX_ANCESTOR_HOPS {
        let Some(pid) = cur else {
            return false;
        };
        let Some(parent) = doc.nodes.get(pid) else {
            return false;
        };
        if matches!(
            parent.kind,
            NodeKind::Section {
                is_hidden: true,
                ..
            }
        ) {
            return true;
        }
        cur = parent.parent.as_ref();
    }
    false
}

/// Returns `true` if `node` is concealed by a hidden ancestor Section (including Connectors
/// bound to any concealed endpoint so no dangling arrows pierce a masked section cover).
#[must_use]
pub(crate) fn is_node_masked(doc: &BoardDoc, node: &Node) -> bool {
    if has_hidden_section_ancestor(doc, node) {
        return true;
    }
    if let NodeKind::Connector { start, end, .. } = &node.kind {
        let endpoint_masked = |ep: &canvas_schema::ConnectorEndpoint| {
            ep.bound_node_id()
                .and_then(|id| doc.nodes.get(id))
                .is_some_and(|target| has_hidden_section_ancestor(doc, target))
        };
        return endpoint_masked(start) || endpoint_masked(end);
    }
    false
}

/// Find the deepest visible (non-hidden, non-masked) `NodeKind::Section` containing `world`.
#[must_use]
pub(crate) fn find_innermost_section_at(
    doc: &BoardDoc,
    world: Vec2,
    exclude: &BTreeSet<NodeId>,
) -> Option<NodeId> {
    let mut sections: Vec<(usize, &Node)> = doc
        .nodes
        .values()
        .filter(|n| {
            matches!(
                n.kind,
                NodeKind::Section {
                    is_hidden: false,
                    ..
                }
            ) && !exclude.contains(&n.id)
                && !has_hidden_section_ancestor(doc, n)
        })
        .map(|n| (section_depth(doc, &n.id), n))
        .collect();
    sections.sort_by(|(da, a), (db, b)| {
        da.cmp(db)
            .then_with(|| a.z_order.cmp(&b.z_order))
            .then_with(|| a.id.0.cmp(&b.id.0))
    });
    sections
        .into_iter()
        .rev()
        .find(|(_, s)| s.bounds.contains_point(world))
        .map(|(_, s)| s.id.clone())
}

/// Compute `(cover_fill, cover_border, label_color)` for a FigJam-style opaque masked section cover.
#[must_use]
pub(crate) fn hidden_section_cover_colors(fill: Oklch, is_dark: bool) -> (Oklch, Oklch, Oklch) {
    let chroma = if fill.c < 0.015 {
        0.0
    } else {
        fill.c.min(0.05)
    };
    if is_dark {
        (
            Oklch::new(0.24, chroma, fill.h, 1.0),
            Oklch::new(0.38, chroma, fill.h, 0.9),
            Oklch::new(0.76, 0.0, 0.0, 0.9),
        )
    } else {
        (
            Oklch::new(0.93, chroma, fill.h, 1.0),
            Oklch::new(0.78, chroma, fill.h, 0.9),
            Oklch::new(0.44, 0.0, 0.0, 0.9),
        )
    }
}

/// Set `is_hidden` uniformly across targeted `Section` nodes atomically.
pub fn set_selection_section_hidden(engine: &mut CanvasEngine, is_hidden: bool) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Section { .. }),
        |_, next| {
            if let NodeKind::Section { is_hidden: h, .. } = &mut next.kind {
                *h = is_hidden;
            }
            true
        },
    );
}

/// Set `is_hidden` on a specific `Section` node atomically.
pub fn set_section_hidden(engine: &mut CanvasEngine, node_id: &NodeId, is_hidden: bool) -> bool {
    let Some(mut updated) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return false;
    };
    let NodeKind::Section {
        is_hidden: ref mut h,
        ..
    } = updated.kind
    else {
        return false;
    };
    if *h == is_hidden {
        return true;
    }
    *h = is_hidden;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![updated],
            agent_turn: None,
        })
        .is_ok()
}

impl CanvasEngine {
    pub fn set_selection_section_hidden(&mut self, is_hidden: bool) {
        set_selection_section_hidden(self, is_hidden);
    }

    pub fn set_section_hidden(&mut self, node_id: &NodeId, is_hidden: bool) -> bool {
        set_section_hidden(self, node_id, is_hidden)
    }
}
