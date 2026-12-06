//! Shared 3D Context logo spring physics, cursor/hover relighting, and 24-float GPU instance packing.
//! Single source of truth shared by Web (`logo-3d-renderer.ts`) and iPad (`ContextLogo3DEngine.swift`).

use crate::toolbar_3d::{
    BASE_LZ, FIX_SH_LX, FIX_SH_LY, LIGHT_FOLLOW, SHADOW_SPRING_K, SpringAxis, SpringParams,
    base_light,
};

const MAX_LOGO_TILT_RAD: f32 = 18.0 * std::f32::consts::PI / 180.0;
const REST_AWAKE: f32 = 0.46;
const HOVER_AWAKE: f32 = 1.0;

const ROT: SpringParams = SpringParams {
    k: 220.0,
    d: 20.0,
    eps_v: 2e-4,
    eps_vel: 1e-3,
};
const LIFT: SpringParams = SpringParams {
    k: 240.0,
    d: 21.0,
    eps_v: 5e-4,
    eps_vel: 2e-3,
};
const LIGHT: SpringParams = SpringParams {
    k: 180.0,
    d: 22.0,
    eps_v: 1e-3,
    eps_vel: 2e-3,
};
const AWAKE: SpringParams = SpringParams {
    k: 220.0,
    d: 26.0,
    eps_v: 1e-3,
    eps_vel: 2e-3,
};
const INV: SpringParams = SpringParams {
    k: 180.0,
    d: 26.0,
    eps_v: 1e-3,
    eps_vel: 2e-3,
};

/// Compute the 9 target axis values `[rx, ry, lift, lx, ly, sh_lx, sh_ly, awake, inv]`.
fn logo_targets(inp: &[f32; 12], target_inv: f32) -> [f32; 9] {
    let f = |i: usize| inp.get(i).copied().unwrap_or(0.0);
    let base = base_light();
    let pressed = f(5) > 0.5;
    let rest = [
        0.0,
        0.0,
        if pressed { 0.22 } else { 0.0 },
        base.0,
        base.1,
        FIX_SH_LX,
        FIX_SH_LY,
        if pressed { HOVER_AWAKE } else { REST_AWAKE },
        target_inv,
    ];
    let (dx, dy) = (f(1), f(2));
    if f(0) <= 0.5 || !dx.is_finite() || !dy.is_finite() {
        return rest;
    }
    let span = f(3).max(1.0);
    let (norm_x, norm_y) = ((dx / span).clamp(-1.0, 1.0), (dy / span).clamp(-1.0, 1.0));
    let prox = f(4);
    if prox > 0.0 {
        let max_dist = prox * 1.5;
        let dist = dx.hypot(dy);
        if dist >= max_dist {
            return rest;
        }
        let near = (1.0 - dist / max_dist).max(0.0);
        let l_span = (prox * 0.75).max(1.0);
        let (light_x, light_y) = (
            (dx / l_span).clamp(-1.0, 1.0),
            (dy / l_span).clamp(-1.0, 1.0),
        );
        let tilt_w = near.powf(1.35);
        let awake_w = (near.powf(0.75) * 1.15).min(1.0);
        return [
            -norm_y * MAX_LOGO_TILT_RAD * tilt_w,
            norm_x * MAX_LOGO_TILT_RAD * tilt_w,
            0.38 * near.powf(1.6),
            base.0 * (1.0 - 0.55 * near) + light_x * LIGHT_FOLLOW * 1.25 * near,
            base.1 * (1.0 - 0.55 * near) + light_y * LIGHT_FOLLOW * 1.25 * near,
            FIX_SH_LX * (1.0 - 0.55 * near) + light_x * LIGHT_FOLLOW * 0.75 * near,
            FIX_SH_LY * (1.0 - 0.55 * near) + light_y * LIGHT_FOLLOW * 0.75 * near,
            REST_AWAKE + (HOVER_AWAKE - REST_AWAKE) * awake_w,
            target_inv,
        ];
    }
    [
        norm_y * MAX_LOGO_TILT_RAD,
        -norm_x * MAX_LOGO_TILT_RAD,
        0.26,
        base.0 + norm_x * LIGHT_FOLLOW,
        base.1 + norm_y * LIGHT_FOLLOW,
        FIX_SH_LX + norm_x * 0.35,
        FIX_SH_LY + norm_y * 0.35,
        HOVER_AWAKE,
        target_inv,
    ]
}

