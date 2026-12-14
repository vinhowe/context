//! `FigJam`-style spatial comment threads: live node anchoring, screen-space clustering,
//! non-undo-polluting sync mutations, and camera focus helpers.

use crate::scene::EffectiveScene;
use crate::{CanvasEngine, is_bounded_world, is_safe_camera};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    Command, CommentAnchor, CommentMessage, CommentThread, MAX_COMMENT_BODY_BYTES,
    MAX_COMMENT_MESSAGES, MAX_COMMENT_REACTION_KEY_BYTES, MAX_COMMENT_REACTION_KEYS, Node, NodeId,
    NodeKind, deterministic_peer_hue,
};
use canvas_sync::{BoardDoc, TextCrdt};
use serde::Serialize;

/// Screen-space clustering radius (CSS/pt pixels) when multiple comment pins crowd together.
pub const COMMENT_CLUSTER_RADIUS_PX: f64 = 36.0;
/// Viewport margin (CSS/pt pixels) so pins slide smoothly off-screen without popping.
const COMMENT_VIEWPORT_MARGIN_PX: f64 = 96.0;
/// Minimum zoom when jumping to a comment from the sidebar or cluster so the surrounding context is readable.
const COMMENT_FOCUS_MIN_ZOOM: f64 = 0.85;

/// Serializable anchor descriptor exposed to Web & iPad shells.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommentAnchorView {
    World { x: f64, y: f64 },
    Node { node_id: String, u: f64, v: f64 },
}

/// Preview payload returned when opening or re-projecting an unposted draft comment pin.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommentAnchorPreview {
    #[serde(flatten)]
    pub anchor: CommentAnchorView,
    pub world_x: f64,
    pub world_y: f64,
    pub screen_x: f64,
    pub screen_y: f64,
}

/// Serializable reaction pill count for a single comment message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommentReactionView {
    pub emoji: String,
    pub count: usize,
    pub reacted_by_me: bool,
}

/// Serializable message view inside a comment thread popover or drawer.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommentMessageView {
    pub id: String,
    pub author_id: String,
    pub author_name: String,
    pub author_hue: f32,
    pub body: String,
    pub created_at_ms: i64,
    pub edited_at_ms: Option<i64>,
    pub is_mine: bool,
    pub reactions: Vec<CommentReactionView>,
}

/// Full projected comment thread (live world/screen position + messages + reactions).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommentThreadView {
    pub node_id: String,
    pub anchor: CommentAnchorView,
    pub world_x: f64,
    pub world_y: f64,
    pub screen_x: f64,
    pub screen_y: f64,
    pub resolved: bool,
    pub resolved_by: Option<String>,
    pub resolved_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub reply_count: usize,
    pub messages: Vec<CommentMessageView>,
}

/// Screen-space pin (single thread or zoomed-out cluster) for 120Hz native overlays.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommentPinCluster {
    pub id: String,
    pub thread_ids: Vec<String>,
    pub count: usize,
    pub screen_x: f64,
    pub screen_y: f64,
    pub world_x: f64,
    pub world_y: f64,
    pub author_name: String,
    pub author_hue: f32,
    pub preview: String,
    pub created_at_ms: i64,
    pub reply_count: usize,
    pub resolved: bool,
    pub anchor_node_id: Option<String>,
}

/// Aggregate comment overlay projection returned to Web & iPad shells.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CommentOverlayView {
    pub comments_visible: bool,
    pub open_count: usize,
    pub resolved_count: usize,
    pub clusters: Vec<CommentPinCluster>,
}

fn world_to_node_local(rect: Rect, rotation_rad: f64, world: Vec2) -> Vec2 {
    if !rotation_rad.is_finite() || rotation_rad.abs() <= 1e-9 {
        return world;
    }
    let cx = rect.x + rect.width * 0.5;
    let cy = rect.y + rect.height * 0.5;
    let dx = world.x - cx;
    let dy = world.y - cy;
    let (sin, cos) = (-rotation_rad).sin_cos();
    Vec2::new(cx + dx * cos - dy * sin, cy + dx * sin + dy * cos)
}

