use crate::ephemeral::{ResolvedDraft, ResolvedPose};
use crate::ephemeral_peer::SmoothedPeerScene;
use crate::ephemeral_spring::{SPRING_OMEGA, step_axis};
use crate::{CanvasEngine, ToolState, ephemeral, is_bounded_world};
use canvas_math::{Camera, Vec2};
use canvas_schema::{ClientId, ClientKind, EphemeralDraft, EphemeralScene, NodeId, PeerPresence};
use canvas_sync::{BoardDoc, PresencePayload};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Exponential chase rate (`1/s`) for remote wet-ink playout, matched to `SPRING_OMEGA`.
const WET_INK_CHASE_RATE: f64 = 24.0;
const MAX_STEP_DT_SECS: f64 = 0.1;
const SETTLE_DIST_SQ: f64 = 0.01;
const SETTLE_VEL_SQ: f64 = 0.04;
const TELEPORT_SNAP_DIST_SQ: f64 = 16_000_000.0;

/// Result of advancing remote peer smoothing by one animation frame.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PresenceStep {
    pub cursors_moved: bool,
    pub scene_moved: bool,
}

impl PresenceStep {
    /// Encode as a compact bitmask for WASM/FFI (`1 = cursors`, `2 = scene`, `3 = both`).
    #[must_use]
    pub const fn to_bits(self) -> u8 {
        (if self.cursors_moved { 1 } else { 0 }) | (if self.scene_moved { 2 } else { 0 })
    }
}

/// Remote peer cursor projected into screen space for thin Web/iPad overlays.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScreenPeerPresence {
    pub client_id: String,
    pub display_name: String,
    pub is_agent: bool,
    #[serde(default)]
    pub client_kind: ClientKind,
    pub screen_x: Option<f64>,
    pub screen_y: Option<f64>,
    pub tool: String,
    pub hue: f32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focused_node_id: Option<String>,
}

/// Borrowed remote peer selection and active-focus snapshot for GPU outline packing.
#[derive(Debug, Clone, Copy)]
pub struct PeerSelectionRef<'a> {
    pub display_name: &'a str,
    pub hue: f32,
    pub selected: &'a [NodeId],
    pub focused: Option<&'a NodeId>,
}

#[derive(Debug, Clone)]
struct SmoothedPeer {
    presence: PeerPresence,
    display_pos: Option<Vec2>,
    velocity: Vec2,
    scene: SmoothedPeerScene,
}

/// World-space critically-damped spring tracker for remote peer cursors and ephemeral scene overlays.
/// Runs inside Rust so Web (60/120Hz) and iPad `ProMotion` (120Hz) share identical smooth motion
/// that stays locked to world coordinates during local pan/zoom.
#[derive(Debug, Default)]
pub struct PeerTracker {
    peers: BTreeMap<ClientId, SmoothedPeer>,
    last_local_cursor: Option<Vec2>,
    last_local_selected: Vec<NodeId>,
    last_local_focused: Option<NodeId>,
}

impl PeerTracker {
    pub fn clear(&mut self) {
        self.peers.clear();
        self.last_local_cursor = None;
        self.last_local_selected.clear();
        self.last_local_focused = None;
    }

    /// Record the last locally emitted presence cursor and selection/focus snapshot.
    pub fn record_local_emit(
        &mut self,
        cursor: Option<Vec2>,
        selected: Vec<NodeId>,
        focused: Option<NodeId>,
    ) {
        self.last_local_cursor = cursor;
        self.last_local_selected = selected;
        self.last_local_focused = focused;
    }

    /// True if `(selected, focused)` differs from the last emitted local presence packet.
    #[must_use]
    pub fn local_selection_changed(&self, selected: &[NodeId], focused: Option<&NodeId>) -> bool {
        self.last_local_selected != selected || self.last_local_focused.as_ref() != focused
    }

    #[must_use]
    pub const fn last_local_cursor(&self) -> Option<Vec2> {
        self.last_local_cursor
    }

    /// Replace active peers from a server presence broadcast while preserving spring velocity,
    /// live node pose smoothing, and continuous wet-ink playout progress.
    pub fn apply_peers(
        &mut self,
        incoming: Vec<PeerPresence>,
        local_id: &ClientId,
        doc: Option<&BoardDoc>,
    ) {
        let mut next = BTreeMap::new();
        for peer in incoming {
            if &peer.client_id == local_id {
                continue;
            }
            let target = peer.cursor.filter(|p| p.is_finite());
            let ephemeral = normalize_incoming_ephemeral(&peer);
            let smoothed = if let Some(mut prev) = self.peers.remove(&peer.client_id) {
                prev.scene.apply_incoming(ephemeral, doc, false);
                prev.presence = peer;
                update_cursor_target(&mut prev, target);
                prev
            } else {
                let mut scene = SmoothedPeerScene::default();
                scene.apply_incoming(ephemeral, doc, true);
                SmoothedPeer {
                    presence: peer,
                    display_pos: target,
                    velocity: Vec2::ZERO,
                    scene,
                }
            };
            next.insert(smoothed.presence.client_id.clone(), smoothed);
        }
        self.peers = next;
    }

