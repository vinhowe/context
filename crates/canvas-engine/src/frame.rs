use crate::card_links::FaviconRegistry;
use crate::connector::{
    ConnectorRoute, connector_cap_segments, route_endpoints_in_scene, trim_route_for_caps,
};
use crate::ephemeral::ResolvedDraft;
use crate::fonts::FontRegistry;
pub use crate::frame_types::{
    GlyphInstance, GpuFrame, ImageQuadInstance, SlugBand, SlugCurve, pack_u23_bits,
};
/// Stride in `f32` elements for each 48-byte aligned GPU rect instance (`3 x vec4<f32>`).
pub const RECT_FLOATS_PER_INSTANCE: usize = 12;
/// Stride in `f32` elements for each 48-byte aligned GPU ink capsule instance (`3 x vec4<f32>`).
pub const INK_FLOATS_PER_SEGMENT: usize = 12;
/// Stride in `f32` elements for each 64-byte aligned Slug glyph instance (`4 x vec4<f32>`).
pub const GLYPH_FLOATS_PER_INSTANCE: usize = 16;
/// Stride in `f32` elements for each 32-byte aligned Slug quadratic Bézier curve (`2 x vec4<f32>`).
pub const SLUG_FLOATS_PER_CURVE: usize = 8;
/// Stride in `f32` elements for each 64-byte aligned textured image quad (`4 x vec4<f32>`).
pub const IMAGE_FLOATS_PER_QUAD: usize = 16;
/// Stride in `f32` elements for each unified z-ordered GPU draw command.
pub const DRAW_OP_FLOATS: usize = 8;
pub const DRAW_OP_RECT: f32 = 0.0;
pub const DRAW_OP_INK: f32 = 1.0;
pub const DRAW_OP_GLYPH: f32 = 2.0;
pub const DRAW_OP_IMAGE: f32 = 3.0;
use crate::geometry::{effective_card_size, layout_card_cached, rotated_rect_aabb};
use crate::ink::{InkLodTier, InkSlice, emit_cached_ink_segments, pack_ink_segments};
use crate::layout_cache::{LayoutRuntime, PerFrameTextMemo};
pub use crate::pack_media::{ImageAssetDescriptor, ImageAssetKind};
use crate::pack_media::{
    MAX_PREFETCH_OFFSCREEN_MEDIA, MediaAssetStatus, finalize_image_assets_epoch,
    pack_prefetch_media,
};
use crate::pack_viewport::{FrameBuffers, PackEnv, VisibleNode};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::slug::SlugGlyphCache;
use crate::spatial::SpatialIndex;
use crate::state::{CreatingConnectorState, InlineEditState, InputModality, ToolMode, ToolState};
use crate::widget_header::widget_header_intersects;
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{ConnectorCap, DraftRectKind, InkStroke, Node, NodeId, NodeKind, TextSizing};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

const DIMMED_ERASE_OPACITY: f32 = 0.24;
const MAX_ISOLATED_PASSES: usize = 8;

/// Persistent Slug quadratic Bézier curve & band buffers owned by [`FrameScratch`].
/// Target buffer storage receiving packed Slug curves and acceleration bands.
pub trait SlugStorage {
    fn slug_buffers_mut(&mut self) -> (&mut Vec<f32>, &mut Vec<u32>);
}

#[derive(Debug, Default)]
pub(crate) struct SlugBuffers {
    pub curves: Vec<f32>,
    pub bands: Vec<u32>,
    pub epoch: u64,
}

impl SlugStorage for SlugBuffers {
    fn slug_buffers_mut(&mut self) -> (&mut Vec<f32>, &mut Vec<u32>) {
        (&mut self.curves, &mut self.bands)
    }
}

impl SlugStorage for FrameScratch {
    fn slug_buffers_mut(&mut self) -> (&mut Vec<f32>, &mut Vec<u32>) {
        self.slug.slug_buffers_mut()
    }
}

