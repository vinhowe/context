//! Shared 3D toolbar spring physics, pose/light/shadow calculation, and 24-float GPU instance packing.
//! Single source of truth shared by Web (`toolbar-3d-physics.ts`) and iPad (`Toolbar3DPhysics.swift`).

use serde::{Deserialize, Serialize};

const MAX_TILT_RAD: f32 = 25.0 * std::f32::consts::PI / 180.0;
pub(crate) const LIGHT_FOLLOW: f32 = 0.65;
const BASE_ANG_RAD: f32 = -112.0 * std::f32::consts::PI / 180.0;
pub(crate) const BASE_LZ: f32 = 0.75;
pub(crate) const FIX_SH_LX: f32 = 0.0;
pub(crate) const FIX_SH_LY: f32 = -0.56;
pub(crate) const SHADOW_SPRING_K: f32 = 240.0;

#[derive(Debug, Clone, Copy)]
pub(crate) struct SpringParams {
    pub(crate) k: f32,
    pub(crate) d: f32,
    pub(crate) eps_v: f32,
    pub(crate) eps_vel: f32,
}

const ROT_SPRING: SpringParams = SpringParams {
    k: 230.0,
    d: 19.0,
    eps_v: 2e-4,
    eps_vel: 1e-3,
};
const LIFT_SPRING: SpringParams = SpringParams {
    k: 260.0,
    d: 20.0,
    eps_v: 5e-4,
    eps_vel: 2e-3,
};
const PRESS_SPRING: SpringParams = SpringParams {
    k: 420.0,
    d: 26.0,
    eps_v: 5e-4,
    eps_vel: 2e-3,
};
const YOFF_SPRING: SpringParams = SpringParams {
    k: 250.0,
    d: 21.0,
    eps_v: 1e-2,
    eps_vel: 5e-2,
};
const SCALE_SPRING: SpringParams = SpringParams {
    k: 250.0,
    d: 21.0,
    eps_v: 5e-4,
    eps_vel: 2e-3,
};
const INV_SPRING: SpringParams = SpringParams {
    k: 320.0,
    d: 36.0,
    eps_v: 1e-3,
    eps_vel: 5e-3,
};
const AWAKE_SPRING: SpringParams = SpringParams {
    k: 260.0,
    d: 32.0,
    eps_v: 1e-3,
    eps_vel: 5e-3,
};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct SpringAxis {
    pub v: f32,
    pub vel: f32,
}

