//! Canonical 3D toolbar & Context logo procedural tube-mesh builder and GPU bake packer.
//!
//! Shared by both `canvas-wasm` (WebGPU) and `canvas-ffi` (iPad Metal) via a 4-byte-aligned
//! little-endian binary pack so neither shell duplicates curve tessellation, parallel-transport
//! framing, tube/cap/sphere triangulation, bake buffer packing, or the 5-lobe Context logo curve.

mod geometry;

pub use geometry::build_context_logo_asset;
use geometry::{
    ChunkRef, CurveFrame, TubeMeshBuilder, Vec3, to_f32, to_f64, to_u32, v_dist, v_dot, v_norm,
};
use serde::{Deserialize, Serialize};

/// Little-endian magic header (`"TMP1"`) for packed 3D toolbar mesh + bake buffers.
pub const TOOLBAR_MESH_PACK_MAGIC: u32 = 0x544D_5031;

const SHADOW_ATLAS_GRID: usize = 4;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ToolbarBezierSegment {
    #[serde(rename = "A")]
    pub a: Vec3,
    #[serde(rename = "B")]
    pub b: Vec3,
    #[serde(rename = "C")]
    pub c: Vec3,
    pub r: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ToolbarBezierChunk {
    pub bmin: Vec3,
    pub bmax: Vec3,
    pub start: usize,
    pub count: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolbarIconMeta {
    pub id: String,
    pub name: String,
    pub shortcut: String,
    pub bez_start: usize,
    pub bez_count: usize,
    pub chunk_start: usize,
    pub chunk_count: usize,
    pub r_est: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ToolbarIconsAsset {
    pub icons: Vec<ToolbarIconMeta>,
    pub chunks: Vec<ToolbarBezierChunk>,
    pub beziers: Vec<ToolbarBezierSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconMeshRange {
    pub id: String,
    pub index_start: u32,
    pub index_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeshPackMeta {
    icons: Vec<ToolbarIconMeta>,
    ranges: Vec<IconMeshRange>,
}

#[inline]
fn v_cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn project_ortho(prev_u: Vec3, tangent: Vec3) -> Vec3 {
    let d = v_dot(prev_u, tangent);
    v_norm([
        prev_u[0] - tangent[0] * d,
        prev_u[1] - tangent[1] * d,
        prev_u[2] - tangent[2] * d,
    ])
}

fn partition_strokes(bezs: &[ToolbarBezierSegment]) -> Vec<Vec<&ToolbarBezierSegment>> {
    let mut strokes: Vec<Vec<&ToolbarBezierSegment>> = Vec::new();
    let mut cur: Vec<&ToolbarBezierSegment> = Vec::new();
    for bz in bezs {
        if let Some(prev) = cur.last()
            && (v_dist(prev.c, bz.a) > 0.08 || (prev.r - bz.r).abs() > 0.08)
        {
            strokes.push(std::mem::take(&mut cur));
        }
        cur.push(bz);
    }
    if !cur.is_empty() {
        strokes.push(cur);
    }
    strokes
}

fn sample_stroke_curve(stroke: &[&ToolbarBezierSegment], closed: bool) -> (Vec<Vec3>, Vec<Vec3>) {
    let mut pts = Vec::new();
    let mut tans = Vec::new();
    let last_bi = stroke.len().saturating_sub(1);
    for (bi, seg) in stroke.iter().enumerate() {
        let approx_len = v_dist(seg.a, seg.b) + v_dist(seg.b, seg.c);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "clamped positive segment step count"
        )]
        let steps = ((approx_len / 1.5).ceil().clamp(3.0, 128.0)) as usize;
        let end_s = if !closed && bi == last_bi {
            steps
        } else {
            steps.saturating_sub(1)
        };
        let inv_steps = 1.0 / to_f64(steps);
        for s in 0..=end_s {
            let t = to_f64(s) * inv_steps;
            let omt = 1.0 - t;
            pts.push([
                omt * omt * seg.a[0] + 2.0 * omt * t * seg.b[0] + t * t * seg.c[0],
                omt * omt * seg.a[1] + 2.0 * omt * t * seg.b[1] + t * t * seg.c[1],
                omt * omt * seg.a[2] + 2.0 * omt * t * seg.b[2] + t * t * seg.c[2],
            ]);
            tans.push(v_norm([
                2.0 * omt * (seg.b[0] - seg.a[0]) + 2.0 * t * (seg.c[0] - seg.b[0]),
                2.0 * omt * (seg.b[1] - seg.a[1]) + 2.0 * t * (seg.c[1] - seg.b[1]),
                2.0 * omt * (seg.b[2] - seg.a[2]) + 2.0 * t * (seg.c[2] - seg.b[2]),
            ]));
        }
    }
    (pts, tans)
}

fn close_frame_twist(us: &mut [Vec3], vs: &mut [Vec3], u_wrap: Vec3) {
    let (Some(&u0), Some(&v0)) = (us.first(), vs.first()) else {
        return;
    };
    let d_theta = v_dot(u_wrap, v0).atan2(v_dot(u_wrap, u0));
    let count = us.len();
    if count <= 1 {
        return;
    }
    let inv_count = 1.0 / to_f64(count);
    for (k, (uk, vk)) in us.iter_mut().zip(vs.iter_mut()).enumerate().skip(1) {
        let ang = -d_theta * (to_f64(k) * inv_count);
        let ca = ang.cos();
        let sa = ang.sin();
        let old_u = *uk;
        let old_v = *vk;
        *uk = [
            old_u[0] * ca + old_v[0] * sa,
            old_u[1] * ca + old_v[1] * sa,
            old_u[2] * ca + old_v[2] * sa,
        ];
        *vk = [
            old_v[0] * ca - old_u[0] * sa,
            old_v[1] * ca - old_u[1] * sa,
            old_v[2] * ca - old_u[2] * sa,
        ];
    }
}

fn build_curve_frames(pts: &[Vec3], tans: &[Vec3], closed: bool) -> Vec<CurveFrame> {
    let Some(&t0) = tans.first() else {
        return Vec::new();
    };
    let ref_v = if t0[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let u0 = v_norm(v_cross(t0, ref_v));
    let v0 = v_cross(t0, u0);
    let mut us = Vec::with_capacity(tans.len());
    let mut vs = Vec::with_capacity(tans.len());
    us.push(u0);
    vs.push(v0);

    let mut prev_u = u0;
    for &tk in tans.iter().skip(1) {
        let uk = project_ortho(prev_u, tk);
        us.push(uk);
        vs.push(v_cross(tk, uk));
        prev_u = uk;
    }
    if closed {
        close_frame_twist(&mut us, &mut vs, project_ortho(prev_u, t0));
    }

    pts.iter()
        .zip(tans.iter())
        .zip(us.into_iter().zip(vs))
        .map(|((&p, &t), (u, v))| CurveFrame { p, t, u, v })
        .collect()
}

fn pack_bake_buffers(asset: &ToolbarIconsAsset) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let mut bez_f32 = Vec::with_capacity(asset.beziers.len() * 12);
    for bz in &asset.beziers {
        let bx = bz.a[0] - 2.0 * bz.b[0] + bz.c[0];
        let by = bz.a[1] - 2.0 * bz.b[1] + bz.c[1];
        let bz_ = bz.a[2] - 2.0 * bz.b[2] + bz.c[2];
        let bb = bx * bx + by * by + bz_ * bz_;
        bez_f32.extend_from_slice(&[
            to_f32(bz.a[0]),
            to_f32(bz.a[1]),
            to_f32(bz.a[2]),
            to_f32(bz.r),
            to_f32(bz.b[0] - bz.a[0]),
            to_f32(bz.b[1] - bz.a[1]),
            to_f32(bz.b[2] - bz.a[2]),
            to_f32(bb),
        ]);
        if bb >= 1e-4 {
            bez_f32.extend_from_slice(&[to_f32(bx), to_f32(by), to_f32(bz_), to_f32(1.0 / bb)]);
        } else {
            let chord_x = bz.c[0] - bz.a[0];
            let chord_y = bz.c[1] - bz.a[1];
            let chord_z = bz.c[2] - bz.a[2];
            let chord_sq = chord_x * chord_x + chord_y * chord_y + chord_z * chord_z;
            let inv = if chord_sq > 1e-10 {
                1.0 / chord_sq
            } else {
                0.0
            };
            bez_f32.extend_from_slice(&[
                to_f32(chord_x),
                to_f32(chord_y),
                to_f32(chord_z),
                to_f32(inv),
            ]);
        }
    }

    let mut ch_f32 = Vec::with_capacity(asset.chunks.len() * 8);
    for ch in &asset.chunks {
        ch_f32.extend_from_slice(&[
            to_f32(ch.bmin[0]),
            to_f32(ch.bmin[1]),
            to_f32(ch.bmin[2]),
            to_f32(to_f64(ch.start)),
            to_f32(ch.bmax[0]),
            to_f32(ch.bmax[1]),
            to_f32(ch.bmax[2]),
            to_f32(to_f64(ch.count)),
        ]);
    }

    let mut tile_f32 = Vec::with_capacity(asset.icons.len() * 8);
    let inv_grid = 1.0_f32 / to_f32(to_f64(SHADOW_ATLAS_GRID));
    for (i, ic) in asset.icons.iter().enumerate() {
        tile_f32.extend_from_slice(&[
            to_f32(to_f64(i % SHADOW_ATLAS_GRID)) * inv_grid,
            to_f32(to_f64(i / SHADOW_ATLAS_GRID)) * inv_grid,
            inv_grid,
            inv_grid,
            to_f32(to_f64(ic.chunk_start)),
            to_f32(to_f64(ic.chunk_count)),
            to_f32(ic.r_est),
            0.0,
        ]);
    }

    (bez_f32, ch_f32, tile_f32)
}

fn serialize_mesh_pack(asset: &ToolbarIconsAsset) -> Vec<u8> {
    let mut builder = TubeMeshBuilder::new();
    let mut ranges = Vec::with_capacity(asset.icons.len());
    for ic in &asset.icons {
        let idx_start = to_u32(builder.indices.len());
        let chunk = ChunkRef {
            start: to_f32(to_f64(ic.chunk_start)),
            count: to_f32(to_f64(ic.chunk_count)),
        };
        let end = ic
            .bez_start
            .saturating_add(ic.bez_count)
            .min(asset.beziers.len());
        if let Some(slice) = asset.beziers.get(ic.bez_start..end) {
            for stroke in partition_strokes(slice) {
                builder.emit_stroke(&stroke, chunk);
            }
        }
        ranges.push(IconMeshRange {
            id: ic.id.clone(),
            index_start: idx_start,
            index_count: to_u32(builder.indices.len()).saturating_sub(idx_start),
        });
    }

    let (bez_f32, ch_f32, tile_f32) = pack_bake_buffers(asset);
    let meta = MeshPackMeta {
        icons: asset.icons.clone(),
        ranges,
    };
    let meta_bytes = serde_json::to_vec(&meta).unwrap_or_default();

    let header = [
        TOOLBAR_MESH_PACK_MAGIC,
        to_u32(builder.verts.len()),
        to_u32(builder.indices.len()),
        to_u32(bez_f32.len()),
        to_u32(ch_f32.len()),
        to_u32(tile_f32.len()),
        to_u32(meta_bytes.len()),
        0_u32,
    ];
    let total_bytes = header.len() * 4
        + builder.verts.len() * 4
        + builder.indices.len() * 4
        + bez_f32.len() * 4
        + ch_f32.len() * 4
        + tile_f32.len() * 4
        + meta_bytes.len();
    let mut out = Vec::with_capacity(total_bytes);
    for w in header {
        out.extend_from_slice(&w.to_le_bytes());
    }
    for v in &builder.verts {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for idx in &builder.indices {
        out.extend_from_slice(&idx.to_le_bytes());
    }
    for v in &bez_f32 {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for v in &ch_f32 {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for v in &tile_f32 {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.extend_from_slice(&meta_bytes);
    out
}

/// Build the packed binary 3D mesh + bake buffers from a `toolbar-icons-bezier.json` asset string.
/// Returns an empty vector on malformed JSON or empty icon tables.
#[must_use]
pub fn build_toolbar_mesh_pack(asset_json: &str) -> Vec<u8> {
    let Ok(asset) = serde_json::from_str::<ToolbarIconsAsset>(asset_json) else {
        return Vec::new();
    };
    if asset.icons.is_empty() {
        return Vec::new();
    }
    serialize_mesh_pack(&asset)
}

/// Build the packed binary 3D mesh + bake buffers for the 5-lobe Context app icon sculpture.
#[must_use]
pub fn build_context_logo_mesh_pack() -> Vec<u8> {
    serialize_mesh_pack(&build_context_logo_asset())
}
