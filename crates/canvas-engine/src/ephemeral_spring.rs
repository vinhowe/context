use canvas_math::{Rect, Vec2};
use canvas_schema::{ConnectorEndpoint, InkLiveTransform, NodeId};

/// Critically-damped spring angular frequency (`rad/s`): settles to 95% in ~115ms with zero overshoot.
pub const SPRING_OMEGA: f64 = 24.0;
pub const POS_EPS: f64 = 0.1;
pub const POS_VEL_EPS: f64 = 0.2;
pub const ANG_EPS: f64 = 1e-4;
pub const ANG_VEL_EPS: f64 = 2e-4;
pub const SCALE_EPS: f64 = 1e-4;
pub const SCALE_VEL_EPS: f64 = 2e-4;
pub const TELEPORT_SNAP_DIST: f64 = 4_000.0;

/// 1D analytical critically-damped spring (framerate-independent, zero overshoot).
#[derive(Debug, Clone, Copy, Default)]
pub struct SpringScalar {
    pub cur: f64,
    pub vel: f64,
    pub target: f64,
}

impl SpringScalar {
    #[must_use]
    pub const fn snapped(val: f64) -> Self {
        Self {
            cur: val,
            vel: 0.0,
            target: val,
        }
    }

    #[must_use]
    pub const fn towards(start: f64, target: f64) -> Self {
        Self {
            cur: start,
            vel: 0.0,
            target,
        }
    }

    pub fn set_target(&mut self, target: f64, snap_dist: f64) {
        if !target.is_finite() {
            return;
        }
        if (target - self.cur).abs() > snap_dist {
            self.cur = target;
            self.vel = 0.0;
        }
        self.target = target;
    }

    pub fn set_angle_target(&mut self, raw_target: f64) {
        if !raw_target.is_finite() {
            return;
        }
        self.target = shortest_angle_target(self.cur, raw_target);
    }

    pub fn step(&mut self, dt: f64, exp: f64, eps: (f64, f64)) -> bool {
        let (pos_eps, vel_eps) = eps;
        let offset = self.cur - self.target;
        if offset.abs() <= pos_eps && self.vel.abs() <= vel_eps {
            if offset != 0.0 || self.vel != 0.0 {
                self.cur = self.target;
                self.vel = 0.0;
                return true;
            }
            return false;
        }
        let (next_off, next_vel) = step_axis(offset, self.vel, dt, exp);
        if next_off.abs() <= pos_eps && next_vel.abs() <= vel_eps {
            self.cur = self.target;
            self.vel = 0.0;
        } else {
            self.cur = self.target + next_off;
            self.vel = next_vel;
        }
        true
    }
}

#[must_use]
pub fn step_axis(x: f64, v: f64, dt: f64, exp: f64) -> (f64, f64) {
    let c2 = v + SPRING_OMEGA * x;
    let next_x = (x + c2 * dt) * exp;
    let next_v = (c2 - SPRING_OMEGA * (x + c2 * dt)) * exp;
    (next_x, next_v)
}

#[must_use]
pub fn rect_is_finite(r: Rect) -> bool {
    r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()
}

#[must_use]
pub fn shortest_angle_target(cur: f64, raw_target: f64) -> f64 {
    let tau = core::f64::consts::TAU;
    let diff = (raw_target - cur).rem_euclid(tau);
    let signed = if diff > core::f64::consts::PI {
        diff - tau
    } else {
        diff
    };
    cur + signed
}

#[derive(Debug, Clone)]
pub struct SmoothedInkTransform {
    pivot: Vec2,
    dx: SpringScalar,
    dy: SpringScalar,
    d_rot: SpringScalar,
    scale_x: SpringScalar,
    scale_y: SpringScalar,
}

impl SmoothedInkTransform {
    #[must_use]
    pub fn from_incoming(xf: InkLiveTransform, snap: bool) -> Self {
        if snap {
            Self {
                pivot: xf.pivot,
                dx: SpringScalar::snapped(xf.dx),
                dy: SpringScalar::snapped(xf.dy),
                d_rot: SpringScalar::snapped(xf.d_rot),
                scale_x: SpringScalar::snapped(xf.scale_x),
                scale_y: SpringScalar::snapped(xf.scale_y),
            }
        } else {
            Self {
                pivot: xf.pivot,
                dx: SpringScalar::towards(0.0, xf.dx),
                dy: SpringScalar::towards(0.0, xf.dy),
                d_rot: SpringScalar::towards(0.0, shortest_angle_target(0.0, xf.d_rot)),
                scale_x: SpringScalar::towards(1.0, xf.scale_x),
                scale_y: SpringScalar::towards(1.0, xf.scale_y),
            }
        }
    }