/// Reusable hot-path frame scratch buffers (zero `unsafe`, disjoint fields for native split borrows).
#[derive(Debug, Default)]
pub struct FrameScratch {
    pub(crate) bufs: FrameBuffers,
    pub(crate) slug: SlugBuffers,
    last_image_assets_hash: u64,
    image_assets_epoch: u64,
    text_memo_backing: HashMap<String, String>,
    spatial_index: SpatialIndex,
    visible_ranks_scratch: Vec<u32>,
    live_override_scratch: Vec<NodeId>,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ScreenRect {
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
}

impl ScreenRect {
    fn intersects(self, o: Self) -> bool {
        self.min_x <= o.max_x
            && self.max_x >= o.min_x
            && self.min_y <= o.max_y
            && self.max_y >= o.min_y
    }
}

/// Parameters for emitting one GPU `RectInstance` into `rect_floats` / `draw_ops`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RectOpSpec {
    pub bounds: Rect,
    pub rotation_rad: f64,
    pub color: LinearRgb,
    pub corner_radius: f32,
    pub stroke_width: f32,
    pub stroke_mode: f32,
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
    pub dpr: f64,
    pub active_color: Oklch,
    pub is_dark: bool,
    pub layout: Option<(&'a Mutex<LayoutRuntime>, u64)>,
    pub fonts: &'a FontRegistry,
    pub slug_cache: &'a mut SlugGlyphCache,
    pub media_statuses: &'a HashMap<(String, Option<u32>), MediaAssetStatus>,
    pub(crate) favicons: &'a FaviconRegistry,
    pub paused_widgets: &'a BTreeSet<NodeId>,
    pub selection: &'a BTreeSet<NodeId>,
    pub hovered_node: Option<&'a NodeId>,
    pub hover_screen: Option<Vec2>,
    pub tool_mode: ToolMode,
    pub input_modality: InputModality,
    pub inline_edit: &'a InlineEditState,
    pub html_in_canvas_enabled: bool,
}

impl FrameScratch {
    fn clear_per_frame_buffers(&mut self) {
        self.bufs.clear_per_frame();
    }

    #[must_use]
    pub fn overlay_draw_op_start(&self) -> usize {
        self.bufs
            .overlay_draw_op_start
            .unwrap_or(self.bufs.draw_ops.len())
    }

    pub(crate) const fn needed_fallback_scripts(&self) -> u32 {
        self.bufs.needed_fallback_scripts
    }

    pub(crate) fn clear_needed_fallback_scripts(&mut self, mask: u32) {
        self.bufs.needed_fallback_scripts &= !mask;
    }

