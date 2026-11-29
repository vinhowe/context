use crate::connector::{
    ConnectorRoute, ResolvedEndpoint, connector_cap_segments, resolve_endpoint_in_scene,
    route_between, route_connector_in_scene,
};
use crate::ephemeral::ResolvedDraft;
use crate::ink::{InkSlice, pack_ink_segments};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::state::{CreatingConnectorState, ToolState};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, ConnectorCap, DraftRectKind, InkStroke, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};

/// Stride in `f32` elements for each 48-byte aligned GPU rect instance (`3 x vec4<f32>`).
pub const RECT_FLOATS_PER_INSTANCE: usize = 12;
/// Stride in `f32` elements for each 48-byte aligned GPU ink capsule instance (`3 x vec4<f32>`).
pub const INK_FLOATS_PER_SEGMENT: usize = 12;
/// Stride in `f32` elements for each unified z-ordered GPU draw command:
/// `[kind, start, count, opacity, min_x, min_y, max_x, max_y]`.
pub const DRAW_OP_FLOATS: usize = 8;

/// `draw_ops[i * 8]` tag for rounded-rect instances in `rect_floats[start..start+count]`.
pub const DRAW_OP_RECT: f32 = 0.0;
/// `draw_ops[i * 8]` tag for SDF ink/connector capsules in `ink_floats[start..start+count]`.
pub const DRAW_OP_INK: f32 = 1.0;
/// `draw_ops[i * 8]` tag reserved for Slice 5 Track A (Slug GPU vector curve glyphs).
pub const DRAW_OP_GLYPH: f32 = 2.0;
/// `draw_ops[i * 8]` tag reserved for Slice 5 Track B (textured image/PDF/snapshot quads).
pub const DRAW_OP_IMAGE: f32 = 3.0;

const DIMMED_ERASE_OPACITY: f32 = 0.24;
const MAX_ISOLATED_PASSES: usize = 8;

/// Borrowed view over pre-allocated, aligned GPU instance & unified z-ordered draw-op buffers.
#[derive(Debug)]
pub struct GpuFrame<'a> {
    pub zoom: f32,
    pub rect_floats: &'a [f32],
    pub ink_floats: &'a [f32],
    pub draw_ops: &'a [f32],
}

impl GpuFrame<'_> {
    #[must_use]
    pub fn rect_count(&self) -> usize {
        self.rect_floats.len() / RECT_FLOATS_PER_INSTANCE
    }

    #[must_use]
    pub fn ink_segment_count(&self) -> usize {
        self.ink_floats.len() / INK_FLOATS_PER_SEGMENT
    }

    #[must_use]
    pub fn draw_op_count(&self) -> usize {
        self.draw_ops.len() / DRAW_OP_FLOATS
    }
}

/// Reusable hot-path frame scratch buffers (zero `unsafe`, minimal per-frame allocations).
#[derive(Debug, Default)]
pub struct FrameScratch {
    rect_floats: Vec<f32>,
    ink_floats: Vec<f32>,
    draw_ops: Vec<f32>,
    remote_ink_scratch: Vec<canvas_schema::InkPointDelta>,
}

#[derive(Debug, Clone, Copy)]
struct ScreenRect {
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
}

impl ScreenRect {
    fn intersects(self, other: Self) -> bool {
        self.min_x <= other.max_x
            && self.max_x >= other.min_x
            && self.min_y <= other.max_y
            && self.max_y >= other.min_y
    }
}

#[derive(Debug)]
struct PackCtx<'a, T: TextCrdt> {
    scene: EffectiveScene<'a>,
    text: &'a T,
    camera: Camera,
    viewport: Vec2,
    is_dark: bool,
    editing_id: Option<&'a NodeId>,
}

/// Borrowed scene inputs for one zero-allocation GPU frame pack.
#[derive(Debug)]
pub struct FrameInput<'a, T: TextCrdt> {
    pub doc: &'a BoardDoc,
    pub text: &'a T,
    pub tool: &'a ToolState,
    pub peers: &'a PeerTracker,
    pub camera: Camera,
    pub viewport: Vec2,
    pub active_color: Oklch,
    pub is_dark: bool,
}

