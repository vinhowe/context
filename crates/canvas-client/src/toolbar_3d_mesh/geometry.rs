//! Procedural tube/cap/sphere triangulation and 5-lobe Context logo curve asset builder.

use super::{
    ToolbarBezierChunk, ToolbarBezierSegment, ToolbarIconMeta, ToolbarIconsAsset,
    build_curve_frames, sample_stroke_curve,
};
use std::f64::consts::{PI, TAU};

pub(super) type Vec3 = [f64; 3];

const SIDES: usize = 24;
const CAP_STACKS: usize = 6;
const SPHERE_SLICES: usize = 20;
const SPHERE_STACKS: usize = 12;

pub(super) struct CurveFrame {
    pub(super) p: Vec3,
    pub(super) t: Vec3,
    pub(super) u: Vec3,
    pub(super) v: Vec3,
}

#[derive(Clone, Copy)]
pub(super) struct ChunkRef {
    pub(super) start: f32,
    pub(super) count: f32,
}

#[inline]
pub(super) fn v_dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
pub(super) fn v_norm(a: Vec3) -> Vec3 {
    let l = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    if l > 1e-8 {
        [a[0] / l, a[1] / l, a[2] / l]
    } else {
        [0.0, 0.0, 1.0]
    }
}

#[inline]
pub(super) fn v_dist(a: Vec3, b: Vec3) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "GPU vertex buffer uses f32"
)]
#[inline]
pub(super) fn to_f32(v: f64) -> f32 {
    v as f32
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "mesh index/float counts always fit u32"
)]
#[inline]
pub(super) fn to_u32(v: usize) -> u32 {
    v as u32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "small loop counts fit f64 exactly"
)]
#[inline]
pub(super) fn to_f64(v: usize) -> f64 {
    v as f64
}

pub(super) struct TubeMeshBuilder {
    pub(super) verts: Vec<f32>,
    pub(super) indices: Vec<u32>,
}

#[derive(Clone, Copy)]
struct StrokeStyle {
    r: f64,
    chunk: ChunkRef,
}

impl TubeMeshBuilder {
    pub(super) fn new() -> Self {
        Self {
            verts: Vec::with_capacity(16_384 * 12),
            indices: Vec::with_capacity(32_768),
        }
    }

    fn push_vert(&mut self, p: Vec3, n: Vec3, r: f64, chunk: ChunkRef) -> u32 {
        let idx = to_u32(self.verts.len() / 12);
        let z_here = p[2] - n[2] * r;
        let z_norm = (z_here / 4.65).clamp(-1.0, 1.0);
        self.verts.extend_from_slice(&[
            to_f32(p[0]),
            to_f32(p[1]),
            to_f32(p[2]),
            to_f32(z_norm),
            to_f32(n[0]),
            to_f32(n[1]),
            to_f32(n[2]),
            to_f32(r),
            chunk.start,
            chunk.count,
            to_f32(z_here),
            0.0,
        ]);
        idx
    }

    fn connect_rings(&mut self, r0: u32, r1: u32) {
        let sides = to_u32(SIDES);
        for j in 0..sides {
            let jn = (j + 1) % sides;
            self.indices
                .extend_from_slice(&[r0 + j, r1 + j, r0 + jn, r0 + jn, r1 + j, r1 + jn]);
        }
    }

    fn emit_sphere(&mut self, center: Vec3, r: f64, chunk: ChunkRef) {
        let base = to_u32(self.verts.len() / 12);
        for st in 0..=SPHERE_STACKS {
            let phi = (to_f64(st) / to_f64(SPHERE_STACKS)) * PI;
            let sp = phi.sin();
            let cp = phi.cos();
            for sl in 0..=SPHERE_SLICES {
                let th = (to_f64(sl) / to_f64(SPHERE_SLICES)) * TAU;
                let n = [sp * th.cos(), sp * th.sin(), cp];
                let p = [
                    center[0] + r * n[0],
                    center[1] + r * n[1],
                    center[2] + r * n[2],
                ];
                self.push_vert(p, n, r, chunk);
            }
        }
        let stride = to_u32(SPHERE_SLICES + 1);
        for st in 0..to_u32(SPHERE_STACKS) {
            for sl in 0..to_u32(SPHERE_SLICES) {
                let a = base + st * stride + sl;
                let b = a + stride;
                self.indices
                    .extend_from_slice(&[a, a + 1, b, a + 1, b + 1, b]);
            }
        }
    }

