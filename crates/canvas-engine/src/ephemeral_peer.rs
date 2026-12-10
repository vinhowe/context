use crate::ephemeral::{ResolvedDraft, ResolvedPose};
use crate::ephemeral_draft::SmoothedDraft;
use crate::ephemeral_spring::{
    ANG_EPS, ANG_VEL_EPS, POS_EPS, POS_VEL_EPS, SmoothedEndpoint, SmoothedInkTransform,
    SpringScalar, TELEPORT_SNAP_DIST, rect_is_finite, shortest_angle_target,
};
use canvas_math::Rect;
use canvas_schema::{
    EphemeralScene, LiveNodePose, Node, NodeId, NodeKind, TextSizing, is_valid_media_crop,
};
use canvas_sync::BoardDoc;
use std::collections::{BTreeMap, BTreeSet};

const CROP_EPS: f64 = 1e-4;
const CROP_VEL_EPS: f64 = 1e-3;

#[derive(Debug, Clone)]
struct SmoothedCrop {
    x: SpringScalar,
    y: SpringScalar,
    w: SpringScalar,
    h: SpringScalar,
}

impl SmoothedCrop {
    fn from_incoming(target: Rect, init: Option<Rect>, snap: bool) -> Self {
        let base = if snap { target } else { init.unwrap_or(target) };
        Self {
            x: SpringScalar::towards(base.x, target.x),
            y: SpringScalar::towards(base.y, target.y),
            w: SpringScalar::towards(base.width, target.width),
            h: SpringScalar::towards(base.height, target.height),
        }
    }

    fn update(&mut self, target: Rect) {
        self.x.set_target(target.x, 1.0);
        self.y.set_target(target.y, 1.0);
        self.w.set_target(target.width, 1.0);
        self.h.set_target(target.height, 1.0);
    }

    fn step(&mut self, dt: f64, exp: f64) -> bool {
        let mut moved = false;
        moved |= self.x.step(dt, exp, (CROP_EPS, CROP_VEL_EPS));
        moved |= self.y.step(dt, exp, (CROP_EPS, CROP_VEL_EPS));
        moved |= self.w.step(dt, exp, (CROP_EPS, CROP_VEL_EPS));
        moved |= self.h.step(dt, exp, (CROP_EPS, CROP_VEL_EPS));
        moved
    }

    fn current(&self) -> Rect {
        Rect::new(
            self.x.cur.clamp(0.0, 1.0),
            self.y.cur.clamp(0.0, 1.0),
            self.w.cur.clamp(1e-4, 1.0),
            self.h.cur.clamp(1e-4, 1.0),
        )
    }
}

#[derive(Debug, Clone)]
struct SmoothedPose {
    x: SpringScalar,
    y: SpringScalar,
    w: SpringScalar,
    h: SpringScalar,
    rot: SpringScalar,
    ink: Option<SmoothedInkTransform>,
    connector_endpoints: Option<(SmoothedEndpoint, SmoothedEndpoint)>,
    text_sizing: Option<TextSizing>,
    media_crop: Option<SmoothedCrop>,
}

impl SmoothedPose {
    fn from_incoming(pose: &LiveNodePose, base: Option<&Node>, snap: bool) -> Self {
        let (init_b, init_rot, init_eps, init_crop) = match base {
            Some(node) if !snap => {
                let eps = match &node.kind {
                    NodeKind::Connector { start, end, .. } => Some((start, end)),
                    _ => None,
                };
                let crop = match &node.kind {
                    NodeKind::Media { crop, .. } => {
                        Some(crop.unwrap_or(Rect::new(0.0, 0.0, 1.0, 1.0)))
                    }
                    _ => None,
                };
                (node.bounds, node.rotation_rad, eps, crop)
            }
            _ => (pose.bounds, pose.rotation_rad, None, None),
        };
        let target_rot = if snap {
            pose.rotation_rad
        } else {
            shortest_angle_target(init_rot, pose.rotation_rad)
        };
        let ink = pose
            .ink_transform
            .filter(|xf| xf.is_finite())
            .map(|xf| SmoothedInkTransform::from_incoming(xf, snap));
        let connector_endpoints = pose.connector_endpoints.as_ref().map(|(s, e)| {
            let (is, ie) = init_eps.map_or((None, None), |(a, b)| (Some(a), Some(b)));
            (
                SmoothedEndpoint::from_incoming(s, is),
                SmoothedEndpoint::from_incoming(e, ie),
            )
        });
        let media_crop = pose
            .media_crop
            .filter(|r| is_valid_media_crop(*r))
            .map(|r| SmoothedCrop::from_incoming(r, init_crop, snap));
        Self {
            x: SpringScalar::towards(init_b.x, pose.bounds.x),
            y: SpringScalar::towards(init_b.y, pose.bounds.y),
            w: SpringScalar::towards(init_b.width, pose.bounds.width),
            h: SpringScalar::towards(init_b.height, pose.bounds.height),
            rot: SpringScalar::towards(init_rot, target_rot),
            ink,
            connector_endpoints,
            text_sizing: pose.text_sizing,
            media_crop,
        }
    }