/// Resolve the live world-space anchor coordinate for a comment node inside `scene`.
#[must_use]
pub fn resolve_comment_world_pos(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    node: &Node,
    thread: &CommentThread,
) -> Vec2 {
    let fallback = Vec2::new(node.bounds.x, node.bounds.y);
    match &thread.anchor {
        CommentAnchor::World { .. } => thread.anchor.resolve_world_pos(None, fallback),
        CommentAnchor::Node { node_id, .. } => {
            let target_pose = scene
                .doc
                .nodes
                .get(node_id)
                .filter(|target| !target.is_comment())
                .map(|target| {
                    (
                        scene.effective_node_bounds(text, target),
                        scene.node_rotation(target),
                    )
                });
            let (bounds, rot) = target_pose.map_or((None, 0.0), |(b, r)| (Some(b), r));
            thread
                .anchor
                .resolve_world_pos_rotated(bounds, rot, fallback)
        }
    }
}

/// Visibility mode for spatial comment pins on the canvas.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum CommentVisibility {
    #[default]
    Visible,
    Hidden,
}

impl CommentVisibility {
    #[must_use]
    pub const fn is_visible(self) -> bool {
        matches!(self, Self::Visible)
    }

    #[must_use]
    pub const fn from_bool(visible: bool) -> Self {
        if visible { Self::Visible } else { Self::Hidden }
    }

    #[must_use]
    pub const fn toggled(self) -> Self {
        match self {
            Self::Visible => Self::Hidden,
            Self::Hidden => Self::Visible,
        }
    }
}

/// Resolve an anchor target at a world coordinate: prefers topmost card, media, widget, or `link_unfurl`,
/// falls back to innermost containing section, and otherwise binds to world coordinates.
#[must_use]
pub fn resolve_anchor_for_world(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    world: Vec2,
) -> CommentAnchor {
    let mut nodes: Vec<&Node> = scene.doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    let content_hit = nodes.iter().rev().find(|n| {
        if !matches!(
            n.kind,
            NodeKind::Card { .. }
                | NodeKind::Media { .. }
                | NodeKind::Widget { .. }
                | NodeKind::LinkUnfurl { .. }
        ) || crate::selection_style::section_nested::is_node_masked(scene.doc, n)
        {
            return false;
        }
        let rect = scene.effective_node_bounds(text, n);
        let local = world_to_node_local(rect, scene.node_rotation(n), world);
        rect.contains_point(local)
    });

    let target = content_hit.copied().or_else(|| {
        let sections = crate::selection_style::section_nested::visible_sections_ordered(
            scene.doc,
            nodes.iter().copied(),
        );
        sections
            .into_iter()
            .rev()
            .find(|sec| scene.effective_node_bounds(text, sec).contains_point(world))
    });

    if let Some(node) = target {
        let rect = scene.effective_node_bounds(text, node);
        let local = world_to_node_local(rect, scene.node_rotation(node), world);
        if rect.width > 1.0 && rect.height > 1.0 {
            let u = ((local.x - rect.x) / rect.width).clamp(0.0, 1.0);
            let v = ((local.y - rect.y) / rect.height).clamp(0.0, 1.0);
            if u.is_finite() && v.is_finite() {
                return CommentAnchor::Node {
                    node_id: node.id.clone(),
                    offset: Vec2::new(u, v),
                };
            }
        }
    }
    CommentAnchor::World { pos: world }
}