    fn emit_ring(&mut self, frame: &CurveFrame, r: f64, chunk: ChunkRef) -> u32 {
        let base = to_u32(self.verts.len() / 12);
        for j in 0..SIDES {
            let th = (to_f64(j) / to_f64(SIDES)) * TAU;
            let ct = th.cos();
            let st = th.sin();
            let n = [
                ct * frame.u[0] + st * frame.v[0],
                ct * frame.u[1] + st * frame.v[1],
                ct * frame.u[2] + st * frame.v[2],
            ];
            let p = [
                frame.p[0] + r * n[0],
                frame.p[1] + r * n[1],
                frame.p[2] + r * n[2],
            ];
            self.push_vert(p, n, r, chunk);
        }
        base
    }

    fn emit_cap(&mut self, frame: &CurveFrame, dir: Vec3, ring_base: u32, style: StrokeStyle) {
        let StrokeStyle { r, chunk } = style;
        let mut prev_ring = ring_base;
        for s in 1..CAP_STACKS {
            let phi = (to_f64(s) / to_f64(CAP_STACKS)) * (PI * 0.5);
            let cp = phi.cos();
            let sp = phi.sin();
            let cur_ring = to_u32(self.verts.len() / 12);
            for j in 0..SIDES {
                let th = (to_f64(j) / to_f64(SIDES)) * TAU;
                let ct = th.cos();
                let st = th.sin();
                let rad = [
                    ct * frame.u[0] + st * frame.v[0],
                    ct * frame.u[1] + st * frame.v[1],
                    ct * frame.u[2] + st * frame.v[2],
                ];
                let n = v_norm([
                    cp * rad[0] + sp * dir[0],
                    cp * rad[1] + sp * dir[1],
                    cp * rad[2] + sp * dir[2],
                ]);
                let p = [
                    frame.p[0] + r * n[0],
                    frame.p[1] + r * n[1],
                    frame.p[2] + r * n[2],
                ];
                self.push_vert(p, n, r, chunk);
            }
            self.connect_rings(prev_ring, cur_ring);
            prev_ring = cur_ring;
        }
        let pole_p = [
            frame.p[0] + r * dir[0],
            frame.p[1] + r * dir[1],
            frame.p[2] + r * dir[2],
        ];
        let pole = self.push_vert(pole_p, dir, r, chunk);
        let sides = to_u32(SIDES);
        for j in 0..sides {
            self.indices
                .extend_from_slice(&[prev_ring + j, pole, prev_ring + ((j + 1) % sides)]);
        }
    }

    pub(super) fn emit_stroke(&mut self, stroke: &[&ToolbarBezierSegment], chunk: ChunkRef) {
        let (Some(&first), Some(&last)) = (stroke.first(), stroke.last()) else {
            return;
        };
        let r = first.r;
        if stroke.len() == 1 && v_dist(first.a, first.c) < 0.6 {
            let center = [
                0.5 * (first.a[0] + first.c[0]),
                0.5 * (first.a[1] + first.c[1]),
                0.5 * (first.a[2] + first.c[2]),
            ];
            self.emit_sphere(center, r, chunk);
            return;
        }
        let closed = v_dist(last.c, first.a) < 0.08;
        let (pts, tans) = sample_stroke_curve(stroke, closed);
        let frames = build_curve_frames(&pts, &tans, closed);
        if frames.len() < 2 {
            return;
        }
        let ring_bases: Vec<u32> = frames.iter().map(|f| self.emit_ring(f, r, chunk)).collect();
        let seg_count = if closed {
            ring_bases.len()
        } else {
            ring_bases.len().saturating_sub(1)
        };
        for k in 0..seg_count {
            if let (Some(&a), Some(&b)) = (
                ring_bases.get(k),
                ring_bases.get((k + 1) % ring_bases.len()),
            ) {
                self.connect_rings(a, b);
            }
        }
        if !closed {
            let style = StrokeStyle { r, chunk };
            if let (Some(head_f), Some(&head_b)) = (frames.first(), ring_bases.first()) {
                let neg_t = [-head_f.t[0], -head_f.t[1], -head_f.t[2]];
                self.emit_cap(head_f, neg_t, head_b, style);
            }
            if let (Some(tail_f), Some(&tail_b)) = (frames.last(), ring_bases.last()) {
                self.emit_cap(tail_f, tail_f.t, tail_b, style);
            }
        }
    }
}