    pub fn update(&mut self, xf: InkLiveTransform) {
        if (xf.pivot - self.pivot).length_sq() > 1e-4 {
            *self = Self::from_incoming(xf, true);
            return;
        }
        self.dx.set_target(xf.dx, TELEPORT_SNAP_DIST);
        self.dy.set_target(xf.dy, TELEPORT_SNAP_DIST);
        self.d_rot.set_angle_target(xf.d_rot);
        self.scale_x.set_target(xf.scale_x, 100.0);
        self.scale_y.set_target(xf.scale_y, 100.0);
    }

    pub fn step(&mut self, dt: f64, exp: f64) -> bool {
        let mut moved = false;
        moved |= self.dx.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.dy.step(dt, exp, (POS_EPS, POS_VEL_EPS));
        moved |= self.d_rot.step(dt, exp, (ANG_EPS, ANG_VEL_EPS));
        moved |= self.scale_x.step(dt, exp, (SCALE_EPS, SCALE_VEL_EPS));
        moved |= self.scale_y.step(dt, exp, (SCALE_EPS, SCALE_VEL_EPS));
        moved
    }

    #[must_use]
    pub fn current(&self) -> InkLiveTransform {
        InkLiveTransform {
            dx: self.dx.cur,
            dy: self.dy.cur,
            pivot: self.pivot,
            d_rot: self.d_rot.cur,
            scale_x: self.scale_x.cur.max(1e-3),
            scale_y: self.scale_y.cur.max(1e-3),
        }
    }
}

#[derive(Debug, Clone)]
pub enum SmoothedEndpoint {
    Free {
        x: SpringScalar,
        y: SpringScalar,
    },
    Bound {
        node_id: NodeId,
        anchor: Vec2,
        mode: Option<canvas_schema::AnchorMode>,
    },
}

impl SmoothedEndpoint {
    #[must_use]
    pub fn from_incoming(ep: &ConnectorEndpoint, initial: Option<&ConnectorEndpoint>) -> Self {
        match ep {
            ConnectorEndpoint::Free { pos } => {
                let start = match initial {
                    Some(ConnectorEndpoint::Free { pos: init_pos }) if init_pos.is_finite() => {
                        *init_pos
                    }
                    _ => *pos,
                };
                Self::Free {
                    x: SpringScalar::towards(start.x, pos.x),
                    y: SpringScalar::towards(start.y, pos.y),
                }
            }
            ConnectorEndpoint::Bound {
                node_id,
                anchor,
                mode,
            } => Self::Bound {
                node_id: node_id.clone(),
                anchor: *anchor,
                mode: *mode,
            },
        }
    }

    pub fn update(&mut self, ep: &ConnectorEndpoint) {
        match (self, ep) {
            (Self::Free { x, y }, ConnectorEndpoint::Free { pos }) => {
                x.set_target(pos.x, TELEPORT_SNAP_DIST);
                y.set_target(pos.y, TELEPORT_SNAP_DIST);
            }
            (slot, other) => *slot = Self::from_incoming(other, None),
        }
    }

    pub fn step(&mut self, dt: f64, exp: f64) -> bool {
        match self {
            Self::Free { x, y } => {
                let mx = x.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                let my = y.step(dt, exp, (POS_EPS, POS_VEL_EPS));
                mx || my
            }
            Self::Bound { .. } => false,
        }
    }

    #[must_use]
    pub fn current(&self) -> ConnectorEndpoint {
        match self {
            Self::Free { x, y } => ConnectorEndpoint::Free {
                pos: Vec2::new(x.cur, y.cur),
            },
            Self::Bound {
                node_id,
                anchor,
                mode,
            } => ConnectorEndpoint::Bound {
                node_id: node_id.clone(),
                anchor: *anchor,
                mode: *mode,
            },
        }
    }
}