    /// Atomically clear & suppress the peer's active gesture when its durable `Committed` patch lands.
    pub fn on_peer_committed(&mut self, client_id: &ClientId) {
        if let Some(peer) = self.peers.get_mut(client_id) {
            peer.scene.on_committed();
        }
    }

    /// Advance all active peer cursor springs, live pose springs, and fractional drafts by `dt_secs`.
    pub fn step(&mut self, dt_secs: f64) -> PresenceStep {
        if !dt_secs.is_finite() || dt_secs <= 0.0 {
            return PresenceStep::default();
        }
        let dt = dt_secs.min(MAX_STEP_DT_SECS);
        let exp = (-SPRING_OMEGA * dt).exp();
        let chase = 1.0 - (-WET_INK_CHASE_RATE * dt).exp();
        let mut result = PresenceStep::default();

        for peer in self.peers.values_mut() {
            if step_cursor_spring(peer, dt, exp) {
                result.cursors_moved = true;
            }
            if peer.scene.step(dt, exp, chase) {
                result.scene_moved = true;
            }
        }
        result
    }

    /// Look up any active smoothed remote pose override for `node_id` (deterministic `ClientId` order).
    #[must_use]
    pub fn active_pose(&self, node_id: &NodeId) -> Option<ResolvedPose> {
        self.peers
            .values()
            .find_map(|entry| entry.scene.pose(node_id))
    }

    /// Visit every `NodeId` currently carrying a smoothed remote ephemeral pose.
    pub fn for_each_active_pose_id(&self, mut f: impl FnMut(&NodeId)) {
        for entry in self.peers.values() {
            for id in entry.scene.pose_ids() {
                f(id);
            }
        }
    }

    /// True if any connected peer is currently dimming `node_id` via whole-stroke eraser.
    #[must_use]
    pub fn is_dimmed(&self, node_id: &NodeId) -> bool {
        self.peers
            .values()
            .any(|entry| entry.scene.is_dimmed(node_id))
    }

    /// Iterate active remote ephemeral drafts paired with the acting peer's accent hue.
    pub fn remote_drafts(&self) -> impl Iterator<Item = (f32, ResolvedDraft<'_>)> {
        self.peers
            .values()
            .filter_map(|entry| entry.scene.draft().map(|draft| (entry.presence.hue, draft)))
    }

    /// Iterate remote peers that currently have at least one selected or focused node.
    pub fn peer_selections(&self) -> impl Iterator<Item = PeerSelectionRef<'_>> {
        self.peers.values().filter_map(|entry| {
            let p = &entry.presence;
            if p.selected.is_empty() && p.focused.is_none() {
                return None;
            }
            Some(PeerSelectionRef {
                display_name: &p.display_name,
                hue: p.hue,
                selected: &p.selected,
                focused: p.focused.as_ref(),
            })
        })
    }

    /// Project smoothed world-space peer cursors into screen coordinates for thin UI overlays.
    #[must_use]
    pub fn project_screen(&self, camera: Camera) -> Vec<ScreenPeerPresence> {
        self.peers
            .values()
            .map(|entry| {
                let projected = entry.display_pos.map(|world| camera.world_to_screen(world));
                let client_kind = if entry.presence.is_agent {
                    ClientKind::Agent
                } else {
                    entry.presence.client_kind
                };
                ScreenPeerPresence {
                    client_id: entry.presence.client_id.0.clone(),
                    display_name: entry.presence.display_name.clone(),
                    is_agent: entry.presence.is_agent,
                    client_kind,
                    screen_x: projected.map(|p| p.x),
                    screen_y: projected.map(|p| p.y),
                    tool: entry.presence.tool.clone(),
                    hue: entry.presence.hue,
                    selected_ids: entry
                        .presence
                        .selected
                        .iter()
                        .map(|id| id.0.clone())
                        .collect(),
                    focused_node_id: entry.presence.focused.as_ref().map(|id| id.0.clone()),
                }
            })
            .collect()
    }
}

fn normalize_incoming_ephemeral(peer: &PeerPresence) -> Option<EphemeralScene> {
    if let Some(eph) = &peer.ephemeral {
        return Some(eph.clone());
    }
    peer.wet_ink.clone().map(|stroke| EphemeralScene {
        gesture_id: 0,
        poses: Vec::new(),
        draft: Some(EphemeralDraft::WetInk { stroke }),
        dimmed: Vec::new(),
    })
}