/// Resolve a comment's world-space position against a static `BoardDoc` (used by server/semantic projection).
#[must_use]
pub fn resolve_comment_world_pos_doc(doc: &BoardDoc, node: &Node, thread: &CommentThread) -> Vec2 {
    let fallback = Vec2::new(node.bounds.x, node.bounds.y);
    match &thread.anchor {
        CommentAnchor::World { .. } => thread.anchor.resolve_world_pos(None, fallback),
        CommentAnchor::Node { node_id, .. } => {
            let target_pose = doc
                .nodes
                .get(node_id)
                .filter(|target| !target.is_comment())
                .map(|target| (target.bounds, target.rotation_rad));
            let (bounds, rot) = target_pose.map_or((None, 0.0), |(b, r)| (Some(b), r));
            thread
                .anchor
                .resolve_world_pos_rotated(bounds, rot, fallback)
        }
    }
}

fn anchor_to_view(anchor: &CommentAnchor) -> CommentAnchorView {
    match anchor {
        CommentAnchor::World { pos } => CommentAnchorView::World { x: pos.x, y: pos.y },
        CommentAnchor::Node { node_id, offset } => CommentAnchorView::Node {
            node_id: node_id.0.clone(),
            u: offset.x,
            v: offset.y,
        },
    }
}

fn message_to_view(msg: &CommentMessage, my_client_id: &str) -> CommentMessageView {
    let reactions = msg
        .reactions
        .iter()
        .filter(|(_, users)| !users.is_empty())
        .map(|(emoji, users)| CommentReactionView {
            emoji: emoji.clone(),
            count: users.len(),
            reacted_by_me: users.iter().any(|u| u == my_client_id),
        })
        .collect();
    CommentMessageView {
        id: msg.id.clone(),
        author_id: msg.author_id.0.clone(),
        author_name: msg.author_name.clone(),
        author_hue: deterministic_peer_hue(&msg.author_id),
        body: msg.body.clone(),
        created_at_ms: msg.created_at_ms,
        edited_at_ms: msg.edited_at_ms,
        is_mine: msg.author_id.0 == my_client_id,
        reactions,
    }
}

fn thread_timestamps(thread: &CommentThread) -> (i64, i64) {
    let created = thread.messages.first().map_or(0, |m| m.created_at_ms);
    let updated = thread
        .messages
        .iter()
        .map(|m| m.edited_at_ms.unwrap_or(m.created_at_ms))
        .chain(thread.resolved_at_ms)
        .max()
        .unwrap_or(created);
    (created, updated)
}

fn snippet_preview(body: &str) -> String {
    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = collapsed.chars().take(120).collect();
    if collapsed.chars().count() > 120 {
        out.push_str("...");
    }
    out
}

fn sanitize_body(body: &str) -> Option<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_COMMENT_BODY_BYTES {
        return None;
    }
    Some(trimmed.to_owned())
}

fn clean_author_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        "Anonymous".to_owned()
    } else {
        trimmed.chars().take(64).collect()
    }
}

struct ProjectedPin {
    node_id: String,
    screen: Vec2,
    world: Vec2,
    author_name: String,
    author_hue: f32,
    preview: String,
    created_at_ms: i64,
    reply_count: usize,
    resolved: bool,
    anchor_node_id: Option<String>,
    unclusterable: bool,
}