impl FrameScratch {
    #[allow(clippy::cast_possible_truncation)]
    pub fn build<T: TextCrdt>(&mut self, input: &FrameInput<'_, T>) -> GpuFrame<'_> {
        let FrameInput {
            doc,
            text,
            tool,
            peers,
            camera,
            viewport,
            active_color,
            is_dark,
        } = *input;
        self.rect_floats.clear();
        self.ink_floats.clear();
        self.draw_ops.clear();

        let zoom = Camera::clamped_zoom(camera.zoom);
        let view_world = Rect::new(
            camera.origin.x,
            camera.origin.y,
            (viewport.x / zoom).max(0.0),
            (viewport.y / zoom).max(0.0),
        );
        let editing_id = match tool {
            ToolState::EditingText { node_id, .. } => Some(node_id),
            _ => None,
        };
        let ctx = PackCtx {
            scene: EffectiveScene::live(doc, tool, peers),
            text,
            camera,
            viewport,
            is_dark,
            editing_id,
        };

        let mut visible: Vec<&Node> = doc
            .nodes
            .values()
            .filter(|n| {
                ctx.scene
                    .node_visible_bounds(text, n)
                    .intersects(view_world)
            })
            .collect();
        visible.sort_by(|a, b| {
            let a_sec = usize::from(!matches!(a.kind, NodeKind::Section { .. }));
            let b_sec = usize::from(!matches!(b.kind, NodeKind::Section { .. }));
            a_sec
                .cmp(&b_sec)
                .then_with(|| a.z_order.cmp(&b.z_order))
                .then_with(|| a.id.0.cmp(&b.id.0))
        });

        let mut isolated_passes: usize = 0;
        for node in visible {
            self.pack_node(node, &ctx, &mut isolated_passes);
        }

        for (peer_hue, draft) in peers.remote_drafts() {
            self.pack_remote_draft(peer_hue, &draft, &ctx, &mut isolated_passes);
        }

        if let ToolState::DrawingInk(wet) = tool {
            self.pack_wet_slice(
                wet.origin,
                wet.color,
                wet.base_width,
                &wet.points,
                camera,
                viewport,
                &mut isolated_passes,
            );
        }

        if let ToolState::CreatingConnector(cc) = tool {
            self.pack_creating_connector(cc, &ctx, active_color, &mut isolated_passes);
        }

        GpuFrame {
            zoom: zoom as f32,
            rect_floats: &self.rect_floats,
            ink_floats: &self.ink_floats,
            draw_ops: &self.draw_ops,
        }
    }

    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        clippy::too_many_arguments
    )]
    fn pack_ephemeral_stroke(
        &mut self,
        stroke: &InkStroke,
        revealed_f: f64,
        camera: Camera,
        viewport: Vec2,
        isolated_passes: &mut usize,
    ) {
        if stroke.points.is_empty() {
            return;
        }
        let full = (revealed_f.floor() as usize).clamp(1, stroke.points.len());
        let frac = (revealed_f - full as f64).clamp(0.0, 1.0) as f32;
        if let (Some(prefix), Some(next)) = (stroke.points.get(..full), stroke.points.get(full))
            && frac > 1e-4
        {
            let prev_pressure = prefix.last().map_or(next.pressure, |p| p.pressure);
            self.remote_ink_scratch.clear();
            self.remote_ink_scratch.extend_from_slice(prefix);
            self.remote_ink_scratch.push(canvas_schema::InkPointDelta {
                dx: next.dx * frac,
                dy: next.dy * frac,
                dt_ms: next.dt_ms,
                pressure: prev_pressure + (next.pressure - prev_pressure) * frac,
                tilt_x: next.tilt_x,
                tilt_y: next.tilt_y,
            });
            let mut pts = core::mem::take(&mut self.remote_ink_scratch);
            self.pack_wet_slice(
                stroke.origin,
                stroke.color,
                stroke.base_width,
                &pts,
                camera,
                viewport,
                isolated_passes,
            );
            pts.clear();
            self.remote_ink_scratch = pts;
        } else if let Some(prefix) = stroke.points.get(..full) {
            self.pack_wet_slice(
                stroke.origin,
                stroke.color,
                stroke.base_width,
                prefix,
                camera,
                viewport,
                isolated_passes,
            );
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::too_many_arguments)]
    fn pack_wet_slice(
        &mut self,
        origin: Vec2,
        oklch: Oklch,
        base_width: f32,
        points: &[canvas_schema::InkPointDelta],
        camera: Camera,
        viewport: Vec2,
        isolated_passes: &mut usize,
    ) {
        let start_seg = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let mut color = oklch.to_linear_srgb();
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
            &mut self.ink_floats,
        );
        let seg_count = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = ScreenRect {
            min_x: 0.0,
            min_y: 0.0,
            max_x: viewport.x as f32,
            max_y: viewport.y as f32,
        };
        push_ink_op(
            &mut self.draw_ops,
            (start_seg, seg_count),
            opacity,
            bounds,
            isolated_passes,
        );
    }

    fn pack_remote_draft<T: TextCrdt>(
        &mut self,
        peer_hue: f32,
        draft: &ResolvedDraft<'_>,
        ctx: &PackCtx<'_, T>,
        isolated_passes: &mut usize,
    ) {
        match draft {
            ResolvedDraft::WetInk { stroke, revealed } => {
                self.pack_ephemeral_stroke(
                    stroke,
                    *revealed,
                    ctx.camera,
                    ctx.viewport,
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
                    &mut self.draw_ops,
                    &mut self.rect_floats,
                    *bounds,
                    0.0,
                    fill,
                    radius,
                    1.5,
                    ctx.camera,
                );
            }
            ResolvedDraft::ConnectorPreview { start, end } => {
                let r_start = resolve_endpoint_in_scene(&ctx.scene, ctx.text, start, Vec2::ZERO);
                let r_end = resolve_endpoint_in_scene(&ctx.scene, ctx.text, end, r_start.pos);
                let route = route_between(r_start, r_end);
                let preview_color = Oklch::new(0.62, 0.18, peer_hue, 0.8);
                self.pack_connector_route(
                    &route,
                    (preview_color, 2.5, ConnectorCap::None, ConnectorCap::Arrow),
                    ctx,
                    isolated_passes,
                );
            }
        }
    }

    fn pack_creating_connector<T: TextCrdt>(
        &mut self,
        cc: &CreatingConnectorState,
        ctx: &PackCtx<'_, T>,
        color: Oklch,
        isolated_passes: &mut usize,
    ) {
        let r_start = resolve_endpoint_in_scene(&ctx.scene, ctx.text, &cc.start, cc.current_world);
        let r_end = match &cc.hover_target {
            Some((ep, _)) => resolve_endpoint_in_scene(&ctx.scene, ctx.text, ep, cc.current_world),
            None => ResolvedEndpoint {
                pos: cc.current_world,
                normal: None,
                target_rect: None,
            },
        };
        let route = route_between(r_start, r_end);
        let preview_color = Oklch::new(color.l, color.c, color.h, 0.85);
        self.pack_connector_route(
            &route,
            (preview_color, 2.5, ConnectorCap::None, ConnectorCap::Arrow),
            ctx,
            isolated_passes,
        );
    }

    fn pack_connector_route<T: TextCrdt>(
        &mut self,
        route: &ConnectorRoute,
        style: (Oklch, f32, ConnectorCap, ConnectorCap),
        ctx: &PackCtx<'_, T>,
        isolated_passes: &mut usize,
    ) {
        let (oklch, width, start_cap, end_cap) = style;
        let start_seg = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let mut color = oklch.to_linear_srgb();
        let opacity = color.a;
        if opacity < 0.999 {
            color.a = 1.0;
        }
        let radius = (width * 0.5).max(0.75);
        for win in route.points.windows(2) {
            if let [a, b] = *win {
                emit_capsule((a, b), color, radius, ctx.camera, &mut self.ink_floats);
            }
        }
        for seg in connector_cap_segments(route, start_cap, end_cap, width) {
            emit_capsule(seg, color, radius, ctx.camera, &mut self.ink_floats);
        }
        let seg_count = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let world_bounds = crate::connector::polyline_bounds(&route.points, f64::from(width) * 3.0);
        let pad = f64::from(width) * Camera::clamped_zoom(ctx.camera.zoom) + 8.0;
        let bounds = project_screen_bounds(world_bounds, ctx.camera, ctx.viewport, pad);
        push_ink_op(
            &mut self.draw_ops,
            (start_seg, seg_count),
            opacity,
            bounds,
            isolated_passes,
        );
    }

    fn pack_ink_node<T: TextCrdt>(
        &mut self,
        node: &Node,
        stroke: &InkStroke,
        ctx: &PackCtx<'_, T>,
        isolated_passes: &mut usize,
    ) {
        let start_seg = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let mut color = stroke.color.to_linear_srgb();
        let is_dimmed = ctx.scene.is_dimmed(&node.id);
        let opacity = if is_dimmed {
            color.a * DIMMED_ERASE_OPACITY
        } else {
            color.a
        };
        if opacity < 0.999 {
            color.a = 1.0;
        }
        pack_ink_segments(
            InkSlice {
                origin: stroke.origin,
                color,
                base_width: stroke.base_width,
                points: &stroke.points,
                transform: ctx.scene.ink_transform(&node.id),
            },
            ctx.camera,
            &mut self.ink_floats,
        );
        let seg_count = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let pad = f64::from(stroke.base_width) * Camera::clamped_zoom(ctx.camera.zoom) + 6.0;
        let eff_bounds = ctx.scene.node_bounds_raw(node);
        let bounds = project_screen_bounds(eff_bounds, ctx.camera, ctx.viewport, pad);
        push_ink_op(
            &mut self.draw_ops,
            (start_seg, seg_count),
            opacity,
            bounds,
            isolated_passes,
        );
    }

    fn pack_node<T: TextCrdt>(
        &mut self,
        node: &Node,
        ctx: &PackCtx<'_, T>,
        isolated_passes: &mut usize,
    ) {
        let raw_bounds = ctx.scene.node_bounds_raw(node);
        let rot = ctx.scene.node_rotation(node);
        match &node.kind {
            NodeKind::Ink(stroke) => self.pack_ink_node(node, stroke, ctx, isolated_passes),
            NodeKind::Connector {
                color,
                width,
                start_cap,
                end_cap,
                ..
            } => {
                if let Some(route) = route_connector_in_scene(&ctx.scene, ctx.text, node) {
                    self.pack_connector_route(
                        &route,
                        (*color, *width, *start_cap, *end_cap),
                        ctx,
                        isolated_passes,
                    );
                }
            }
            NodeKind::Section { fill, .. } => {
                let tinted = Oklch::new(fill.l, fill.c, fill.h, fill.a.clamp(0.06, 0.28));
                push_rect_op(
                    &mut self.draw_ops,
                    &mut self.rect_floats,
                    raw_bounds,
                    0.0,
                    tinted,
                    14.0,
                    1.5,
                    ctx.camera,
                );
            }
            NodeKind::Card { style, .. } => {
                if style.chrome == CardChrome::Card && ctx.editing_id != Some(&node.id) {
                    let eff = ctx.scene.effective_node_bounds(ctx.text, node);
                    let fill = surface_oklch(ctx.is_dark);
                    push_rect_op(
                        &mut self.draw_ops,
                        &mut self.rect_floats,
                        eff,
                        rot,
                        fill,
                        12.0,
                        1.0,
                        ctx.camera,
                    );
                }
            }
            NodeKind::Group => {}
            NodeKind::Media { .. } => {
                let fill = if ctx.is_dark {
                    Oklch::new(0.24, 0.0, 0.0, 1.0)
                } else {
                    Oklch::new(0.92, 0.0, 0.0, 1.0)
                };
                push_rect_op(
                    &mut self.draw_ops,
                    &mut self.rect_floats,
                    raw_bounds,
                    rot,
                    fill,
                    12.0,
                    1.0,
                    ctx.camera,
                );
            }
            NodeKind::Widget { .. } => {
                let fill = surface_oklch(ctx.is_dark);
                push_rect_op(
                    &mut self.draw_ops,
                    &mut self.rect_floats,
                    raw_bounds,
                    rot,
                    fill,
                    12.0,
                    1.0,
                    ctx.camera,
                );
            }
        }
    }

    #[must_use]
    pub fn rect_floats(&self) -> &[f32] {
        &self.rect_floats
    }

    #[must_use]
    pub fn ink_floats(&self) -> &[f32] {
        &self.ink_floats
    }

    #[must_use]
    pub fn draw_ops(&self) -> &[f32] {
        &self.draw_ops
    }
}