    fn prepare_spatial_candidates(
        &mut self,
        doc: &BoardDoc,
        peers: &PeerTracker,
        view_world: Rect,
    ) {
        self.spatial_index.sync(doc);
        self.bufs.ink_cache.sync_doc(doc);
        self.bufs.image_dedup.sync_doc(doc);
        self.live_override_scratch.clear();
        peers.for_each_active_pose_id(|id| self.live_override_scratch.push(id.clone()));
        self.spatial_index.query_visible_ranks(
            view_world,
            &self.live_override_scratch,
            &mut self.visible_ranks_scratch,
        );
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU uniforms f32")]
    pub fn build<T: TextCrdt>(&mut self, input: &mut FrameInput<'_, T>) -> GpuFrame<'_> {
        self.clear_per_frame_buffers();
        let viewport = sanitize_viewport(input.viewport);

        let zoom = Camera::clamped_zoom(input.camera.zoom);
        let view_world = Rect::new(
            input.camera.origin.x,
            input.camera.origin.y,
            (viewport.x / zoom).max(0.0),
            (viewport.y / zoom).max(0.0),
        );
        let editing_id = match input.tool {
            ToolState::EditingText { node_id, .. } => Some(node_id),
            _ => None,
        };
        let memo_text = PerFrameTextMemo::with_backing(
            input.text,
            core::mem::take(&mut self.text_memo_backing),
        );
        let scene = match input.layout {
            Some((rt, font_gen)) => {
                EffectiveScene::live_with_layout(input.doc, input.tool, input.peers, rt, font_gen)
            }
            None => EffectiveScene::live(input.doc, input.tool, input.peers),
        };
        self.prepare_spatial_candidates(input.doc, input.peers, view_world);
        let (visible, offscreen_media) = collect_frame_nodes(
            &self.spatial_index,
            &self.visible_ranks_scratch,
            &scene,
            (&memo_text, input.doc, view_world, zoom),
        );

        let env = PackEnv {
            scene: &scene,
            text: &memo_text,
            tool: input.tool,
            peers: input.peers,
            camera: input.camera,
            viewport,
            dpr: input.dpr,
            active_color: input.active_color,
            is_dark: input.is_dark,
            fonts: input.fonts,
            media_statuses: input.media_statuses,
            favicons: input.favicons,
            paused_widgets: input.paused_widgets,
            selection: input.selection,
            hovered_node: input.hovered_node,
            hover_screen: input.hover_screen,
            tool_mode: input.tool_mode,
            input_modality: input.input_modality,
            editing_id,
            inline_edit: input.inline_edit,
            html_in_canvas_enabled: input.html_in_canvas_enabled,
        };
        crate::pack_viewport::pack_viewport_frame(
            &visible,
            &env,
            &mut self.slug,
            input.slug_cache,
            &mut self.bufs,
        );
        pack_prefetch_media(&offscreen_media, input.camera, input.dpr, &mut self.bufs);
        self.text_memo_backing = memo_text.into_backing();
        finalize_image_assets_epoch(
            &self.bufs.image_assets,
            &mut self.last_image_assets_hash,
            &mut self.image_assets_epoch,
        );

        GpuFrame {
            zoom: zoom as f32,
            rect_floats: &self.bufs.rect_floats,
            ink_floats: &self.bufs.ink_floats,
            draw_ops: &self.bufs.draw_ops,
            overlay_draw_op_start: self.overlay_draw_op_start(),
            glyph_floats: &self.bufs.glyph_floats,
            slug_curves: &self.slug.curves,
            slug_bands: &self.slug.bands,
            slug_epoch: self.slug.epoch,
            image_quad_floats: &self.bufs.image_quad_floats,
            image_assets: &self.bufs.image_assets,
            image_assets_epoch: self.image_assets_epoch,
        }
    }
}

fn collect_frame_nodes<'a, T: TextCrdt>(
    spatial: &SpatialIndex,
    candidate_ranks: &[u32],
    scene: &EffectiveScene<'_>,
    ctx: (&PerFrameTextMemo<'_, T>, &'a BoardDoc, Rect, f64),
) -> (Vec<VisibleNode<'a>>, Vec<&'a Node>) {
    let (memo_text, doc, view_world, zoom) = ctx;
    let mut visible: Vec<VisibleNode<'a>> = Vec::with_capacity(candidate_ranks.len());
    for &rank in candidate_ranks {
        let Some(id) = spatial.node_id_at(rank) else {
            continue;
        };
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if let Some(vis) = evaluate_visible_node(node, scene, memo_text, (view_world, zoom)) {
            visible.push(vis);
        }
    }
    let media_ranks = spatial.media_ranks();
    let mut offscreen_media: Vec<&'a Node> =
        Vec::with_capacity(media_ranks.len().min(MAX_PREFETCH_OFFSCREEN_MEDIA));
    for &rank in media_ranks {
        if offscreen_media.len() >= MAX_PREFETCH_OFFSCREEN_MEDIA {
            break;
        }
        let Some(id) = spatial.node_id_at(rank) else {
            continue;
        };
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if let NodeKind::Media { source, .. } = &node.kind
            && source.is_valid()
            && node.has_valid_geometry()
            && !scene
                .node_visible_bounds(memo_text, node)
                .intersects(view_world)
        {
            offscreen_media.push(node);
        }
    }
    (visible, offscreen_media)
}

fn evaluate_visible_node<'a, T: TextCrdt>(
    node: &'a Node,
    scene: &EffectiveScene<'_>,
    memo_text: &PerFrameTextMemo<'_, T>,
    view: (Rect, f64),
) -> Option<VisibleNode<'a>> {
    let rot = scene.node_rotation(node);
    match &node.kind {
        NodeKind::Section { .. } => (scene.node_bounds_raw(node).intersects(view.0)
            || scene.section_header_rect(node).intersects(view.0))
        .then_some(VisibleNode {
            node,
            card_layout: None,
        }),
        NodeKind::Card {
            text_key, style, ..
        } => {
            let raw = scene.node_bounds_raw(node);
            if style.sizing == TextSizing::Fixed {
                if !rotated_rect_aabb(raw, rot).intersects(view.0) {
                    return None;
                }
            } else if rot.abs() < 1e-6
                && (raw.x > view.0.x + view.0.width || raw.y > view.0.y + view.0.height)
            {
                return None;
            }
            let body = memo_text.get_text(text_key);
            let laid = layout_card_cached(&body, raw.width, style, scene.layout);
            let eff = if style.sizing == TextSizing::Fixed {
                raw
            } else {
                let (w, h) = effective_card_size(raw, *style, &laid);
                Rect::new(raw.x, raw.y, w, h)
            };
            (style.sizing == TextSizing::Fixed || rotated_rect_aabb(eff, rot).intersects(view.0))
                .then_some(VisibleNode {
                    node,
                    card_layout: Some((laid, eff)),
                })
        }
        _ => (scene
            .node_visible_bounds(memo_text, node)
            .intersects(view.0)
            || widget_header_intersects(node, scene, view))
        .then_some(VisibleNode {
            node,
            card_layout: None,
        }),
    }
}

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
    let (camera, viewport) = view;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = safe_linear_srgb(oklch);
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
    let max_vp = f64::from(f32::MAX);
    let bounds = ScreenRect {
        min_x: 0.0,
        min_y: 0.0,
        max_x: clamp_axis(viewport.x, max_vp),
        max_y: clamp_axis(viewport.y, max_vp),
    };
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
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
    let (camera, viewport) = view;
    let (oklch, width, start_cap, end_cap) = style;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = safe_linear_srgb(oklch);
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
    let pad = f64::from(width) * Camera::clamped_zoom(camera.zoom) + 8.0;
    let bounds = project_screen_bounds(world_bounds, camera, viewport, pad);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