fn pack_logo_24(s: &[f32; 18], inp: &[f32; 12]) -> [f32; 24] {
    let v = |i: usize| s.get(i).copied().unwrap_or(0.0);
    let f = |i: usize| inp.get(i).copied().unwrap_or(0.0);
    let (lx, ly, shadow_x, shadow_y) = (v(6), v(8), v(10), v(12));
    let l_len = (lx * lx + ly * ly + BASE_LZ * BASE_LZ).sqrt().max(1e-4);
    let sh_len = (shadow_x * shadow_x + shadow_y * shadow_y + BASE_LZ * BASE_LZ)
        .sqrt()
        .max(1e-4);
    let persp = (14.0_f32 * std::f32::consts::PI / 180.0 * 0.5).tan();
    [
        0.0,
        0.0,
        1.0,
        1.0,
        v(0),
        v(2),
        v(4),
        if f(5) > 0.5 { 0.35 } else { 0.0 },
        f(8),
        f(9),
        f(10),
        128.0 / f(11).max(1.0),
        lx / l_len,
        ly / l_len,
        BASE_LZ / l_len,
        persp,
        shadow_x / sh_len,
        shadow_y / sh_len,
        BASE_LZ / sh_len,
        0.0,
        v(16).clamp(0.0, 1.0),
        v(14).clamp(0.0, 1.0),
        0.0,
        0.0,
    ]
}

/// Zero-allocation 120Hz flat-float entrypoint for FFI/WASM callers.
/// `spring_inout`: 9 `(value, velocity)` pairs `[rx, ry, lift, lx, ly, sh_lx, sh_ly, awake, inv]`.
/// `input`: `[has_ptr, dx, dy, hover_span, prox_radius, is_pressed, target_inv, snap_rest, chunk_start, chunk_count, r_est, side_px]`.
pub fn step_and_pack_logo_3d_flat(
    spring_inout: &mut [f32; 18],
    input: &[f32; 12],
    dt: f32,
    out_24: &mut [f32; 24],
) -> bool {
    let dt = if dt.is_finite() && dt > 0.0 { dt } else { 0.0 };
    let raw_inv = input.get(6).copied().unwrap_or(0.0);
    let target_inv = if raw_inv.is_finite() {
        raw_inv.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let snap = input.get(7).copied().unwrap_or(0.0) > 0.5;
    let base = base_light();
    let moving = if snap {
        let rest = [
            0.0, 0.0, 0.0, base.0, base.1, FIX_SH_LX, FIX_SH_LY, REST_AWAKE, target_inv,
        ];
        for (pair, &val) in spring_inout.chunks_exact_mut(2).zip(&rest) {
            if let [v, vel] = pair {
                *v = val;
                *vel = 0.0;
            }
        }
        false
    } else {
        let sh = SpringParams {
            k: SHADOW_SPRING_K,
            d: 2.0 * SHADOW_SPRING_K.sqrt(),
            eps_v: 5e-4,
            eps_vel: 2e-3,
        };
        let params = [ROT, ROT, LIFT, LIGHT, LIGHT, sh, sh, AWAKE, INV];
        let targets = logo_targets(input, target_inv);
        let mut any = false;
        for ((pair, &target), &p) in spring_inout.chunks_exact_mut(2).zip(&targets).zip(&params) {
            if let [v, vel] = pair {
                let mut ax = SpringAxis { v: *v, vel: *vel };
                any |= ax.step(target, p, dt);
                *v = ax.v;
                *vel = ax.vel;
            }
        }
        any
    };
    *out_24 = pack_logo_24(spring_inout, input);
    moving
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snap_initializes_rest_pose_and_proximity_tilts_and_settles() {
        let mut flat = [0.0_f32; 18];
        let mut out = [0.0_f32; 24];
        let snap = [
            0.0, 0.0, 0.0, 48.0, 220.0, 0.0, 1.0, 1.0, 0.0, 16.0, 1.0, 144.0,
        ];
        assert!(!step_and_pack_logo_3d_flat(
            &mut flat,
            &snap,
            1.0 / 60.0,
            &mut out
        ));
        assert!((out[20] - 1.0).abs() < 1e-6 && (out[21] - REST_AWAKE).abs() < 1e-6);

        let hover = [
            1.0, 24.0, -12.0, 48.0, 220.0, 0.0, 0.0, 0.0, 0.0, 16.0, 1.0, 144.0,
        ];
        assert!(step_and_pack_logo_3d_flat(
            &mut flat,
            &hover,
            1.0 / 60.0,
            &mut out
        ));
        assert!(out[4] > 0.0 && out[5] > 0.0 && out[6] > 0.0);

        let mut moving = true;
        for _ in 0..240 {
            moving = step_and_pack_logo_3d_flat(&mut flat, &hover, 1.0 / 60.0, &mut out);
        }
        assert!(!moving && out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn non_finite_inputs_keep_logo_output_finite() {
        let mut flat = [0.0_f32; 18];
        let mut out = [0.0_f32; 24];
        let bad = [
            1.0,
            f32::NAN,
            f32::INFINITY,
            0.0,
            0.0,
            1.0,
            f32::NAN,
            0.0,
            0.0,
            8.0,
            1.0,
            0.0,
        ];
        let _ = step_and_pack_logo_3d_flat(&mut flat, &bad, f32::NAN, &mut out);
        assert!(out.iter().all(|v| v.is_finite()));
    }
}
