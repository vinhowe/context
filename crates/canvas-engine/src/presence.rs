use crate::ephemeral::{ResolvedDraft, ResolvedPose};
use crate::ephemeral_peer::SmoothedPeerScene;
use crate::ephemeral_spring::{SPRING_OMEGA, step_axis};
use canvas_math::{Camera, Vec2};
use canvas_schema::{ClientId, ClientKind, EphemeralDraft, EphemeralScene, NodeId, PeerPresence};
use canvas_sync::BoardDoc;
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
}

impl PeerTracker {
    pub fn clear(&mut self) {
        self.peers.clear();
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

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::InkStroke;

    fn peer(id: &str, cursor: Option<Vec2>) -> PeerPresence {
        PeerPresence {
            client_id: ClientId(id.to_owned()),
            display_name: id.to_owned(),
            is_agent: false,
            client_kind: ClientKind::Web,
            cursor,
            tool: "ink".to_owned(),
            hue: 200.0,
            wet_ink: None,
            ephemeral: None,
        }
    }

    #[test]
    fn first_appearance_snaps_without_flying_in_from_origin() {
        let mut tracker = PeerTracker::default();
        tracker.apply_peers(
            vec![peer("p1", Some(Vec2::new(500.0, 300.0)))],
            &ClientId("me".to_owned()),
            None,
        );
        let screen = tracker.project_screen(Camera::default());
        assert_eq!(screen.len(), 1);
        assert_eq!(screen[0].screen_x, Some(500.0));
        assert_eq!(screen[0].screen_y, Some(300.0));
        assert_eq!(tracker.step(1.0 / 60.0), PresenceStep::default());
    }

    #[test]
    fn critically_damped_spring_converges_monotonically_without_overshoot_and_settles() {
        let mut tracker = PeerTracker::default();
        let me = ClientId("me".to_owned());
        tracker.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me, None);
        tracker.apply_peers(vec![peer("p1", Some(Vec2::new(100.0, 0.0)))], &me, None);

        let mut prev_x = 0.0_f64;
        for _ in 0..60 {
            let _ = tracker.step(1.0 / 120.0);
            let x = tracker.project_screen(Camera::default())[0]
                .screen_x
                .unwrap();
            assert!(x >= prev_x - 1e-9, "cursor moved backwards: {x} < {prev_x}");
            assert!(x <= 100.0 + 1e-6, "critically damped spring overshot: {x}");
            prev_x = x;
        }
        assert!((prev_x - 100.0).abs() < 0.25);
        assert!(!tracker.step(1.0 / 120.0).cursors_moved);
    }

    #[test]
    fn remote_wet_ink_unspools_fractionally_and_settles() {
        let mut tracker = PeerTracker::default();
        let me = ClientId("me".to_owned());
        let mut p = peer("p1", Some(Vec2::new(50.0, 50.0)));
        p.wet_ink = Some(InkStroke {
            origin: Vec2::new(0.0, 0.0),
            created_at_ms: 42,
            color: canvas_math::Oklch::new(0.5, 0.1, 240.0, 1.0),
            base_width: 4.0,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
            points: vec![
                canvas_schema::InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
                canvas_schema::InkPointDelta {
                    dx: 20.0,
                    dy: 0.0,
                    dt_ms: 10,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
                canvas_schema::InkPointDelta {
                    dx: 20.0,
                    dy: 0.0,
                    dt_ms: 10,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
                canvas_schema::InkPointDelta {
                    dx: 20.0,
                    dy: 0.0,
                    dt_ms: 10,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
            ],
        });
        tracker.apply_peers(vec![p], &me, None);
        let ResolvedDraft::WetInk {
            revealed: initial, ..
        } = tracker.remote_drafts().next().unwrap().1
        else {
            panic!("expected wet ink draft");
        };
        assert!((initial - 1.0).abs() < 1e-6);

        let first = tracker.step(1.0 / 120.0);
        assert!(first.scene_moved);
        let ResolvedDraft::WetInk { revealed: mid, .. } = tracker.remote_drafts().next().unwrap().1
        else {
            panic!("expected wet ink draft");
        };
        assert!(mid > 1.0 && mid < 4.0);

        for _ in 0..40 {
            let _ = tracker.step(1.0 / 120.0);
        }
        let ResolvedDraft::WetInk { revealed: end, .. } = tracker.remote_drafts().next().unwrap().1
        else {
            panic!("expected wet ink draft");
        };
        assert!((end - 4.0).abs() < 1e-6);
        assert!(!tracker.step(1.0 / 120.0).scene_moved);
    }

    #[test]
    fn analytical_spring_is_framerate_independent_between_60hz_and_120hz() {
        let me = ClientId("me".to_owned());
        let mut t60 = PeerTracker::default();
        let mut t120 = PeerTracker::default();
        for t in [&mut t60, &mut t120] {
            t.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me, None);
            t.apply_peers(vec![peer("p1", Some(Vec2::new(200.0, 120.0)))], &me, None);
        }
        for _ in 0..6 {
            let _ = t60.step(1.0 / 60.0);
        }
        for _ in 0..12 {
            let _ = t120.step(1.0 / 120.0);
        }
        let p60 = t60.project_screen(Camera::default());
        let p120 = t120.project_screen(Camera::default());
        assert!((p60[0].screen_x.unwrap() - p120[0].screen_x.unwrap()).abs() < 1e-6);
        assert!((p60[0].screen_y.unwrap() - p120[0].screen_y.unwrap()).abs() < 1e-6);
    }
}