pub(crate) fn pack_ink_node(
    node: &Node,
    stroke: &InkStroke,
    scene: &EffectiveScene<'_>,
    view: (Camera, Vec2),
    bufs: (&mut FrameBuffers, &mut usize),
) {
    let (camera, viewport) = view;
    let (bufs, isolated_passes) = bufs;
    let start_seg = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
    let mut color = safe_linear_srgb(stroke.color);
    let opacity = if scene.is_dimmed(&node.id) {
        color.a * DIMMED_ERASE_OPACITY
    } else {
        color.a
    };
    if opacity < 0.999 {
        color.a = 1.0;
    }
    if let Some(transform) = scene.ink_transform(&node.id) {
        pack_ink_segments(
            InkSlice {
                origin: stroke.origin,
                color,
                base_width: stroke.base_width,
                points: &stroke.points,
                transform: Some(transform),
            },
            camera,
            &mut bufs.ink_floats,
        );
    } else {
        let lod = InkLodTier::from_zoom(camera.zoom);
        let segs = bufs.ink_cache.get_or_tessellate(&node.id, stroke, lod);
        emit_cached_ink_segments(segs, color, camera, &mut bufs.ink_floats);
    }
    let seg_count = bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
    let pad = f64::from(stroke.base_width) * Camera::clamped_zoom(camera.zoom) + 6.0;
    let bounds = project_screen_bounds(scene.node_bounds_raw(node), camera, viewport, pad);
    push_ink_op(
        &mut bufs.draw_ops,
        (start_seg, seg_count),
        opacity,
        bounds,
        isolated_passes,
    );
}