fn cluster_pins(pins: Vec<ProjectedPin>) -> Vec<CommentPinCluster> {
    let radius_sq = COMMENT_CLUSTER_RADIUS_PX * COMMENT_CLUSTER_RADIUS_PX;
    let mut clusters: Vec<(CommentPinCluster, bool)> = Vec::with_capacity(pins.len());

    for pin in pins {
        let match_idx = if pin.unclusterable {
            None
        } else {
            clusters.iter().position(|(c, locked)| {
                if *locked || c.resolved != pin.resolved {
                    return false;
                }
                let dx = c.screen_x - pin.screen.x;
                let dy = c.screen_y - pin.screen.y;
                dx * dx + dy * dy <= radius_sq
            })
        };

        if let Some(idx) = match_idx
            && let Some((cluster, _)) = clusters.get_mut(idx)
        {
            #[expect(
                clippy::cast_precision_loss,
                reason = "cluster pin counts fit f64 cleanly"
            )]
            let prev_n = cluster.count as f64;
            let next_n = prev_n + 1.0;
            cluster.screen_x = (cluster.screen_x * prev_n + pin.screen.x) / next_n;
            cluster.screen_y = (cluster.screen_y * prev_n + pin.screen.y) / next_n;
            cluster.world_x = (cluster.world_x * prev_n + pin.world.x) / next_n;
            cluster.world_y = (cluster.world_y * prev_n + pin.world.y) / next_n;
            cluster.count = cluster.count.saturating_add(1);
            cluster.reply_count = cluster.reply_count.saturating_add(pin.reply_count);
            cluster.thread_ids.push(pin.node_id);
            continue;
        }

        clusters.push((
            CommentPinCluster {
                id: pin.node_id.clone(),
                thread_ids: vec![pin.node_id],
                count: 1,
                screen_x: pin.screen.x,
                screen_y: pin.screen.y,
                world_x: pin.world.x,
                world_y: pin.world.y,
                author_name: pin.author_name,
                author_hue: pin.author_hue,
                preview: pin.preview,
                created_at_ms: pin.created_at_ms,
                reply_count: pin.reply_count,
                resolved: pin.resolved,
                anchor_node_id: pin.anchor_node_id,
            },
            pin.unclusterable,
        ));
    }

    clusters.into_iter().map(|(c, _)| c).collect()
}

impl CanvasEngine {
    /// Whether spatial comment pins are currently shown on the canvas.
    #[must_use]
    pub const fn comments_visible(&self) -> bool {
        self.comment_visibility.is_visible()
    }

    /// Show or hide spatial comment pins on the canvas.
    pub const fn set_comments_visible(&mut self, visible: bool) {
        self.comment_visibility = CommentVisibility::from_bool(visible);
    }

    /// Resolve a screen coordinate into a live `CommentAnchorPreview` (node-bound or world) for draft pins.
    #[must_use]
    pub fn preview_comment_anchor(&self, screen: Vec2) -> Option<CommentAnchorPreview> {
        if !screen.is_finite() {
            return None;
        }
        let world = self.camera.screen_to_world(screen);
        if !is_bounded_world(world) {
            return None;
        }
        let scene = self.effective_scene();
        let anchor = resolve_anchor_for_world(&scene, &self.sync.text, world);
        let projected = self.camera.world_to_screen(world);
        Some(CommentAnchorPreview {
            anchor: anchor_to_view(&anchor),
            world_x: world.x,
            world_y: world.y,
            screen_x: projected.x,
            screen_y: projected.y,
        })
    }

    /// Re-project a draft pin's world/node anchor to live screen coordinates across pan, zoom, and remote moves.
    #[must_use]
    pub fn project_comment_anchor(
        &self,
        anchor: &CommentAnchor,
        fallback_world: Vec2,
    ) -> Option<CommentAnchorPreview> {
        if !anchor.is_finite() || !fallback_world.is_finite() {
            return None;
        }
        let scene = self.effective_scene();
        let world = match anchor {
            CommentAnchor::World { .. } => anchor.resolve_world_pos(None, fallback_world),
            CommentAnchor::Node { node_id, .. } => {
                let target_pose = scene
                    .doc
                    .nodes
                    .get(node_id)
                    .filter(|target| !target.is_comment())
                    .map(|target| {
                        (
                            scene.effective_node_bounds(&self.sync.text, target),
                            scene.node_rotation(target),
                        )
                    });
                let (bounds, rot) = target_pose.map_or((None, 0.0), |(b, r)| (Some(b), r));
                anchor.resolve_world_pos_rotated(bounds, rot, fallback_world)
            }
        };
        if !is_bounded_world(world) {
            return None;
        }
        let screen = self.camera.world_to_screen(world);
        Some(CommentAnchorPreview {
            anchor: anchor_to_view(anchor),
            world_x: world.x,
            world_y: world.y,
            screen_x: screen.x,
            screen_y: screen.y,
        })
    }