fn update_cursor_target(prev: &mut SmoothedPeer, target: Option<Vec2>) {
    match (prev.display_pos, target) {
        (Some(cur), Some(tgt)) => {
            let dx = tgt.x - cur.x;
            let dy = tgt.y - cur.y;
            if dx * dx + dy * dy > TELEPORT_SNAP_DIST_SQ {
                prev.display_pos = Some(tgt);
                prev.velocity = Vec2::ZERO;
            }
        }
        (None, Some(tgt)) => {
            prev.display_pos = Some(tgt);
            prev.velocity = Vec2::ZERO;
        }
        (_, None) => {
            prev.display_pos = None;
            prev.velocity = Vec2::ZERO;
        }
    }
}

fn step_cursor_spring(peer: &mut SmoothedPeer, dt: f64, exp: f64) -> bool {
    let (Some(cur), Some(target)) = (peer.display_pos, peer.presence.cursor) else {
        return false;
    };
    let offset_x = cur.x - target.x;
    let offset_y = cur.y - target.y;
    let vel_sq = peer.velocity.x * peer.velocity.x + peer.velocity.y * peer.velocity.y;
    if offset_x * offset_x + offset_y * offset_y <= SETTLE_DIST_SQ && vel_sq <= SETTLE_VEL_SQ {
        if offset_x != 0.0 || offset_y != 0.0 || vel_sq != 0.0 {
            peer.display_pos = Some(target);
            peer.velocity = Vec2::ZERO;
            return true;
        }
        return false;
    }
    let (next_x, vel_x) = step_axis(offset_x, peer.velocity.x, dt, exp);
    let (next_y, vel_y) = step_axis(offset_y, peer.velocity.y, dt, exp);
    if next_x * next_x + next_y * next_y <= SETTLE_DIST_SQ
        && vel_x * vel_x + vel_y * vel_y <= SETTLE_VEL_SQ
    {
        peer.display_pos = Some(target);
        peer.velocity = Vec2::ZERO;
    } else {
        peer.display_pos = Some(Vec2::new(target.x + next_x, target.y + next_y));
        peer.velocity = Vec2::new(vel_x, vel_y);
    }
    true
}

impl CanvasEngine {
    fn focused_presence_node(&self) -> Option<NodeId> {
        match &self.tool {
            ToolState::EditingText { node_id, .. } | ToolState::InteractingWidget { node_id } => {
                Some(node_id.clone())
            }
            _ => self
                .inline_edit
                .section
                .clone()
                .or_else(|| self.inline_edit.connector.clone())
                .or_else(|| self.inline_edit.widget.clone()),
        }
    }

    fn local_presence_selection(&self) -> (Vec<NodeId>, Option<NodeId>) {
        let selected: Vec<NodeId> = self
            .selection
            .iter()
            .take(canvas_schema::MAX_PRESENCE_SELECTED_IDS)
            .cloned()
            .collect();
        (selected, self.focused_presence_node())
    }

    pub(crate) fn sync_presence_selection_if_changed(&mut self) {
        if !self.sync.is_connected() {
            return;
        }
        let (selected, focused) = self.local_presence_selection();
        if self
            .peers
            .local_selection_changed(&selected, focused.as_ref())
        {
            let cursor = self.peers.last_local_cursor();
            self.queue_presence_world(cursor);
        }
    }

    fn queue_presence_world(&mut self, cursor_world: Option<Vec2>) {
        let tool = self.tool_mode.as_str();
        let ephemeral = if ephemeral::tool_has_ephemeral(&self.tool) {
            let gid = *self.active_gesture_id.get_or_insert_with(|| {
                let id = self.next_gesture_id;
                self.next_gesture_id = self.next_gesture_id.saturating_add(1);
                id
            });
            ephemeral::extract_ephemeral_scene(&self.sync.view_doc, &self.tool, gid)
        } else {
            self.active_gesture_id = None;
            None
        };
        let (selected, focused) = self.local_presence_selection();
        self.peers
            .record_local_emit(cursor_world, selected.clone(), focused.clone());
        self.sync.queue_presence(PresencePayload {
            cursor: cursor_world,
            tool: tool.to_owned(),
            ephemeral,
            selected,
            focused,
        });
    }

    /// Queue an ephemeral presence update (cursor + selection/focus + active ephemeral overlay) from screen coords.
    pub fn queue_presence_screen(&mut self, screen_pos: Option<Vec2>) {
        let cursor_world = screen_pos
            .filter(|p| p.is_finite())
            .map(|p| self.camera.screen_to_world(p))
            .filter(|&w| is_bounded_world(w));
        self.queue_presence_world(cursor_world);
    }
}

#[cfg(test)]
mod tests;
