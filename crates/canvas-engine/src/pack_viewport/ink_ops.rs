//! Ink, wet-stroke, remote-draft, and connector route GPU packing helpers.

use super::{FrameBuffers, PackEnv};
use crate::connector::{
    ConnectorRoute, connector_cap_segments, route_endpoints_in_scene, trim_route_for_caps,
};
use crate::ephemeral::ResolvedDraft;
use crate::frame::{
    DIMMED_ERASE_OPACITY, INK_FLOATS_PER_SEGMENT, emit_capsule, pack_anchor_bounds, push_ink_op,
    push_rect_op,
};
use crate::ink::{InkLodTier, InkSlice, pack_ink_segments};
use crate::scene::EffectiveScene;
use crate::state::{CreatingConnectorState, WetInkStroke};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{ConnectorCap, DraftRectKind, InkStroke, Node};
use canvas_sync::TextCrdt;

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::too_many_arguments,
    reason = "ephemeral ink packing into f32 GPU buffers"
)]
pub(crate) fn pack_ephemeral_stroke(
    stroke: &InkStroke,
    revealed_f: f64,
    camera: Camera,
    viewport: Vec2,
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    if stroke.points.is_empty() {
        return;
    }
    let full = (revealed_f.floor() as usize).clamp(1, stroke.points.len());
    let frac = (revealed_f - full as f64).clamp(0.0, 1.0) as f32;
    let mut pts = core::mem::take(&mut bufs.remote_ink_scratch);
    pts.clear();
    let slice = if let (Some(prefix), Some(next)) =
        (stroke.points.get(..full), stroke.points.get(full))
        && frac > 1e-4
    {
        let prev_p = prefix.last().map_or(next.pressure, |p| p.pressure);
        pts.extend_from_slice(prefix);
        pts.push(canvas_schema::InkPointDelta {
            dx: next.dx * frac,
            dy: next.dy * frac,
            pressure: prev_p + (next.pressure - prev_p) * frac,
            ..*next
        });
        pts.as_slice()
    } else {
        stroke.points.get(..full).unwrap_or(&[])
    };
    pack_wet_slice(
        stroke.origin,
        stroke.color,
        stroke.base_width,
        slice,
        (camera, viewport),
        bufs,
        isolated_passes,
    );
    pts.clear();
    bufs.remote_ink_scratch = pts;
}