    /// Create a new comment thread anchored at `screen` (binding to a card/media/widget/section if hit).
    pub fn create_comment_at(&mut self, screen: Vec2, body: &str, now_ms: i64) -> Option<String> {
        if self.is_read_only() || !screen.is_finite() {
            return None;
        }
        let world = self.camera.screen_to_world(screen);
        self.create_comment_at_world(world, body, now_ms)
    }

    /// Create a new comment thread at a world-space coordinate (binding to any node underneath).
    pub fn create_comment_at_world(
        &mut self,
        world: Vec2,
        body: &str,
        now_ms: i64,
    ) -> Option<String> {
        if self.is_read_only() || !is_bounded_world(world) {
            return None;
        }
        let body = sanitize_body(body)?;
        let anchor = {
            let scene = self.effective_scene();
            resolve_anchor_for_world(&scene, &self.sync.text, world)
        };
        let node_id = self.alloc_node_id("comment");
        let msg_seq = self.next_id_seq;
        self.next_id_seq = self.next_id_seq.saturating_add(1);
        let msg_id = format!("msg-{}-{msg_seq}", self.sync.client_id.0);
        let z_order = self.alloc_foreground_z_order();
        let thread = CommentThread {
            anchor,
            anchor_rev: 0,
            messages: vec![CommentMessage {
                id: msg_id,
                author_id: self.sync.client_id.clone(),
                author_name: clean_author_name(&self.sync.display_name),
                body,
                created_at_ms: now_ms,
                edited_at_ms: None,
                body_rev: 0,
                reactions: std::collections::BTreeMap::new(),
                reactions_rev: 0,
                reaction_revs: std::collections::BTreeMap::new(),
            }],
            deleted_message_ids: std::collections::BTreeSet::new(),
            resolved: false,
            resolved_by: None,
            resolved_at_ms: None,
            resolved_rev: 0,
        };
        let node = Node::new(
            node_id.clone(),
            Rect::new(world.x, world.y, 0.0, 0.0),
            z_order,
            NodeKind::Comment(thread),
        );
        self.dispatch_sync_only(&Command::create(node)).ok()?;
        self.comment_visibility = CommentVisibility::Visible;
        Some(node_id.0)
    }

    /// Append a reply message to an existing comment thread.
    pub fn reply_comment(&mut self, node_id: &NodeId, body: &str, now_ms: i64) -> Option<String> {
        if self.is_read_only() {
            return None;
        }
        let body = sanitize_body(body)?;
        let mut next = self.sync.view_doc.nodes.get(node_id)?.clone();
        let NodeKind::Comment(thread) = &mut next.kind else {
            return None;
        };
        if thread.messages.len() >= MAX_COMMENT_MESSAGES {
            return None;
        }
        let msg_seq = self.next_id_seq;
        self.next_id_seq = self.next_id_seq.saturating_add(1);
        let msg_id = format!("msg-{}-{msg_seq}", self.sync.client_id.0);
        thread.messages.push(CommentMessage {
            id: msg_id.clone(),
            author_id: self.sync.client_id.clone(),
            author_name: clean_author_name(&self.sync.display_name),
            body,
            created_at_ms: now_ms,
            edited_at_ms: None,
            body_rev: 0,
            reactions: std::collections::BTreeMap::new(),
            reactions_rev: 0,
            reaction_revs: std::collections::BTreeMap::new(),
        });
        self.dispatch_sync_only(&Command::update(vec![next])).ok()?;
        Some(msg_id)
    }