fn surface_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.205, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(1.0, 0.0, 0.0, 1.0)
    }
}

fn emit_capsule(seg: (Vec2, Vec2), c: LinearRgb, radius: f32, camera: Camera, out: &mut Vec<f32>) {
    let p0 = camera.world_to_camera_f32(seg.0);
    let p1 = camera.world_to_camera_f32(seg.1);
    out.extend_from_slice(&[
        p0.x, p0.y, p1.x, p1.y, c.r, c.g, c.b, c.a, radius, radius, 0.0, 0.0,
    ]);
}

#[allow(clippy::cast_possible_truncation)]
fn project_screen_bounds(world: Rect, camera: Camera, viewport: Vec2, pad: f64) -> ScreenRect {
    let tl = camera.world_to_screen(Vec2::new(world.x, world.y));
    let br = camera.world_to_screen(Vec2::new(world.x + world.width, world.y + world.height));
    ScreenRect {
        min_x: (tl.x - pad).clamp(0.0, viewport.x) as f32,
        min_y: (tl.y - pad).clamp(0.0, viewport.y) as f32,
        max_x: (br.x + pad).clamp(0.0, viewport.x) as f32,
        max_y: (br.y + pad).clamp(0.0, viewport.y) as f32,
    }
}

#[allow(clippy::cast_precision_loss)]
fn push_ink_op(
    draw_ops: &mut Vec<f32>,
    span: (usize, usize),
    opacity: f32,
    bounds: ScreenRect,
    isolated_passes: &mut usize,
) {
    let (start_seg, seg_count) = span;
    if seg_count == 0 {
        return;
    }
    let is_opaque = opacity >= 0.999;

    if let Some([kind, _, count, last_op, bmin_x, bmin_y, bmax_x, bmax_y]) =
        draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - DRAW_OP_INK).abs() < 0.5
    {
        let last_opaque = *last_op >= 0.999;
        let same_translucent = !is_opaque && (*last_op - opacity).abs() < 0.005;
        let last_bounds = ScreenRect {
            min_x: *bmin_x,
            min_y: *bmin_y,
            max_x: *bmax_x,
            max_y: *bmax_y,
        };
        let can_merge = (is_opaque && last_opaque)
            || (same_translucent
                && (!last_bounds.intersects(bounds) || *isolated_passes >= MAX_ISOLATED_PASSES));
        if can_merge {
            *count += seg_count as f32;
            *bmin_x = bmin_x.min(bounds.min_x);
            *bmin_y = bmin_y.min(bounds.min_y);
            *bmax_x = bmax_x.max(bounds.max_x);
            *bmax_y = bmax_y.max(bounds.max_y);
            return;
        }
    }

    if !is_opaque {
        *isolated_passes = isolated_passes.saturating_add(1);
    }
    draw_ops.extend_from_slice(&[
        DRAW_OP_INK,
        start_seg as f32,
        seg_count as f32,
        opacity,
        bounds.min_x,
        bounds.min_y,
        bounds.max_x,
        bounds.max_y,
    ]);
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::too_many_arguments
)]
fn push_rect_op(
    draw_ops: &mut Vec<f32>,
    out: &mut Vec<f32>,
    bounds: Rect,
    rotation_rad: f64,
    fill: Oklch,
    corner_radius: f32,
    stroke_width: f32,
    camera: Camera,
) {
    let start_idx = out.len() / RECT_FLOATS_PER_INSTANCE;
    let origin = camera.world_to_camera_f32(Vec2::new(bounds.x, bounds.y));
    let color = fill.to_linear_srgb();
    out.extend_from_slice(&[
        origin.x,
        origin.y,
        bounds.width as f32,
        bounds.height as f32,
        color.r,
        color.g,
        color.b,
        color.a,
        corner_radius,
        rotation_rad as f32,
        stroke_width,
        0.0,
    ]);
    if let Some([kind, _, count, ..]) = draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - DRAW_OP_RECT).abs() < 0.5
    {
        *count += 1.0;
        return;
    }
    draw_ops.extend_from_slice(&[DRAW_OP_RECT, start_idx as f32, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
}