    fn update(&mut self, pose: &LiveNodePose) {
        self.x.set_target(pose.bounds.x, TELEPORT_SNAP_DIST);
        self.y.set_target(pose.bounds.y, TELEPORT_SNAP_DIST);
        self.w.set_target(pose.bounds.width, TELEPORT_SNAP_DIST);
        self.h.set_target(pose.bounds.height, TELEPORT_SNAP_DIST);
        self.rot.set_angle_target(pose.rotation_rad);
        self.text_sizing = pose.text_sizing;
        match (
            &mut self.media_crop,
            pose.media_crop.filter(|r| is_valid_media_crop(*r)),
        ) {
            (Some(cur), Some(inc)) => cur.update(inc),
            (slot, inc) => *slot = inc.map(|r| SmoothedCrop::from_incoming(r, None, false)),
        }
        match (
            &mut self.ink,
            pose.ink_transform.filter(|xf| xf.is_finite()),
        ) {
            (Some(cur), Some(inc)) => cur.update(inc),
            (slot, inc) => *slot = inc.map(|xf| SmoothedInkTransform::from_incoming(xf, false)),
        }
        match (&mut self.connector_endpoints, &pose.connector_endpoints) {
            (Some((cs, ce)), Some((is, ie))) => {
                cs.update(is);
                ce.update(ie);
            }
            (slot, inc) => {
                *slot = inc.as_ref().map(|(s, e)| {
                    (
                        SmoothedEndpoint::from_incoming(s, None),
                        SmoothedEndpoint::from_incoming(e, None),
                    )
                });
            }
        }
    }

    fn step(&mut self, dt: f64, exp: f64) -> bool {
        let mut moved = false;
        moved |= self.x.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.y.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.w.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.h.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.rot.step(dt, exp, (ANG_EPS, ANG_VEL_EPS));
        if let Some(ink) = &mut self.ink {
            moved |= ink.step(dt, exp);
        }
        if let Some((s, e)) = &mut self.connector_endpoints {
            moved |= s.step(dt, exp);
            moved |= e.step(dt, exp);
        }
        if let Some(crop) = &mut self.media_crop {
            moved |= crop.step(dt, exp);
        }
        moved
    }

    fn resolved(&self) -> ResolvedPose {
        ResolvedPose {
            bounds: Rect::new(
                self.x.cur,
                self.y.cur,
                self.w.cur.max(1.0),
                self.h.cur.max(1.0),
            ),
            rotation_rad: self.rot.cur,
            ink_transform: self.ink.as_ref().map(SmoothedInkTransform::current),
            connector_endpoints: self
                .connector_endpoints
                .as_ref()
                .map(|(s, e)| (s.current(), e.current())),
            text_sizing: self.text_sizing,
            media_crop: self.media_crop.as_ref().map(SmoothedCrop::current),
        }
    }
}

/// Smoothed ephemeral scene state owned by one remote peer inside `PeerTracker`.
#[derive(Debug, Clone, Default)]
pub struct SmoothedPeerScene {
    active_gesture_id: Option<u64>,
    suppressed_gesture_id: Option<u64>,
    poses: BTreeMap<NodeId, SmoothedPose>,
    draft: Option<SmoothedDraft>,
    dimmed: BTreeSet<NodeId>,
}

impl SmoothedPeerScene {
    pub fn apply_incoming(
        &mut self,
        incoming: Option<EphemeralScene>,
        doc: Option<&BoardDoc>,
        snap_initial: bool,
    ) {
        let Some(eph) = incoming.filter(|e| !e.is_empty()) else {
            self.clear_active();
            return;
        };
        if eph.gesture_id > 0
            && self
                .suppressed_gesture_id
                .is_some_and(|committed| eph.gesture_id <= committed)
        {
            return;
        }
        let gesture_changed = self.active_gesture_id != Some(eph.gesture_id);
        self.active_gesture_id = Some(eph.gesture_id);

        let mut next_poses = BTreeMap::new();
        for pose in &eph.poses {
            if !rect_is_finite(pose.bounds) || !pose.rotation_rad.is_finite() {
                continue;
            }
            let smoothed =
                if !gesture_changed && let Some(mut prev) = self.poses.remove(&pose.node_id) {
                    prev.update(pose);
                    prev
                } else {
                    let base = doc.and_then(|d| d.nodes.get(&pose.node_id));
                    SmoothedPose::from_incoming(pose, base, snap_initial)
                };
            next_poses.insert(pose.node_id.clone(), smoothed);
        }
        self.poses = next_poses;
        SmoothedDraft::update(&mut self.draft, eph.draft);
        self.dimmed = eph.dimmed.into_iter().collect();
    }

    /// Atomically hand off an active remote gesture when that peer's durable `Committed` patch lands.
    pub fn on_committed(&mut self) {
        if let Some(gid) = self.active_gesture_id
            && gid > 0
        {
            self.suppressed_gesture_id =
                Some(self.suppressed_gesture_id.map_or(gid, |prev| prev.max(gid)));
        }
        self.clear_active();
    }

    pub fn step(&mut self, dt: f64, exp: f64, chase: f64) -> bool {
        let mut moved = false;
        for pose in self.poses.values_mut() {
            if pose.step(dt, exp) {
                moved = true;
            }
        }
        if let Some(draft) = &mut self.draft
            && draft.step(dt, exp, chase)
        {
            moved = true;
        }
        moved
    }

    #[must_use]
    pub fn pose(&self, id: &NodeId) -> Option<ResolvedPose> {
        self.poses.get(id).map(SmoothedPose::resolved)
    }

    pub fn pose_ids(&self) -> impl Iterator<Item = &NodeId> {
        self.poses.keys()
    }

    #[must_use]
    pub fn draft(&self) -> Option<ResolvedDraft<'_>> {
        self.draft.as_ref().map(SmoothedDraft::resolved)
    }

    #[must_use]
    pub fn is_dimmed(&self, id: &NodeId) -> bool {
        self.dimmed.contains(id)
    }

    pub fn dimmed_ids(&self) -> impl Iterator<Item = &NodeId> {
        self.dimmed.iter()
    }

    fn clear_active(&mut self) {
        self.active_gesture_id = None;
        self.poses.clear();
        self.draft = None;
        self.dimmed.clear();
    }
}