    /// Edit the body of an existing comment message authored by this client.
    pub fn edit_comment_message(
        &mut self,
        node_id: &NodeId,
        message_id: &str,
        body: &str,
        now_ms: i64,
    ) -> bool {
        if self.is_read_only() {
            return false;
        }
        let Some(body) = sanitize_body(body) else {
            return false;
        };
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Comment(thread) = &mut next.kind else {
            return false;
        };
        let Some(msg) = thread.messages.iter_mut().find(|m| m.id == message_id) else {
            return false;
        };
        if msg.author_id != self.sync.client_id {
            return false;
        }
        if msg.body == body {
            return true;
        }
        msg.body = body;
        msg.edited_at_ms = Some(now_ms);
        msg.body_rev = msg.body_rev.saturating_add(1);
        self.dispatch_sync_only(&Command::update(vec![next]))
            .is_ok()
    }

    /// Delete a single message inside a thread (or delete the thread if it is the last message).
    pub fn delete_comment_message(&mut self, node_id: &NodeId, message_id: &str) -> bool {
        if self.is_read_only() {
            return false;
        }
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Comment(thread) = &mut next.kind else {
            return false;
        };
        let Some(idx) = thread.messages.iter().position(|m| m.id == message_id) else {
            return false;
        };
        if thread.messages.len() <= 1 {
            return self
                .dispatch_sync_only(&Command::DeleteNodes {
                    ids: vec![node_id.clone()],
                    agent_turn: None,
                })
                .is_ok();
        }
        thread.messages.remove(idx);
        thread.deleted_message_ids.insert(message_id.to_owned());
        self.dispatch_sync_only(&Command::update(vec![next]))
            .is_ok()
    }

    /// Delete an entire comment thread node.
    pub fn delete_comment_thread(&mut self, node_id: &NodeId) -> bool {
        if self.is_read_only() {
            return false;
        }
        let Some(node) = self.sync.view_doc.nodes.get(node_id) else {
            return false;
        };
        if !node.is_comment() {
            return false;
        }
        self.dispatch_sync_only(&Command::DeleteNodes {
            ids: vec![node_id.clone()],
            agent_turn: None,
        })
        .is_ok()
    }

    /// Toggle an emoji reaction on a comment message for the active client.
    pub fn toggle_comment_reaction(
        &mut self,
        node_id: &NodeId,
        message_id: &str,
        emoji: &str,
    ) -> bool {
        if self.is_read_only() {
            return false;
        }
        let emoji = emoji.trim();
        if emoji.is_empty() || emoji.len() > MAX_COMMENT_REACTION_KEY_BYTES {
            return false;
        }
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Comment(thread) = &mut next.kind else {
            return false;
        };
        let Some(msg) = thread.messages.iter_mut().find(|m| m.id == message_id) else {
            return false;
        };
        let me = self.sync.client_id.0.clone();
        let has_key = msg.reactions.contains_key(emoji);
        if !has_key && msg.reactions.len() >= MAX_COMMENT_REACTION_KEYS {
            return false;
        }
        let entry = msg.reactions.entry(emoji.to_owned()).or_default();
        if let Some(pos) = entry.iter().position(|u| u == &me) {
            entry.remove(pos);
        } else {
            entry.push(me.clone());
        }
        msg.normalize_reactions();
        msg.reactions_rev = msg.reactions_rev.saturating_add(1);
        let author_rev = msg
            .reaction_revs
            .get(&me)
            .copied()
            .unwrap_or(0)
            .saturating_add(1);
        msg.reaction_revs.insert(me, author_rev);
        self.dispatch_sync_only(&Command::update(vec![next]))
            .is_ok()
    }

    /// Resolve or reopen a comment thread.
    pub fn set_comment_resolved(&mut self, node_id: &NodeId, resolved: bool, now_ms: i64) -> bool {
        if self.is_read_only() {
            return false;
        }
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Comment(thread) = &mut next.kind else {
            return false;
        };
        if thread.resolved == resolved {
            return true;
        }
        thread.resolved = resolved;
        thread.resolved_by = resolved.then(|| clean_author_name(&self.sync.display_name));
        thread.resolved_at_ms = resolved.then_some(now_ms);
        thread.resolved_rev = thread.resolved_rev.saturating_add(1);
        self.dispatch_sync_only(&Command::update(vec![next]))
            .is_ok()
    }