impl FrameScratch {
    /// Clear persistent Slug curve/band storage and bump `slug_epoch` so GPU buffers re-upload cleanly.
    pub fn reset_slug_buffers(&mut self) {
        self.slug.curves.clear();
        self.slug.bands.clear();
        self.slug.epoch = self.slug.epoch.saturating_add(1);
    }

    #[must_use]
    pub fn rect_floats(&self) -> &[f32] {
        &self.bufs.rect_floats
    }

    #[must_use]
    pub fn ink_floats(&self) -> &[f32] {
        &self.bufs.ink_floats
    }

    #[must_use]
    pub fn draw_ops(&self) -> &[f32] {
        &self.bufs.draw_ops
    }

    #[must_use]
    pub fn glyph_floats(&self) -> &[f32] {
        &self.bufs.glyph_floats
    }

    #[must_use]
    pub fn slug_curves(&self) -> &[f32] {
        &self.slug.curves
    }

    #[must_use]
    pub fn slug_bands(&self) -> &[u32] {
        &self.slug.bands
    }

    #[must_use]
    pub const fn slug_epoch(&self) -> u64 {
        self.slug.epoch
    }

    #[must_use]
    pub fn image_quad_floats(&self) -> &[f32] {
        &self.bufs.image_quad_floats
    }

    #[must_use]
    pub fn image_assets(&self) -> &[ImageAssetDescriptor] {
        &self.bufs.image_assets
    }

    #[must_use]
    pub const fn image_assets_epoch(&self) -> u64 {
        self.image_assets_epoch
    }
}

pub(crate) fn surface_oklch(is_dark: bool) -> Oklch {
    Oklch::new(if is_dark { 0.205 } else { 1.0 }, 0.0, 0.0, 1.0)
}

pub(crate) fn safe_linear_srgb(color: Oklch) -> LinearRgb {
    if !(color.l.is_finite() && color.c.is_finite() && color.h.is_finite() && color.a.is_finite()) {
        return LinearRgb {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 1.0,
        };
    }
    let l = color.l.clamp(0.0, 1.0);
    let a = color.a.clamp(0.0, 1.0);
    if color.c <= 0.0 {
        let v = l * l * l;
        return LinearRgb {
            r: v,
            g: v,
            b: v,
            a,
        };
    }
    Oklch::new(l, color.c.clamp(0.0, 0.5), color.h.rem_euclid(360.0), a).to_extended_linear_srgb()
}

pub(crate) fn emit_capsule(
    seg: (Vec2, Vec2),
    c: LinearRgb,
    radius: f32,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let p0 = camera.world_to_camera_f32(seg.0);
    let p1 = camera.world_to_camera_f32(seg.1);
    out.extend_from_slice(&[
        p0.x, p0.y, p1.x, p1.y, c.r, c.g, c.b, c.a, radius, radius, 0.0, 0.0,
    ]);
}

fn sanitize_viewport(viewport: Vec2) -> Vec2 {
    let clamp = |v: f64| {
        if v.is_finite() {
            v.clamp(0.0, f64::from(f32::MAX))
        } else {
            0.0
        }
    };
    Vec2::new(clamp(viewport.x), clamp(viewport.y))
}

#[expect(clippy::cast_possible_truncation, reason = "clamped to f32::MAX")]
fn clamp_axis(value: f64, max_bound: f64) -> f32 {
    if value.is_nan() || !max_bound.is_finite() {
        return 0.0;
    }
    value.clamp(0.0, max_bound.clamp(0.0, f64::from(f32::MAX))) as f32
}

