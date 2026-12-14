//! Single choke-point scene resolver layering smoothed remote peer ephemeral overlays on top of
//! the durable `BoardDoc`, while guaranteeing local active manipulations always take precedence.

use crate::connector::connector_bounds_in_scene;
use crate::ephemeral::ResolvedPose;
use crate::geometry::{
    LayoutHook, effective_card_size, layout_card_cached, rotated_rect_aabb,
    section_header_rect_for_bounds,
};
use crate::layout_cache::LayoutRuntime;
use crate::presence::PeerTracker;
use crate::state::ToolState;
use canvas_math::Rect;
use canvas_schema::{
    CardStyle, ConnectorEndpoint, InkLiveTransform, Node, NodeId, NodeKind, TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use std::sync::Mutex;

const MAX_HIERARCHY_DEPTH: usize = 32;

/// True if the local user is currently transforming or erasing `id` spatially so local `view_doc`
/// must win over remote ephemeral poses. Text editing (`ToolState::EditingText`) mutates only the
/// `Loro` text CRDT, never the node's spatial pose, so remote peer moves keep flowing through.
#[must_use]
pub fn is_locally_authoritative(tool: &ToolState, id: &NodeId) -> bool {
    match tool {
        ToolState::Dragging(d) => d.originals.contains_key(id),
        ToolState::Resizing(r) => r.originals.contains_key(id),
        ToolState::Rotating(r) => r.originals.contains_key(id),
        ToolState::DraggingConnectorEnd(st) => &st.node_id == id,
        ToolState::Erasing(e) => e.originals.contains_key(id) || e.pending_removals.contains(id),
        ToolState::Idle
        | ToolState::Panning { .. }
        | ToolState::DrawingInk(_)
        | ToolState::Marquee { .. }
        | ToolState::Lasso { .. }
        | ToolState::EditingText { .. }
        | ToolState::CreatingRect { .. }
        | ToolState::CreatingConnector(_)
        | ToolState::InteractingWidget { .. } => false,
    }
}

/// Read-only unified view of the canvas combining durable `BoardDoc` with smoothed remote overlays.
#[derive(Debug, Clone, Copy)]
pub struct EffectiveScene<'a> {
    pub doc: &'a BoardDoc,
    pub tool: Option<&'a ToolState>,
    pub peers: Option<&'a PeerTracker>,
    pub layout: Option<(&'a Mutex<LayoutRuntime>, u64)>,
}

impl<'a> EffectiveScene<'a> {
    #[must_use]
    pub const fn durable(doc: &'a BoardDoc) -> Self {
        Self::durable_with_layout(doc, None)
    }

    #[must_use]
    pub(crate) const fn durable_with_layout(
        doc: &'a BoardDoc,
        layout: Option<LayoutHook<'a>>,
    ) -> Self {
        Self {
            doc,
            tool: None,
            peers: None,
            layout,
        }
    }

    #[must_use]
    pub const fn live(doc: &'a BoardDoc, tool: &'a ToolState, peers: &'a PeerTracker) -> Self {
        Self {
            doc,
            tool: Some(tool),
            peers: Some(peers),
            layout: None,
        }
    }

    #[must_use]
    pub const fn live_with_layout(
        doc: &'a BoardDoc,
        tool: &'a ToolState,
        peers: &'a PeerTracker,
        runtime: &'a Mutex<LayoutRuntime>,
        font_generation: u64,
    ) -> Self {
        Self {
            doc,
            tool: Some(tool),
            peers: Some(peers),
            layout: Some((runtime, font_generation)),
        }
    }

    #[must_use]
    pub fn remote_pose(&self, id: &NodeId) -> Option<ResolvedPose> {
        let peers = self.peers?;
        if self.tool.is_some_and(|t| is_locally_authoritative(t, id)) {
            return None;
        }
        peers.active_pose(id)
    }

    #[must_use]
    pub fn node_bounds_raw(&self, node: &Node) -> Rect {
        self.remote_pose(&node.id)
            .map_or(node.bounds, |pose| pose.bounds)
    }

    #[must_use]
    pub fn node_rotation(&self, node: &Node) -> f64 {
        match node.kind {
            NodeKind::Ink(_)
            | NodeKind::Group
            | NodeKind::Section { .. }
            | NodeKind::Connector { .. }
            | NodeKind::Comment(_) => 0.0,
            NodeKind::Card { .. }
            | NodeKind::Media { .. }
            | NodeKind::Widget { .. }
            | NodeKind::LinkUnfurl { .. } => self
                .remote_pose(&node.id)
                .map_or(node.rotation_rad, |pose| pose.rotation_rad),
        }
    }

    #[must_use]
    pub fn ink_transform(&self, id: &NodeId) -> Option<InkLiveTransform> {
        self.remote_pose(id).and_then(|pose| pose.ink_transform)
    }

    #[must_use]
    pub fn card_style(&self, node: &Node, base: CardStyle) -> CardStyle {
        let Some(sizing) = self.remote_pose(&node.id).and_then(|pose| pose.text_sizing) else {
            return base;
        };
        CardStyle { sizing, ..base }
    }

    #[must_use]
    pub fn card_text_and_style<'b>(&self, node: &'b Node) -> Option<(&'b str, CardStyle)> {
        let NodeKind::Card {
            text_key, style, ..
        } = &node.kind
        else {
            return None;
        };
        Some((text_key.as_str(), self.card_style(node, *style)))
    }

    #[must_use]
    pub fn media_crop(&self, node: &Node, base: Option<Rect>) -> Option<Rect> {
        self.remote_pose(&node.id)
            .and_then(|pose| pose.media_crop)
            .or(base)
    }

    #[must_use]
    pub fn connector_endpoints(
        &self,
        node: &Node,
    ) -> Option<(ConnectorEndpoint, ConnectorEndpoint)> {
        if let Some(pose) = self.remote_pose(&node.id)
            && let Some(eps) = pose.connector_endpoints
        {
            return Some(eps);
        }
        match &node.kind {
            NodeKind::Connector { start, end, .. } => Some((start.clone(), end.clone())),
            _ => None,
        }
    }

    #[must_use]
    pub fn has_active_ink_overrides(&self) -> bool {
        let local_erasing = matches!(
            self.tool,
            Some(ToolState::Erasing(e)) if !e.pending_removals.is_empty()
        );
        local_erasing
            || self
                .peers
                .is_some_and(PeerTracker::has_active_poses_or_dimmed)
    }

    #[must_use]
    pub fn is_dimmed(&self, id: &NodeId) -> bool {
        let local_dimmed = matches!(
            self.tool,
            Some(ToolState::Erasing(erase)) if erase.pending_removals.contains(id)
        );
        if local_dimmed {
            return true;
        }
        if self.tool.is_some_and(|t| is_locally_authoritative(t, id)) {
            return false;
        }
        self.peers.is_some_and(|peers| peers.is_dimmed(id))
    }

    #[must_use]
    pub fn section_header_rect(&self, node: &Node) -> Rect {
        section_header_rect_for_bounds(node, self.node_bounds_raw(node))
    }

    #[must_use]
    pub fn effective_node_bounds(&self, text: &impl TextCrdt, node: &Node) -> Rect {
        self.effective_node_bounds_depth(text, node, 0)
    }

    #[must_use]
    pub fn node_world_aabb(&self, text: &impl TextCrdt, node: &Node) -> Rect {
        rotated_rect_aabb(
            self.effective_node_bounds(text, node),
            self.node_rotation(node),
        )
    }

    #[must_use]
    pub fn union_node_aabbs<'b>(
        &self,
        nodes: impl Iterator<Item = &'b Node>,
        text: &impl TextCrdt,
    ) -> Option<Rect> {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut any = false;
        for node in nodes {
            let r = self.node_world_aabb(text, node);
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_x = max_x.max(r.x + r.width);
            max_y = max_y.max(r.y + r.height);
            any = true;
        }
        any.then(|| {
            Rect::new(
                min_x,
                min_y,
                (max_x - min_x).max(1.0),
                (max_y - min_y).max(1.0),
            )
        })
    }

    #[must_use]
    pub fn node_visible_bounds(&self, text: &impl TextCrdt, node: &Node) -> Rect {
        match &node.kind {
            NodeKind::Connector { .. } => connector_bounds_in_scene(self, text, node),
            _ => rotated_rect_aabb(self.node_bounds_raw(node), self.node_rotation(node)),
        }
    }

    fn effective_node_bounds_depth(&self, text: &impl TextCrdt, node: &Node, depth: usize) -> Rect {
        let raw = self.node_bounds_raw(node);
        if depth >= MAX_HIERARCHY_DEPTH {
            return raw;
        }
        match &node.kind {
            NodeKind::Card {
                text_key, style, ..
            } => {
                let effective_style = self.card_style(node, *style);
                if effective_style.sizing == TextSizing::Fixed {
                    return raw;
                }
                let body = text.get_text_arc(text_key);
                let laid = layout_card_cached(&body, raw.width, &effective_style, self.layout);
                let (w, h) = effective_card_size(raw, effective_style, &laid);
                Rect::new(raw.x, raw.y, w, h)
            }
            NodeKind::Group => self.group_bounds(text, node, raw, depth),
            NodeKind::Connector { .. } => connector_bounds_in_scene(self, text, node),
            NodeKind::Comment(thread) => {
                let pos = crate::comments::resolve_comment_world_pos(self, text, node, thread);
                Rect::new(pos.x, pos.y, 0.0, 0.0)
            }
            NodeKind::Ink(_)
            | NodeKind::Section { .. }
            | NodeKind::Media { .. }
            | NodeKind::Widget { .. }
            | NodeKind::LinkUnfurl { .. } => raw,
        }
    }

    fn group_bounds(
        &self,
        text: &impl TextCrdt,
        node: &Node,
        fallback: Rect,
        depth: usize,
    ) -> Rect {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        let mut any = false;
        for child in self.doc.nodes.values() {
            if child.parent.as_ref() != Some(&node.id) {
                continue;
            }
            let b = self.effective_node_bounds_depth(text, child, depth + 1);
            let r = rotated_rect_aabb(b, self.node_rotation(child));
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_x = max_x.max(r.x + r.width);
            max_y = max_y.max(r.y + r.height);
            any = true;
        }
        if !any {
            return fallback;
        }
        Rect::new(
            min_x,
            min_y,
            (max_x - min_x).max(1.0),
            (max_y - min_y).max(1.0),
        )
    }
}