impl SpringAxis {
    pub(crate) fn step(&mut self, target: f32, p: SpringParams, dt: f32) -> bool {
        let a = (target - self.v) * p.k - self.vel * p.d;
        self.vel += a * dt;
        self.v += self.vel * dt;
        if (self.v - target).abs() <= p.eps_v && self.vel.abs() <= p.eps_vel {
            self.v = target;
            self.vel = 0.0;
            return false;
        }
        true
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ToolbarIconSpring {
    pub rx: SpringAxis,
    pub ry: SpringAxis,
    pub lift: SpringAxis,
    pub press: SpringAxis,
    pub y_off: SpringAxis,
    pub scale: SpringAxis,
    pub sh_lx: SpringAxis,
    pub sh_ly: SpringAxis,
    pub inv: SpringAxis,
    pub awake: SpringAxis,
    pub pressed: bool,
}

impl Default for ToolbarIconSpring {
    fn default() -> Self {
        Self {
            rx: SpringAxis::default(),
            ry: SpringAxis::default(),
            lift: SpringAxis::default(),
            press: SpringAxis::default(),
            y_off: SpringAxis::default(),
            scale: SpringAxis { v: 0.96, vel: 0.0 },
            sh_lx: SpringAxis {
                v: FIX_SH_LX,
                vel: 0.0,
            },
            sh_ly: SpringAxis {
                v: FIX_SH_LY,
                vel: 0.0,
            },
            inv: SpringAxis::default(),
            awake: SpringAxis { v: 0.35, vel: 0.0 },
            pressed: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Toolbar3DPointer {
    pub pointer_x: f32,
    pub pointer_y: f32,
    pub pointer_near: bool,
    pub active_idx: i32,
    pub hover_idx: i32,
    pub canvas_pt_w: f32,
    pub canvas_pt_h: f32,
    pub canvas_px_w: f32,
    pub reduce_motion: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Toolbar3DSlotInput {
    pub index: i32,
    pub cx: f32,
    pub cy: f32,
    pub quad_sz: f32,
    pub dock_cx: f32,
    pub dock_cy: f32,
    pub size: f32,
    pub chunk_start: f32,
    pub chunk_count: f32,
    pub r_est: f32,
}

pub(crate) fn base_light() -> (f32, f32, f32) {
    let (sin_a, cos_a) = BASE_ANG_RAD.sin_cos();
    (cos_a * 0.66, sin_a * 0.66, BASE_LZ)
}

fn compute_light(slot: Toolbar3DSlotInput, ptr: Toolbar3DPointer) -> [f32; 3] {
    let base = base_light();
    if !ptr.pointer_near || ptr.reduce_motion {
        return [base.0, base.1, base.2];
    }
    let dx = ((ptr.pointer_x - slot.dock_cx) / 260.0).clamp(-1.0, 1.0);
    let dy = ((ptr.pointer_y - slot.dock_cy) / 260.0).clamp(-1.0, 1.0);
    let lx = base.0 + dx * LIGHT_FOLLOW * 0.58;
    let ly = base.1 + dy * LIGHT_FOLLOW * 0.58;
    let len = (lx * lx + ly * ly + base.2 * base.2).sqrt().max(1e-6);
    [lx / len, ly / len, base.2 / len]
}

fn compute_pose_targets(slot: Toolbar3DSlotInput, ptr: Toolbar3DPointer) -> [f32; 3] {
    let lift = if slot.index == ptr.active_idx {
        0.16
    } else {
        0.0
    };
    if !ptr.pointer_near || ptr.reduce_motion {
        return [0.0, 0.0, lift];
    }
    let denom = (slot.size * 0.65).max(1.0);
    let dx = (ptr.pointer_x - slot.dock_cx) / denom;
    let dy = (ptr.pointer_y - slot.dock_cy) / denom;
    let clamped_x = dx.clamp(-1.0, 1.0);
    let clamped_y = dy.clamp(-1.0, 1.0);
    if slot.index == ptr.hover_idx {
        return [-clamped_y * MAX_TILT_RAD, clamped_x * MAX_TILT_RAD, 0.72];
    }
    let dist = dx.hypot(dy);
    if dist >= 2.6 {
        return [0.0, 0.0, lift];
    }
    let fall = (1.0 - dist / 2.6).powi(2) * 0.32;
    [
        -clamped_y * MAX_TILT_RAD * fall,
        clamped_x * MAX_TILT_RAD * fall,
        lift.max(fall * 0.35),
    ]
}

fn compute_shadow_target(slot: Toolbar3DSlotInput, ptr: Toolbar3DPointer) -> [f32; 2] {
    if !ptr.pointer_near || ptr.reduce_motion {
        return [FIX_SH_LX, FIX_SH_LY];
    }
    let dx = ((ptr.pointer_x - slot.dock_cx) / 260.0).clamp(-1.0, 1.0);
    let dy = ((ptr.pointer_y - slot.dock_cy) / 260.0).clamp(-1.0, 1.0);
    [
        FIX_SH_LX * 0.45 + dx * LIGHT_FOLLOW * 0.62,
        FIX_SH_LY * 0.45 + dy * LIGHT_FOLLOW * 0.62,
    ]
}

fn snap_reduce_motion(
    spring: &mut ToolbarIconSpring,
    lift_target: f32,
    is_act: bool,
    target_scale: f32,
    target_awake: f32,
) {
    spring.rx = SpringAxis::default();
    spring.ry = SpringAxis::default();
    spring.lift = SpringAxis {
        v: lift_target,
        vel: 0.0,
    };
    spring.press = SpringAxis {
        v: if spring.pressed { 0.5 } else { 0.0 },
        vel: 0.0,
    };
    spring.y_off = SpringAxis::default();
    spring.scale = SpringAxis {
        v: target_scale,
        vel: 0.0,
    };
    spring.sh_lx = SpringAxis {
        v: FIX_SH_LX,
        vel: 0.0,
    };
    spring.sh_ly = SpringAxis {
        v: FIX_SH_LY,
        vel: 0.0,
    };
    spring.inv = SpringAxis {
        v: if is_act { 1.0 } else { 0.0 },
        vel: 0.0,
    };
    spring.awake = SpringAxis {
        v: target_awake,
        vel: 0.0,
    };
}

#[expect(
    clippy::cast_precision_loss,
    reason = "toolbar slot index < 32 fits f32"
)]
fn pack_icon_instance(
    spring: &ToolbarIconSpring,
    slot: Toolbar3DSlotInput,
    ptr: Toolbar3DPointer,
) -> [f32; 24] {
    let q_sz = slot.quad_sz * spring.scale.v;
    let q_cy = slot.cy + spring.y_off.v;
    let inv_w = 1.0 / ptr.canvas_pt_w.max(1.0);
    let inv_h = 1.0 / ptr.canvas_pt_h.max(1.0);
    let nw = q_sz * inv_w;
    let light = compute_light(slot, ptr);
    let sh_len =
        (spring.sh_lx.v * spring.sh_lx.v + spring.sh_ly.v * spring.sh_ly.v + BASE_LZ * BASE_LZ)
            .sqrt()
            .max(1e-6);
    let persp = (14.0_f32 * std::f32::consts::PI / 180.0 * 0.5).tan();
    [
        (slot.cx - q_sz * 0.5) * inv_w,
        (q_cy - q_sz * 0.5) * inv_h,
        nw,
        q_sz * inv_h,
        spring.rx.v,
        spring.ry.v,
        spring.lift.v,
        spring.press.v,
        slot.chunk_start,
        slot.chunk_count,
        slot.r_est,
        128.0 / (nw * ptr.canvas_px_w).max(1.0),
        light[0],
        light[1],
        light[2],
        persp,
        spring.sh_lx.v / sh_len,
        spring.sh_ly.v / sh_len,
        BASE_LZ / sh_len,
        slot.index as f32,
        spring.inv.v.clamp(0.0, 1.0),
        spring.awake.v.clamp(0.0, 1.0),
        0.0,
        0.0,
    ]
}

/// Step one icon's springs by `dt` seconds and pack its 24-float GPU instance payload.
/// Returns `(still_animating, packed_24_floats)`.
#[must_use]
pub fn step_and_pack_toolbar_icon(
    spring: &mut ToolbarIconSpring,
    slot: Toolbar3DSlotInput,
    ptr: Toolbar3DPointer,
    dt: f32,
) -> (bool, [f32; 24]) {
    let dt = if dt.is_finite() && dt > 0.0 { dt } else { 0.0 };
    let pose = compute_pose_targets(slot, ptr);
    let is_hov = slot.index == ptr.hover_idx;
    let is_act = slot.index == ptr.active_idx;
    let target_scale = if is_act || is_hov { 1.02 } else { 0.96 };
    let target_awake = if is_act {
        1.0
    } else if is_hov {
        0.88
    } else {
        0.0
    };
    let shadow_target = compute_shadow_target(slot, ptr);
    let sh_spring = SpringParams {
        k: SHADOW_SPRING_K,
        d: 2.0 * SHADOW_SPRING_K.sqrt(),
        eps_v: 5e-4,
        eps_vel: 2e-3,
    };
    let moving = if ptr.reduce_motion {
        snap_reduce_motion(spring, pose[2], is_act, target_scale, target_awake);
        false
    } else {
        let mut any = false;
        any |= spring.rx.step(pose[0], ROT_SPRING, dt);
        any |= spring.ry.step(pose[1], ROT_SPRING, dt);
        any |= spring.lift.step(pose[2], LIFT_SPRING, dt);
        any |= spring
            .press
            .step(if spring.pressed { 1.0 } else { 0.0 }, PRESS_SPRING, dt);
        any |= spring.y_off.step(0.0, YOFF_SPRING, dt);
        any |= spring.scale.step(target_scale, SCALE_SPRING, dt);
        any |= spring.sh_lx.step(shadow_target[0], sh_spring, dt);
        any |= spring.sh_ly.step(shadow_target[1], sh_spring, dt);
        any |= spring
            .inv
            .step(if is_act { 1.0 } else { 0.0 }, INV_SPRING, dt);
        any |= spring.awake.step(target_awake, AWAKE_SPRING, dt);
        any
    };
    (moving, pack_icon_instance(spring, slot, ptr))
}

impl ToolbarIconSpring {
    fn from_flat(a: &[f32; 21]) -> Self {
        let ax = |i: usize| SpringAxis {
            v: a.get(i).copied().unwrap_or(0.0),
            vel: a.get(i + 1).copied().unwrap_or(0.0),
        };
        Self {
            rx: ax(0),
            ry: ax(2),
            lift: ax(4),
            press: ax(6),
            y_off: ax(8),
            scale: ax(10),
            sh_lx: ax(12),
            sh_ly: ax(14),
            inv: ax(16),
            awake: ax(18),
            pressed: a.get(20).copied().unwrap_or(0.0) > 0.5,
        }
    }

    const fn to_flat(self) -> [f32; 21] {
        [
            self.rx.v,
            self.rx.vel,
            self.ry.v,
            self.ry.vel,
            self.lift.v,
            self.lift.vel,
            self.press.v,
            self.press.vel,
            self.y_off.v,
            self.y_off.vel,
            self.scale.v,
            self.scale.vel,
            self.sh_lx.v,
            self.sh_lx.vel,
            self.sh_ly.v,
            self.sh_ly.vel,
            self.inv.v,
            self.inv.vel,
            self.awake.v,
            self.awake.vel,
            if self.pressed { 1.0 } else { 0.0 },
        ]
    }
}

/// Zero-allocation flat-float entrypoint for 120Hz FFI/WASM callers.
#[expect(
    clippy::cast_possible_truncation,
    reason = "toolbar slot indices fit in i32"
)]
pub fn step_and_pack_toolbar_icon_flat(
    spring_inout: &mut [f32; 21],
    slot_in: &[f32; 10],
    ptr_in: &[f32; 9],
    dt: f32,
    out_24: &mut [f32; 24],
) -> bool {
    let mut spring = ToolbarIconSpring::from_flat(spring_inout);
    let s = |i: usize| slot_in.get(i).copied().unwrap_or(0.0);
    let p = |i: usize| ptr_in.get(i).copied().unwrap_or(0.0);
    let slot = Toolbar3DSlotInput {
        index: s(0) as i32,
        cx: s(1),
        cy: s(2),
        quad_sz: s(3),
        dock_cx: s(4),
        dock_cy: s(5),
        size: s(6),
        chunk_start: s(7),
        chunk_count: s(8),
        r_est: s(9),
    };
    let ptr = Toolbar3DPointer {
        pointer_x: p(0),
        pointer_y: p(1),
        pointer_near: p(2) > 0.5,
        active_idx: p(3) as i32,
        hover_idx: p(4) as i32,
        canvas_pt_w: p(5),
        canvas_pt_h: p(6),
        canvas_px_w: p(7),
        reduce_motion: p(8) > 0.5,
    };
    let (moving, packed) = step_and_pack_toolbar_icon(&mut spring, slot, ptr, dt);
    *spring_inout = spring.to_flat();
    *out_24 = packed;
    moving
}