fn build_logo_chunks(
    beziers: &[ToolbarBezierSegment],
    chunk_size: usize,
) -> Vec<ToolbarBezierChunk> {
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < beziers.len() {
        let count = chunk_size.min(beziers.len() - start);
        let mut bmin = [f64::INFINITY; 3];
        let mut bmax = [f64::NEG_INFINITY; 3];
        if let Some(slice) = beziers.get(start..start + count) {
            for seg in slice {
                let pad = seg.r + 0.5;
                for pt in [seg.a, seg.b, seg.c] {
                    for axis in 0..3 {
                        if let (Some(mn), Some(mx), Some(&val)) =
                            (bmin.get_mut(axis), bmax.get_mut(axis), pt.get(axis))
                        {
                            *mn = mn.min(val - pad);
                            *mx = mx.max(val + pad);
                        }
                    }
                }
            }
        }
        chunks.push(ToolbarBezierChunk {
            bmin,
            bmax,
            start,
            count,
        });
        start += chunk_size;
    }
    chunks
}

/// Build the exact 5-lobe Context app icon 3D Bezier asset matching Context's `AppIcon` sculpture.
#[must_use]
pub fn build_context_logo_asset() -> ToolbarIconsAsset {
    const LOOPS: usize = 5;
    const SEGMENTS_PER_LOBE: usize = 12;
    const TOTAL_SEGMENTS: usize = LOOPS * SEGMENTS_PER_LOBE;
    const CHUNK_SIZE: usize = 6;
    const CENTER: f64 = 50.0;
    const ICON_SIZE: f64 = 35.75;
    const ICON_DEPTH: f64 = 0.305;
    const ICON_WIDTH: f64 = 0.86;
    const ICON_HALF_WEIGHT: f64 = 4.0;
    const ICON_SQUASH: f64 = 0.9;
    const Z_AMP: f64 = 4.65;

    let (tilt_sin, tilt_cos) = (-20.0_f64).to_radians().sin_cos();
    let fill_scale = 43.0 / (ICON_SIZE + ICON_HALF_WEIGHT);
    let tube_radius = ICON_HALF_WEIGHT * fill_scale;
    let dep = ICON_SIZE * ICON_DEPTH;
    let ring_r = ICON_SIZE - dep;

    let mut ctrl = Vec::with_capacity(TOTAL_SEGMENTS);
    for i in 0..TOTAL_SEGMENTS {
        let t = (to_f64(i) / to_f64(TOTAL_SEGMENTS)) * TAU;
        let th = t - PI * 0.5;
        let phi = to_f64(LOOPS) * t;
        let (su, cu) = th.sin_cos();
        let a = phi.cos() * dep;
        let b = phi.sin() * dep * ICON_WIDTH;
        let sq_eff = 1.0 + (ICON_SQUASH - 1.0) * 0.5 * (1.0 + phi.cos());
        let sx = ring_r * cu + a * cu - b * su;
        let sy = (ring_r * su + a * su + b * cu) * sq_eff;
        ctrl.push([
            CENTER + (sx * tilt_cos - sy * tilt_sin) * fill_scale,
            CENTER + (sx * tilt_sin + sy * tilt_cos) * fill_scale,
            Z_AMP * phi.sin(),
        ]);
    }

    let mid = |p: Vec3, q: Vec3| {
        [
            0.5 * (p[0] + q[0]),
            0.5 * (p[1] + q[1]),
            0.5 * (p[2] + q[2]),
        ]
    };
    let mut beziers = Vec::with_capacity(TOTAL_SEGMENTS);
    for i in 0..TOTAL_SEGMENTS {
        if let (Some(&prev), Some(&curr), Some(&next)) = (
            ctrl.get((i + TOTAL_SEGMENTS - 1) % TOTAL_SEGMENTS),
            ctrl.get(i),
            ctrl.get((i + 1) % TOTAL_SEGMENTS),
        ) {
            beziers.push(ToolbarBezierSegment {
                a: mid(prev, curr),
                b: curr,
                c: mid(curr, next),
                r: tube_radius,
            });
        }
    }

    let chunks = build_logo_chunks(&beziers, CHUNK_SIZE);
    ToolbarIconsAsset {
        icons: vec![ToolbarIconMeta {
            id: "context-logo".to_owned(),
            name: "Context".to_owned(),
            shortcut: String::new(),
            bez_start: 0,
            bez_count: beziers.len(),
            chunk_start: 0,
            chunk_count: chunks.len(),
            r_est: tube_radius,
        }],
        chunks,
        beziers,
    }
}