pub(crate) fn pack_wet_local(
    wet: &WetInkStroke,
    pack_camera: Camera,
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = bufs.ink_cache.resolve_color(wet.color);
    let opacity = color.a;
    if opacity < 0.999 {
        color.a = 1.0;
    }
    let world_bounds =
        bufs.wet_ink_cache
            .pack_incremental(wet, color, pack_camera, &mut bufs.ink_floats);
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let pad_world = f64::from(wet.base_width) + 6.0 / Camera::clamped_zoom(pack_camera.zoom);
    let bounds = pack_anchor_bounds(world_bounds, pack_camera, pad_world);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

#[expect(clippy::too_many_arguments, reason = "wet ink GPU packing helper")]
pub(crate) fn pack_wet_slice(
    origin: Vec2,
    oklch: Oklch,
    base_width: f32,
    points: &[canvas_schema::InkPointDelta],
    view: (Camera, Vec2),
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    let (camera, _viewport) = view;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = bufs.ink_cache.resolve_color(oklch);
    let opacity = color.a;
    if opacity < 0.999 {
        color.a = 1.0;
    }
    pack_ink_segments(
        InkSlice {
            origin,
            color,
            base_width,
            points,
            transform: None,
        },
        camera,
        &mut bufs.ink_floats,
    );
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let world_bounds = wet_slice_world_bounds(origin, points, base_width);
    let pad_world = f64::from(base_width) + 6.0 / Camera::clamped_zoom(camera.zoom);
    let bounds = pack_anchor_bounds(world_bounds, camera, pad_world);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

fn wet_slice_world_bounds(
    origin: Vec2,
    points: &[canvas_schema::InkPointDelta],
    base_width: f32,
) -> Rect {
    let mut cur = origin;
    let mut min_x = origin.x;
    let mut min_y = origin.y;
    let mut max_x = origin.x;
    let mut max_y = origin.y;
    for pt in points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        min_x = min_x.min(cur.x);
        min_y = min_y.min(cur.y);
        max_x = max_x.max(cur.x);
        max_y = max_y.max(cur.y);
    }
    let pad = f64::from(base_width.max(1.0));
    Rect::new(
        min_x - pad,
        min_y - pad,
        (max_x - min_x + pad * 2.0).max(0.0),
        (max_y - min_y + pad * 2.0).max(0.0),
    )
}

pub(crate) fn pack_remote_draft<T: TextCrdt>(
    peer_hue: f32,
    draft: &ResolvedDraft<'_>,
    env: &PackEnv<'_, T>,
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    match draft {
        ResolvedDraft::WetInk { stroke, revealed } => {
            pack_ephemeral_stroke(
                stroke,
                *revealed,
                env.camera,
                env.viewport,
                bufs,
                isolated_passes,
            );
        }
        ResolvedDraft::RectPreview { bounds, rect_kind } => {
            if bounds.width < 1.0 && bounds.height < 1.0 {
                return;
            }
            let radius = match rect_kind {
                DraftRectKind::Section => 14.0,
                DraftRectKind::Card => 12.0,
                DraftRectKind::Text => 6.0,
            };
            let fill = Oklch::new(0.62, 0.16, peer_hue, 0.14);
            push_rect_op(
                &mut bufs.draw_ops,
                &mut bufs.rect_floats,
                *bounds,
                0.0,
                fill,
                radius,
                1.5,
                env.camera,
            );
        }
        ResolvedDraft::ConnectorPreview { start, end } => {
            let route = route_endpoints_in_scene(
                env.scene,
                env.text,
                (start, end),
                (Vec2::ZERO, Vec2::ZERO),
            );
            let preview_color = Oklch::new(0.62, 0.18, peer_hue, 0.8);
            pack_connector_route(
                &route,
                (preview_color, 2.5, ConnectorCap::None, ConnectorCap::Arrow),
                (env.camera, env.viewport),
                bufs,
                isolated_passes,
            );
        }
    }
}

pub(crate) fn pack_creating_connector<T: TextCrdt>(
    cc: &CreatingConnectorState,
    env: &PackEnv<'_, T>,
    color: Oklch,
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    let free = canvas_schema::ConnectorEndpoint::Free {
        pos: cc.current_world,
    };
    let end_ep = cc.hover_target.as_ref().map_or(&free, |(ep, _)| ep);
    let fb = (cc.current_world, cc.current_world);
    let route = route_endpoints_in_scene(env.scene, env.text, (&cc.start, end_ep), fb);
    let preview_color = Oklch::new(color.l, color.c, color.h, 0.85);
    pack_connector_route(
        &route,
        (preview_color, 2.5, ConnectorCap::None, ConnectorCap::Arrow),
        (env.camera, env.viewport),
        bufs,
        isolated_passes,
    );
}

pub(crate) fn pack_connector_route(
    route: &ConnectorRoute,
    style: (Oklch, f32, ConnectorCap, ConnectorCap),
    view: (Camera, Vec2),
    bufs: &mut FrameBuffers,
    isolated_passes: &mut usize,
) {
    let (camera, _viewport) = view;
    let (oklch, width, start_cap, end_cap) = style;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = bufs.ink_cache.resolve_color(oklch);
    let opacity = color.a;
    if opacity < 0.999 {
        color.a = 1.0;
    }
    let radius = (width * 0.5).max(0.75);
    let has_caps = start_cap != ConnectorCap::None || end_cap != ConnectorCap::None;
    let trimmed;
    let shaft: &[Vec2] = if has_caps {
        trimmed = trim_route_for_caps(route, start_cap, end_cap, width);
        &trimmed
    } else {
        &route.points
    };
    for win in shaft.windows(2) {
        if let [a, b] = *win {
            emit_capsule((a, b), color, radius, camera, &mut bufs.ink_floats);
        }
    }
    if has_caps {
        for seg in connector_cap_segments(route, start_cap, end_cap, width) {
            emit_capsule(seg, color, radius, camera, &mut bufs.ink_floats);
        }
    }
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let world_bounds = crate::connector::polyline_bounds(&route.points, f64::from(width) * 3.0);
    let pad_world = f64::from(width) + 8.0 / Camera::clamped_zoom(camera.zoom);
    let bounds = pack_anchor_bounds(world_bounds, camera, pad_world);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

/// Fast path for a warm cached static ink stroke (`BTreeMap`-free, single `memcpy` on anchor match).
pub(crate) fn pack_cached_ink_rank(
    rank: u32,
    world_bounds: Rect,
    camera: Camera,
    bufs: (&mut FrameBuffers, &mut usize),
) {
    let (bufs, isolated_passes) = bufs;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let lod = InkLodTier::from_zoom(camera.zoom);
    let Some((opacity, base_width)) =
        bufs.ink_cache
            .emit_cached_hit(rank, lod, camera, &mut bufs.ink_floats)
    else {
        return;
    };
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let pad_world = f64::from(base_width) + 6.0 / Camera::clamped_zoom(camera.zoom);
    let bounds = pack_anchor_bounds(world_bounds, camera, pad_world);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

pub(crate) fn pack_ink_node(
    item: (&Node, Option<u32>, &InkStroke),
    scene: &EffectiveScene<'_>,
    view: (Camera, Vec2),
    bufs: (&mut FrameBuffers, &mut usize),
) {
    let (node, rank, stroke) = item;
    let (camera, _viewport) = view;
    let (bufs, isolated_passes) = bufs;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let is_dimmed = scene.is_dimmed(&node.id);
    let live_transform = scene.ink_transform(&node.id);
    let opacity = if live_transform.is_none()
        && let Some(r) = rank
    {
        let lod = InkLodTier::from_zoom(camera.zoom);
        bufs.ink_cache
            .populate_and_emit(r, stroke, (lod, camera, is_dimmed), &mut bufs.ink_floats)
    } else {
        let mut color = bufs.ink_cache.resolve_color(stroke.color);
        let eff_opacity = if is_dimmed {
            color.a * DIMMED_ERASE_OPACITY
        } else {
            color.a
        };
        if eff_opacity < 0.999 {
            color.a = 1.0;
        }
        pack_ink_segments(
            InkSlice {
                origin: stroke.origin,
                color,
                base_width: stroke.base_width,
                points: &stroke.points,
                transform: live_transform,
            },
            camera,
            &mut bufs.ink_floats,
        );
        eff_opacity
    };
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let pad_world = f64::from(stroke.base_width) + 6.0 / Camera::clamped_zoom(camera.zoom);
    let bounds = pack_anchor_bounds(scene.node_bounds_raw(node), camera, pad_world);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}