pub(crate) fn project_screen_bounds(
    world: Rect,
    camera: Camera,
    viewport: Vec2,
    pad: f64,
) -> ScreenRect {
    let tl = camera.world_to_screen(Vec2::new(world.x, world.y));
    let br = camera.world_to_screen(Vec2::new(world.x + world.width, world.y + world.height));
    let safe_vp = sanitize_viewport(viewport);
    ScreenRect {
        min_x: clamp_axis(tl.x - pad, safe_vp.x),
        min_y: clamp_axis(tl.y - pad, safe_vp.y),
        max_x: clamp_axis(br.x + pad, safe_vp.x),
        max_y: clamp_axis(br.y + pad, safe_vp.y),
    }
}

#[expect(clippy::cast_precision_loss, reason = "op span in f32")]
pub(crate) fn push_ink_op(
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

/// Coalesce unit-opacity GPU draw-op instances (`RECT`, `GLYPH`, `IMAGE`) onto the last batch.
#[inline]
#[expect(clippy::cast_precision_loss, reason = "op span in f32")]
pub(crate) fn push_draw_op_span(
    draw_ops: &mut Vec<f32>,
    op_kind: f32,
    start_idx: usize,
    item_count: usize,
) {
    if item_count == 0 {
        return;
    }
    if let Some([kind, _, count, ..]) = draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - op_kind).abs() < 0.5
    {
        *count += item_count as f32;
        return;
    }
    draw_ops.extend_from_slice(&[
        op_kind,
        start_idx as f32,
        item_count as f32,
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
    ]);
}

#[inline]
pub(crate) fn push_draw_op(draw_ops: &mut Vec<f32>, op_kind: f32, start_idx: usize) {
    push_draw_op_span(draw_ops, op_kind, start_idx, 1);
}

#[expect(clippy::cast_possible_truncation, reason = "GPU rect f32")]
pub(crate) fn push_rect_op_with_mode(
    draw_ops: &mut Vec<f32>,
    out: &mut Vec<f32>,
    spec: RectOpSpec,
    camera: Camera,
) {
    let start_idx = out.len() / RECT_FLOATS_PER_INSTANCE;
    let origin = camera.world_to_camera_f32(Vec2::new(spec.bounds.x, spec.bounds.y));
    out.extend_from_slice(&[
        origin.x,
        origin.y,
        spec.bounds.width as f32,
        spec.bounds.height as f32,
        spec.color.r,
        spec.color.g,
        spec.color.b,
        spec.color.a,
        spec.corner_radius,
        spec.rotation_rad as f32,
        spec.stroke_width,
        spec.stroke_mode,
    ]);
    push_draw_op(draw_ops, DRAW_OP_RECT, start_idx);
}