    /// Reposition a comment pin to a new screen coordinate, re-anchoring to any node underneath.
    pub fn move_comment_anchor(&mut self, node_id: &NodeId, screen: Vec2) -> bool {
        if self.is_read_only() || !screen.is_finite() {
            return false;
        }
        let world = self.camera.screen_to_world(screen);
        if !is_bounded_world(world) {
            return false;
        }
        let anchor = {
            let scene = self.effective_scene();
            resolve_anchor_for_world(&scene, &self.sync.text, world)
        };
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Comment(thread) = &mut next.kind else {
            return false;
        };
        thread.anchor = anchor;
        thread.anchor_rev = thread.anchor_rev.saturating_add(1);
        next.bounds = Rect::new(world.x, world.y, 0.0, 0.0);
        self.dispatch_sync_only(&Command::update(vec![next]))
            .is_ok()
    }

    /// Project visible comment pins and clusters for the current viewport and camera.
    #[must_use]
    pub fn visible_comments(
        &self,
        viewport: Vec2,
        show_resolved: bool,
        active_node_id: Option<&NodeId>,
    ) -> CommentOverlayView {
        let mut open_count = 0usize;
        let mut resolved_count = 0usize;
        let mut raw_pins: Vec<ProjectedPin> = Vec::new();
        let scene = self.effective_scene();
        let vw = if viewport.x.is_finite() && viewport.x > 0.0 {
            viewport.x
        } else {
            self.viewport.x
        };
        let vh = if viewport.y.is_finite() && viewport.y > 0.0 {
            viewport.y
        } else {
            self.viewport.y
        };

        for node in self.sync.view_doc.nodes.values() {
            let NodeKind::Comment(thread) = &node.kind else {
                continue;
            };
            if thread.resolved {
                resolved_count = resolved_count.saturating_add(1);
            } else {
                open_count = open_count.saturating_add(1);
            }
            if !self.comments_visible() {
                continue;
            }
            let is_active = active_node_id.is_some_and(|id| id == &node.id);
            if thread.resolved && !show_resolved && !is_active {
                continue;
            }
            let world = resolve_comment_world_pos(&scene, &self.sync.text, node, thread);
            let screen = self.camera.world_to_screen(world);
            if !screen.is_finite() {
                continue;
            }
            let in_bounds = screen.x >= -COMMENT_VIEWPORT_MARGIN_PX
                && screen.x <= vw + COMMENT_VIEWPORT_MARGIN_PX
                && screen.y >= -COMMENT_VIEWPORT_MARGIN_PX
                && screen.y <= vh + COMMENT_VIEWPORT_MARGIN_PX;
            if !in_bounds && !is_active {
                continue;
            }
            let (author_name, author_hue, preview, created_at_ms) =
                if let Some(first) = thread.messages.first() {
                    (
                        first.author_name.clone(),
                        deterministic_peer_hue(&first.author_id),
                        snippet_preview(&first.body),
                        first.created_at_ms,
                    )
                } else {
                    ("Comment".to_owned(), 210.0, String::new(), 0)
                };
            raw_pins.push(ProjectedPin {
                node_id: node.id.0.clone(),
                screen,
                world,
                author_name,
                author_hue,
                preview,
                created_at_ms,
                reply_count: thread.messages.len().saturating_sub(1),
                resolved: thread.resolved,
                anchor_node_id: thread.anchor.bound_node_id().map(|id| id.0.clone()),
                unclusterable: is_active,
            });
        }

        raw_pins.sort_by(|a, b| {
            a.created_at_ms
                .cmp(&b.created_at_ms)
                .then_with(|| a.node_id.cmp(&b.node_id))
        });

        CommentOverlayView {
            comments_visible: self.comments_visible(),
            open_count,
            resolved_count,
            clusters: cluster_pins(raw_pins),
        }
    }

