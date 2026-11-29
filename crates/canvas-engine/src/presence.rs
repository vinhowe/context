use canvas_math::{Camera, Vec2};
use canvas_schema::{ClientId, ClientKind, InkStroke, PeerPresence};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Critically-damped spring angular frequency (`rad/s`): settles to 95% in ~115ms with zero overshoot.
const SPRING_OMEGA: f64 = 24.0;
/// Exponential chase rate (`1/s`) for remote wet-ink playout, matched to `SPRING_OMEGA`.
const WET_INK_CHASE_RATE: f64 = 24.0;
const MAX_STEP_DT_SECS: f64 = 0.1;
const SETTLE_DIST_SQ: f64 = 0.01;
const SETTLE_VEL_SQ: f64 = 0.04;
const WET_INK_SETTLE_EPS: f64 = 0.02;
const TELEPORT_SNAP_DIST_SQ: f64 = 16_000_000.0;

/// Result of advancing remote peer smoothing by one animation frame.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PresenceStep {
    pub cursors_moved: bool,
    pub ink_moved: bool,
}

impl PresenceStep {
    /// Encode as a compact bitmask for WASM/FFI (`1 = cursors`, `2 = wet ink`, `3 = both`).
    #[must_use]
    pub const fn to_bits(self) -> u8 {
        (if self.cursors_moved { 1 } else { 0 }) | (if self.ink_moved { 2 } else { 0 })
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
    wet_created_at_ms: i64,
    wet_revealed: f64,
}

/// World-space critically-damped spring tracker for remote peer cursors.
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

    /// Replace active peers from a server presence broadcast while preserving spring velocity
    /// and continuous wet-ink playout progress.
    pub fn apply_peers(&mut self, incoming: Vec<PeerPresence>, local_id: &ClientId) {
        let mut next = BTreeMap::new();
        for peer in incoming {
            if &peer.client_id == local_id {
                continue;
            }
            let target = peer.cursor.filter(|p| p.is_finite());
            let smoothed = if let Some(mut prev) = self.peers.remove(&peer.client_id) {
                update_wet_reveal(&mut prev, peer.wet_ink.as_ref());
                prev.presence = peer;
                update_cursor_target(&mut prev, target);
                prev
            } else {
                let (created_at, revealed) = initial_wet_reveal(peer.wet_ink.as_ref());
                SmoothedPeer {
                    presence: peer,
                    display_pos: target,
                    velocity: Vec2::ZERO,
                    wet_created_at_ms: created_at,
                    wet_revealed: revealed,
                }
            };
            next.insert(smoothed.presence.client_id.clone(), smoothed);
        }
        self.peers = next;
    }

    /// Advance all active peer cursor springs and fractional wet-ink playouts by `dt_secs`.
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
            if step_wet_reveal(peer, chase) {
                result.ink_moved = true;
            }
        }
        result
    }

    /// Iterate active ephemeral mid-draw ink strokes paired with their fractional revealed point count.
    pub fn remote_wet_strokes(&self) -> impl Iterator<Item = (&InkStroke, f64)> {
        self.peers.values().filter_map(|entry| {
            entry
                .presence
                .wet_ink
                .as_ref()
                .map(|stroke| (stroke, entry.wet_revealed))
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
                }
            })
            .collect()
    }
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

fn initial_wet_reveal(stroke: Option<&InkStroke>) -> (i64, f64) {
    match stroke {
        Some(s) if !s.points.is_empty() => (s.created_at_ms, 1.0),
        _ => (0, 0.0),
    }
}

#[allow(clippy::cast_precision_loss)]
fn update_wet_reveal(prev: &mut SmoothedPeer, incoming: Option<&InkStroke>) {
    let Some(stroke) = incoming else {
        prev.wet_created_at_ms = 0;
        prev.wet_revealed = 0.0;
        return;
    };
    let len = stroke.points.len() as f64;
    if prev.wet_created_at_ms == stroke.created_at_ms && prev.wet_revealed >= 1.0 {
        prev.wet_revealed = prev.wet_revealed.clamp(1.0, len.max(1.0));
    } else {
        prev.wet_created_at_ms = stroke.created_at_ms;
        prev.wet_revealed = if stroke.points.is_empty() { 0.0 } else { 1.0 };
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

#[allow(clippy::cast_precision_loss)]
fn step_wet_reveal(peer: &mut SmoothedPeer, chase: f64) -> bool {
    let Some(stroke) = peer.presence.wet_ink.as_ref() else {
        return false;
    };
    let target = stroke.points.len() as f64;
    let remaining = target - peer.wet_revealed;
    if remaining <= 1e-6 {
        return false;
    }
    let next = peer.wet_revealed + remaining * chase;
    peer.wet_revealed = if target - next <= WET_INK_SETTLE_EPS {
        target
    } else {
        next
    };
    true
}

fn step_axis(x: f64, v: f64, dt: f64, exp: f64) -> (f64, f64) {
    let c2 = v + SPRING_OMEGA * x;
    let next_x = (x + c2 * dt) * exp;
    let next_v = (c2 - SPRING_OMEGA * (x + c2 * dt)) * exp;
    (next_x, next_v)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        }
    }

    #[test]
    fn first_appearance_snaps_without_flying_in_from_origin() {
        let mut tracker = PeerTracker::default();
        tracker.apply_peers(
            vec![peer("p1", Some(Vec2::new(500.0, 300.0)))],
            &ClientId("me".to_owned()),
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
        tracker.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me);
        tracker.apply_peers(vec![peer("p1", Some(Vec2::new(100.0, 0.0)))], &me);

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
        tracker.apply_peers(vec![p], &me);
        let (_, initial) = tracker.remote_wet_strokes().next().unwrap();
        assert!((initial - 1.0).abs() < 1e-6);

        let first = tracker.step(1.0 / 120.0);
        assert!(first.ink_moved);
        let (_, mid) = tracker.remote_wet_strokes().next().unwrap();
        assert!(mid > 1.0 && mid < 4.0);

        for _ in 0..40 {
            let _ = tracker.step(1.0 / 120.0);
        }
        let (_, end) = tracker.remote_wet_strokes().next().unwrap();
        assert!((end - 4.0).abs() < 1e-6);
        assert!(!tracker.step(1.0 / 120.0).ink_moved);
    }

    #[test]
    fn analytical_spring_is_framerate_independent_between_60hz_and_120hz() {
        let me = ClientId("me".to_owned());
        let mut t60 = PeerTracker::default();
        let mut t120 = PeerTracker::default();
        for t in [&mut t60, &mut t120] {
            t.apply_peers(vec![peer("p1", Some(Vec2::new(0.0, 0.0)))], &me);
            t.apply_peers(vec![peer("p1", Some(Vec2::new(200.0, 120.0)))], &me);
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