#[expect(clippy::too_many_arguments, reason = "flat helper over RectOpSpec")]
pub(crate) fn push_rect_op(
    draw_ops: &mut Vec<f32>,
    out: &mut Vec<f32>,
    bounds: Rect,
    rotation_rad: f64,
    fill: Oklch,
    corner_radius: f32,
    stroke_width: f32,
    camera: Camera,
) {
    push_rect_op_with_mode(
        draw_ops,
        out,
        RectOpSpec {
            bounds,
            rotation_rad,
            color: safe_linear_srgb(fill),
            corner_radius,
            stroke_width,
            stroke_mode: 0.0,
        },
        camera,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::mem::{align_of, size_of};

    #[test]
    fn gpu_abi_pod_structs_match_frozen_byte_sizes_and_strides() {
        fn check<T>(bytes: usize, exact: usize) {
            assert_eq!((size_of::<T>(), align_of::<T>(), bytes), (exact, 4, exact));
        }
        check::<GlyphInstance>(GLYPH_FLOATS_PER_INSTANCE * 4, 64);
        check::<SlugCurve>(SLUG_FLOATS_PER_CURVE * 4, 32);
        check::<SlugBand>(8, 8);
        check::<ImageQuadInstance>(IMAGE_FLOATS_PER_QUAD * 4, 64);
    }

    #[test]
    fn band_meta_bits_never_encode_nan_exponent() {
        let f = GlyphInstance::pack_band_meta(255, 255, 0x7f);
        assert!(f.is_finite());
        assert_eq!(f.to_bits(), 0x007f_ffff);
    }

    #[test]
    fn slug_buffers_persist_across_builds_until_reset() {
        let mut scratch = FrameScratch::default();
        SlugCurve::new([0.0, 0.0], [0.5, 1.0], [1.0, 0.0]).push_to(&mut scratch.slug.curves);
        SlugBand {
            list_offset: 2,
            count: 1,
        }
        .push_to(&mut scratch.slug.bands);
        scratch.slug.bands.push(0);

        let doc = BoardDoc::new(canvas_schema::BoardId("abi".to_owned()));
        let text = canvas_sync::PlainTextCrdt::default();
        let tool = ToolState::Idle;
        let peers = PeerTracker::default();
        let fonts = FontRegistry::default();
        let mut slug_cache = SlugGlyphCache::new();
        let media_statuses = HashMap::new();
        let favicons = FaviconRegistry::default();
        let selection = BTreeSet::new();
        let paused_widgets = BTreeSet::new();
        let inline_edit = InlineEditState::default();
        let mut input = FrameInput {
            doc: &doc,
            text: &text,
            tool: &tool,
            peers: &peers,
            camera: Camera::default(),
            viewport: Vec2::new(1280.0, 800.0),
            dpr: 1.0,
            active_color: Oklch::new(0.5, 0.1, 200.0, 1.0),
            is_dark: true,
            layout: None,
            fonts: &fonts,
            slug_cache: &mut slug_cache,
            media_statuses: &media_statuses,
            favicons: &favicons,
            paused_widgets: &paused_widgets,
            selection: &selection,
            hovered_node: None,
            hover_screen: None,
            tool_mode: ToolMode::Select,
            input_modality: InputModality::Fine,
            inline_edit: &inline_edit,
            html_in_canvas_enabled: false,
        };

        let frame1 = scratch.build(&mut input);
        assert_eq!(frame1.slug_epoch, 0);
        assert_eq!(frame1.slug_curve_count(), 1);
        assert_eq!(frame1.slug_band_u32_count(), 3);

        scratch.reset_slug_buffers();
        let frame2 = scratch.build(&mut input);
        assert_eq!(frame2.slug_epoch, 1);
        assert_eq!(frame2.slug_curve_count(), 0);
        assert_eq!(frame2.slug_band_u32_count(), 0);
    }

    #[test]
    fn pack_u23_bits_never_encodes_nan_exponent() {
        for raw in [0_u32, 1, 42, 0x007f_ffff, 0x7f80_0001, u32::MAX] {
            let packed = pack_u23_bits(raw);
            assert!(packed.is_finite());
            let want = raw & 0x007f_ffff;
            assert_eq!(packed.to_bits(), want);
            assert_eq!(GlyphInstance::pack_band_offset(raw).to_bits(), want);
            assert_eq!(ImageQuadInstance::pack_flags(raw).to_bits(), want);
            assert_eq!(ImageQuadInstance::pack_texture_id(raw).to_bits(), want);
        }
    }

    #[test]
    fn project_screen_bounds_handles_negative_and_nan_viewport() {
        let world = Rect::new(10.0, 20.0, 100.0, 80.0);
        let cam = Camera::default();
        let neg = project_screen_bounds(world, cam, Vec2::new(-10.0, -5.0), 4.0);
        assert_eq!(
            (neg.min_x, neg.min_y, neg.max_x, neg.max_y),
            (0.0, 0.0, 0.0, 0.0)
        );
        let nan = project_screen_bounds(world, cam, Vec2::new(f64::NAN, 600.0), 4.0);
        assert!(nan.min_x.is_finite() && nan.min_y.is_finite());
        assert!(nan.min_x.abs() < 1e-6);
        assert!(nan.max_x.abs() < 1e-6);
        assert!(nan.max_y > 0.0);
    }
}