    /// Return full projected details for a single comment thread.
    #[must_use]
    pub fn comment_thread(&self, node_id: &NodeId) -> Option<CommentThreadView> {
        let node = self.sync.view_doc.nodes.get(node_id)?;
        let NodeKind::Comment(thread) = &node.kind else {
            return None;
        };
        let scene = self.effective_scene();
        Some(self.project_thread_view(&scene, node, thread))
    }

    /// Return all comment threads matching an optional status filter (`"open"`, `"resolved"`, or `"all"`),
    /// ordered newest-updated first.
    #[must_use]
    pub fn list_comments(&self, filter: Option<&str>) -> Vec<CommentThreadView> {
        let scene = self.effective_scene();
        let mode = filter.unwrap_or("all");
        let mut items: Vec<CommentThreadView> = self
            .sync
            .view_doc
            .nodes
            .values()
            .filter_map(|node| {
                let NodeKind::Comment(thread) = &node.kind else {
                    return None;
                };
                match mode {
                    "open" if thread.resolved => return None,
                    "resolved" if !thread.resolved => return None,
                    _ => {}
                }
                Some(self.project_thread_view(&scene, node, thread))
            })
            .collect();
        items.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.node_id.cmp(&b.node_id))
        });
        items
    }

    /// Center the camera on a comment pin (zooming in to a readable level if zoomed far out).
    pub fn focus_comment(&mut self, node_id: &NodeId, viewport: Vec2) -> bool {
        let Some(node) = self.sync.view_doc.nodes.get(node_id) else {
            return false;
        };
        let NodeKind::Comment(thread) = &node.kind else {
            return false;
        };
        let world = {
            let scene = self.effective_scene();
            resolve_comment_world_pos(&scene, &self.sync.text, node, thread)
        };
        let vw = if viewport.x.is_finite() && viewport.x > 64.0 {
            viewport.x
        } else {
            self.viewport.x.max(64.0)
        };
        let vh = if viewport.y.is_finite() && viewport.y > 64.0 {
            viewport.y
        } else {
            self.viewport.y.max(64.0)
        };
        let zoom = Camera::clamped_zoom(self.camera.zoom.max(COMMENT_FOCUS_MIN_ZOOM));
        let next = Camera {
            origin: Vec2::new(world.x - (vw * 0.5) / zoom, world.y - (vh * 0.5) / zoom),
            zoom,
        };
        if !is_safe_camera(next) {
            return false;
        }
        self.camera = next;
        self.comment_visibility = CommentVisibility::Visible;
        true
    }

    fn project_thread_view(
        &self,
        scene: &EffectiveScene<'_>,
        node: &Node,
        thread: &CommentThread,
    ) -> CommentThreadView {
        let world = resolve_comment_world_pos(scene, &self.sync.text, node, thread);
        let screen = self.camera.world_to_screen(world);
        let (created_at_ms, updated_at_ms) = thread_timestamps(thread);
        let my_id = self.sync.client_id.0.as_str();
        CommentThreadView {
            node_id: node.id.0.clone(),
            anchor: anchor_to_view(&thread.anchor),
            world_x: world.x,
            world_y: world.y,
            screen_x: screen.x,
            screen_y: screen.y,
            resolved: thread.resolved,
            resolved_by: thread.resolved_by.clone(),
            resolved_at_ms: thread.resolved_at_ms,
            created_at_ms,
            updated_at_ms,
            reply_count: thread.messages.len().saturating_sub(1),
            messages: thread
                .messages
                .iter()
                .map(|m| message_to_view(m, my_id))
                .collect(),
        }
    }
}
