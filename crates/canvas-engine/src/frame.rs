use crate::ink::{InkSlice, pack_ink_segments};
use crate::presence::PeerTracker;
use crate::state::ToolState;
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{InkStroke, Node, NodeId, NodeKind};
use canvas_sync::BoardDoc;
use std::collections::BTreeSet;

/// Stride in `f32` elements for each 48-byte aligned GPU rect instance (`3 x vec4<f32>`).
pub const RECT_FLOATS_PER_INSTANCE: usize = 12;
/// Stride in `f32` elements for each 48-byte aligned GPU ink capsule instance (`3 x vec4<f32>`).
pub const INK_FLOATS_PER_SEGMENT: usize = 12;
/// Stride in `f32` elements for each GPU ink draw batch:
/// `[start_seg, seg_count, opacity, min_x, min_y, max_x, max_y, 0.0]`.
pub const INK_FLOATS_PER_BATCH: usize = 8;

const DIMMED_ERASE_OPACITY: f32 = 0.24;
const MAX_ISOLATED_PASSES: usize = 8;

/// Borrowed view over pre-allocated, aligned GPU instance & batch buffers (zero per-frame allocs).
#[derive(Debug)]
pub struct GpuFrame<'a> {
    pub zoom: f32,
    pub rect_floats: &'a [f32],
    pub ink_floats: &'a [f32],
    pub ink_batches: &'a [f32],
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
    pub fn ink_batch_count(&self) -> usize {
        self.ink_batches.len() / INK_FLOATS_PER_BATCH
    }
}

/// Reusable hot-path frame scratch buffers (zero `unsafe`, minimal per-frame allocations).
#[derive(Debug, Default)]
pub struct FrameScratch {
    rect_floats: Vec<f32>,
    ink_floats: Vec<f32>,
    ink_batches: Vec<f32>,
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

#[derive(Debug, Clone, Copy)]
struct PackCtx<'a> {
    pending_removals: Option<&'a BTreeSet<NodeId>>,
    camera: Camera,
    viewport: Vec2,
}

/// Borrowed scene inputs for one zero-allocation GPU frame pack.
#[derive(Debug, Clone, Copy)]
pub struct FrameInput<'a> {
    pub doc: &'a BoardDoc,
    pub tool: &'a ToolState,
    pub peers: &'a PeerTracker,
    pub camera: Camera,
    pub viewport: Vec2,
}

impl FrameScratch {
    #[allow(clippy::cast_possible_truncation)]
    pub fn build(&mut self, input: FrameInput<'_>) -> GpuFrame<'_> {
        let FrameInput {
            doc,
            tool,
            peers,
            camera,
            viewport,
        } = input;
        self.rect_floats.clear();
        self.ink_floats.clear();
        self.ink_batches.clear();

        let zoom = Camera::clamped_zoom(camera.zoom);
        let view_world = Rect::new(
            camera.origin.x,
            camera.origin.y,
            (viewport.x / zoom).max(0.0),
            (viewport.y / zoom).max(0.0),
        );
        let ctx = PackCtx {
            pending_removals: pending_removal_set(tool),
            camera,
            viewport,
        };

        let mut visible: Vec<&Node> = doc
            .nodes
            .values()
            .filter(|n| n.bounds.intersects(view_world))
            .collect();
        visible.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

        let mut isolated_passes: usize = 0;
        for node in visible {
            self.pack_node(node, ctx, &mut isolated_passes);
        }

        for (remote_stroke, revealed_f) in peers.remote_wet_strokes() {
            self.pack_ephemeral_stroke(
                remote_stroke,
                revealed_f,
                camera,
                viewport,
                &mut isolated_passes,
            );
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

        GpuFrame {
            zoom: zoom as f32,
            rect_floats: &self.rect_floats,
            ink_floats: &self.ink_floats,
            ink_batches: &self.ink_batches,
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
        push_ink_batch(
            &mut self.ink_batches,
            (start_seg, seg_count),
            opacity,
            bounds,
            isolated_passes,
        );
    }

    fn pack_node(&mut self, node: &Node, ctx: PackCtx<'_>, isolated_passes: &mut usize) {
        match &node.kind {
            NodeKind::Ink(stroke) => {
                let start_seg = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
                let mut color = stroke.color.to_linear_srgb();
                let is_dimmed = ctx
                    .pending_removals
                    .is_some_and(|set| set.contains(&node.id));
                let opacity = if is_dimmed {
                    color.a * DIMMED_ERASE_OPACITY
                } else {
                    color.a
                };
                // Translucent/dimmed strokes pack at full alpha into an isolated offscreen layer
                // so overlapping SDF capsules never double-blend at joints or self-crossings.
                if opacity < 0.999 {
                    color.a = 1.0;
                }
                pack_ink_segments(
                    InkSlice {
                        origin: stroke.origin,
                        color,
                        base_width: stroke.base_width,
                        points: &stroke.points,
                    },
                    ctx.camera,
                    &mut self.ink_floats,
                );
                let seg_count = self.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
                let pad =
                    f64::from(stroke.base_width) * Camera::clamped_zoom(ctx.camera.zoom) + 6.0;
                let bounds = project_screen_bounds(node.bounds, ctx.camera, ctx.viewport, pad);
                push_ink_batch(
                    &mut self.ink_batches,
                    (start_seg, seg_count),
                    opacity,
                    bounds,
                    isolated_passes,
                );
            }
            NodeKind::Card { .. } => {
                // Card surfaces and portable Markdown/LaTeX typography are composited by the
                // theme-aware card layer (`CardLayer.svelte` / `CardLayoutOverlay`), avoiding
                // double-bordered GPU rect halos behind cards.
            }
            NodeKind::Media { .. } => {
                let fill = Oklch::new(0.85, 0.01, 240.0, 1.0);
                push_rect(
                    &mut self.rect_floats,
                    node.bounds,
                    node.rotation_rad,
                    fill,
                    ctx.camera,
                );
            }
            NodeKind::Widget { .. } => {
                let fill = Oklch::new(0.25, 0.02, 260.0, 1.0);
                push_rect(
                    &mut self.rect_floats,
                    node.bounds,
                    node.rotation_rad,
                    fill,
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
    pub fn ink_batches(&self) -> &[f32] {
        &self.ink_batches
    }
}

fn pending_removal_set(tool: &ToolState) -> Option<&BTreeSet<NodeId>> {
    match tool {
        ToolState::Erasing(erase) if !erase.pending_removals.is_empty() => {
            Some(&erase.pending_removals)
        }
        _ => None,
    }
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
fn push_ink_batch(
    batches: &mut Vec<f32>,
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

    if let Some([_, count, last_op, bmin_x, bmin_y, bmax_x, bmax_y, _]) =
        batches.last_chunk_mut::<INK_FLOATS_PER_BATCH>()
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
    batches.extend_from_slice(&[
        start_seg as f32,
        seg_count as f32,
        opacity,
        bounds.min_x,
        bounds.min_y,
        bounds.max_x,
        bounds.max_y,
        0.0,
    ]);
}

#[allow(clippy::cast_possible_truncation)]
fn push_rect(out: &mut Vec<f32>, bounds: Rect, rotation_rad: f64, fill: Oklch, camera: Camera) {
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
        12.0,
        rotation_rad as f32,
        1.5,
        0.0,
    ]);
}
