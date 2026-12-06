use crate::fonts::FontRegistry;
use crate::layout_cache::{LayoutRuntime, PerFrameTextMemo};
pub use crate::pack_media::{ImageAssetDescriptor, ImageAssetKind};
use crate::pack_media::{MediaAssetStatus, finalize_image_assets_epoch, pack_prefetch_media};
use crate::pack_viewport::retained::{
    RetainedSceneState, collect_dynamic_excluded_nodes, collect_static_nodes,
};
use crate::pack_viewport::{
    FrameBuffers, PackEnv, pack_dynamic_viewport_frame, pack_static_viewport_frame,
};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::slug::SlugGlyphCache;
use crate::spatial::SpatialIndex;
use crate::state::{InlineEditState, InputModality, ToolMode, ToolState};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::NodeId;
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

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
/// Stride in `f32` elements for each unified z-ordered GPU draw command:
/// `[kind, start, count, opacity, min_x, min_y, max_x, max_y]`.
pub const DRAW_OP_FLOATS: usize = 8;

/// `draw_ops[i * 8]` tag for rounded-rect instances in `rect_floats[start..start+count]`.
pub const DRAW_OP_RECT: f32 = 0.0;
/// `draw_ops[i * 8]` tag for SDF ink/connector capsules in `ink_floats[start..start+count]`.
pub const DRAW_OP_INK: f32 = 1.0;
/// `draw_ops[i * 8]` tag for Slug GPU vector curve glyphs in `glyph_floats[start..start+count]`.
pub const DRAW_OP_GLYPH: f32 = 2.0;
/// `draw_ops[i * 8]` tag for textured image/PDF/snapshot quads in `image_quad_floats[start..start+count]`.
pub const DRAW_OP_IMAGE: f32 = 3.0;

pub(crate) const DIMMED_ERASE_OPACITY: f32 = 0.24;
const MAX_ISOLATED_PASSES: usize = 8;

/// Pack a 23-bit unsigned integer into an `f32` keeping exponent bits `0` (never NaN/Inf).
#[must_use]
pub const fn pack_u23_bits(value: u32) -> f32 {
    f32::from_bits(value & 0x007f_ffff)
}

/// Frozen 64-byte (`16 x f32`) GPU instance for `DRAW_OP_GLYPH` (Slug quadratic Bézier winding shader).
///
/// Shader transform convention (WGSL & MSL):
/// `world_rel = vec2(origin_rel_x, origin_rel_y) + vec2(m00 * em.x + m01 * em.y, m10 * em.x + m11 * em.y)`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlyphInstance {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub m00: f32,
    pub m01: f32,
    pub m10: f32,
    pub m11: f32,
    pub color_r: f32,
    pub color_g: f32,
    pub color_b: f32,
    pub color_a: f32,
    pub em_min_x: f32,
    pub em_min_y: f32,
    pub em_max_x: f32,
    pub em_max_y: f32,
    pub band_offset_bits: f32,
    pub band_meta_bits: f32,
}

impl GlyphInstance {
    /// Pack `(h_bands, v_bands, flags)` into `band_meta_bits` keeping exponent bits `< 0xFF` (never NaN).
    #[must_use]
    pub const fn pack_band_meta(h_bands: u8, v_bands: u8, flags: u8) -> f32 {
        let bits = (h_bands as u32) | ((v_bands as u32) << 8) | (((flags & 0x7f) as u32) << 16);
        f32::from_bits(bits)
    }

    /// Pack a 23-bit band header offset into `band_offset_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_band_offset(offset: u32) -> f32 {
        pack_u23_bits(offset)
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; GLYPH_FLOATS_PER_INSTANCE] {
        [
            self.origin_rel_x,
            self.origin_rel_y,
            self.m00,
            self.m01,
            self.m10,
            self.m11,
            self.color_r,
            self.color_g,
            self.color_b,
            self.color_a,
            self.em_min_x,
            self.em_min_y,
            self.em_max_x,
            self.em_max_y,
            self.band_offset_bits,
            self.band_meta_bits,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Frozen 32-byte (`8 x f32`, `2 x vec4<f32>`) quadratic Bézier curve in font em-space (`slug_curves`).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlugCurve {
    pub p0_x: f32,
    pub p0_y: f32,
    pub p1_x: f32,
    pub p1_y: f32,
    pub p2_x: f32,
    pub p2_y: f32,
    pub pad0: f32,
    pub pad1: f32,
}

impl SlugCurve {
    #[must_use]
    pub const fn new(p0: [f32; 2], p1: [f32; 2], p2: [f32; 2]) -> Self {
        Self {
            p0_x: p0[0],
            p0_y: p0[1],
            p1_x: p1[0],
            p1_y: p1[1],
            p2_x: p2[0],
            p2_y: p2[1],
            pad0: 0.0,
            pad1: 0.0,
        }
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; SLUG_FLOATS_PER_CURVE] {
        [
            self.p0_x, self.p0_y, self.p1_x, self.p1_y, self.p2_x, self.p2_y, self.pad0, self.pad1,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Frozen 8-byte (`2 x u32`) acceleration band header entry in `slug_bands`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlugBand {
    pub list_offset: u32,
    pub count: u32,
}

impl SlugBand {
    pub fn push_to(self, out: &mut Vec<u32>) {
        out.push(self.list_offset);
        out.push(self.count);
    }
}

/// Frozen 64-byte (`16 x f32`) GPU instance for `DRAW_OP_IMAGE` textured quads.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageQuadInstance {
    pub origin_rel_x: f32,
    pub origin_rel_y: f32,
    pub width: f32,
    pub height: f32,
    pub uv_min_x: f32,
    pub uv_min_y: f32,
    pub uv_max_x: f32,
    pub uv_max_y: f32,
    pub rotation_rad: f32,
    pub corner_radius: f32,
    pub flags_bits: f32,
    pub texture_id_bits: f32,
    pub tint_r: f32,
    pub tint_g: f32,
    pub tint_b: f32,
    pub tint_a: f32,
}

impl ImageQuadInstance {
    /// Pack 23-bit quad flags into `flags_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_flags(flags: u32) -> f32 {
        pack_u23_bits(flags)
    }

    /// Pack a 23-bit texture ID into `texture_id_bits` keeping exponent bits `0` (never NaN).
    #[must_use]
    pub const fn pack_texture_id(texture_id: u32) -> f32 {
        pack_u23_bits(texture_id)
    }

    #[must_use]
    pub const fn to_array(self) -> [f32; IMAGE_FLOATS_PER_QUAD] {
        [
            self.origin_rel_x,
            self.origin_rel_y,
            self.width,
            self.height,
            self.uv_min_x,
            self.uv_min_y,
            self.uv_max_x,
            self.uv_max_y,
            self.rotation_rad,
            self.corner_radius,
            self.flags_bits,
            self.texture_id_bits,
            self.tint_r,
            self.tint_g,
            self.tint_b,
            self.tint_a,
        ]
    }

    pub fn push_to(self, out: &mut Vec<f32>) {
        out.extend_from_slice(&self.to_array());
    }
}

/// Borrowed view over pre-allocated, aligned GPU instance & unified z-ordered draw-op buffers.
#[derive(Debug)]
pub struct GpuFrame<'a> {
    pub zoom: f32,
    pub anchor_offset_rel: [f32; 2],
    pub static_epoch: u64,
    pub static_rect_floats: usize,
    pub static_ink_floats: usize,
    pub static_glyph_floats: usize,
    pub static_image_quad_floats: usize,
    pub rect_floats: &'a [f32],
    pub ink_floats: &'a [f32],
    pub draw_ops: &'a [f32],
    pub overlay_draw_op_start: usize,
    pub glyph_floats: &'a [f32],
    pub slug_curves: &'a [f32],
    pub slug_bands: &'a [u32],
    pub slug_epoch: u64,
    pub image_quad_floats: &'a [f32],
    pub image_assets: &'a [ImageAssetDescriptor],
    pub image_assets_epoch: u64,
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

    #[must_use]
    pub fn glyph_count(&self) -> usize {
        self.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE
    }

    #[must_use]
    pub fn slug_curve_count(&self) -> usize {
        self.slug_curves.len() / SLUG_FLOATS_PER_CURVE
    }

    #[must_use]
    pub fn slug_band_u32_count(&self) -> usize {
        self.slug_bands.len()
    }

    #[must_use]
    pub fn image_quad_count(&self) -> usize {
        self.image_quad_floats.len() / IMAGE_FLOATS_PER_QUAD
    }
}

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
    pub(crate) retained: RetainedSceneState,
    last_image_assets_hash: u64,
    image_assets_epoch: u64,
    text_memo_backing: HashMap<String, std::sync::Arc<str>>,
    pub(crate) spatial_index: SpatialIndex,
    visible_ranks_scratch: Vec<u32>,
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

    fn build_static_prefix<T: TextCrdt>(
        &mut self,
        input: &mut FrameInput<'_, T>,
        scene: &EffectiveScene<'_>,
        memo_text: &PerFrameTextMemo<'_, T>,
        ctx: (
            crate::pack_viewport::retained::StaticSceneKey,
            Rect,
            Vec2,
            f64,
        ),
    ) {
        let (next_key, view_world, viewport, zoom) = ctx;
        self.clear_per_frame_buffers();
        self.retained
            .begin_rebuild(next_key, view_world, input.camera.origin);
        let padded = self.retained.padded_world();
        self.spatial_index
            .query_visible_ranks(padded, &[], &mut self.visible_ranks_scratch);
        let (static_visible, offscreen_media) = collect_static_nodes(
            &self.spatial_index,
            &self.visible_ranks_scratch,
            self.retained.excluded_ids(),
            scene,
            (memo_text, input.doc, padded, zoom),
        );
        let pack_cam = Camera {
            origin: self.retained.scene_anchor(),
            zoom,
        };
        let env = pack_env_from_input(input, scene, memo_text, (pack_cam, viewport));
        let static_iso = pack_static_viewport_frame(
            &static_visible,
            &env,
            &mut self.slug,
            input.slug_cache,
            &mut self.bufs,
        );
        pack_prefetch_media(&offscreen_media, pack_cam, input.dpr, &mut self.bufs);
        self.retained
            .finish_rebuild(&mut self.bufs, static_iso, &static_visible);
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU uniforms f32")]
    pub fn build<T: TextCrdt>(&mut self, input: &mut FrameInput<'_, T>) -> GpuFrame<'_> {
        let viewport = sanitize_viewport(input.viewport);
        let zoom = Camera::clamped_zoom(input.camera.zoom);
        let view_world = Rect::new(
            input.camera.origin.x,
            input.camera.origin.y,
            (viewport.x / zoom).max(0.0),
            (viewport.y / zoom).max(0.0),
        );
        self.spatial_index.sync(input.doc);
        self.bufs.ink_cache.sync_doc(input.doc);
        self.bufs.image_dedup.sync_doc(input.doc);
        let next_key = self.retained.prepare_key(input, self.slug.epoch, zoom);
        let reuse_static = self
            .retained
            .can_reuse(&next_key, view_world, input.camera.origin);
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

        if reuse_static {
            let prefix = self.retained.prefix();
            self.bufs.rollback_to_static(&prefix);
        } else {
            self.build_static_prefix(
                input,
                &scene,
                &memo_text,
                (next_key, view_world, viewport, zoom),
            );
        }

        let pack_cam = Camera {
            origin: self.retained.scene_anchor(),
            zoom,
        };
        let env = pack_env_from_input(input, &scene, &memo_text, (pack_cam, viewport));
        let excluded_visible = collect_dynamic_excluded_nodes(
            self.retained.excluded_ordered(),
            &scene,
            &memo_text,
            (view_world, zoom),
        );
        let widget_visible = self.retained.collect_dynamic_widget_nodes(input.doc);
        let prefix = self.retained.prefix();
        pack_dynamic_viewport_frame(
            &excluded_visible,
            &widget_visible,
            &env,
            (&mut self.slug, input.slug_cache, &mut self.bufs),
            prefix.isolated_passes,
        );
        self.text_memo_backing = memo_text.into_backing();
        if !reuse_static || self.bufs.image_assets.len() != prefix.image_assets {
            finalize_image_assets_epoch(
                &self.bufs.image_assets,
                &mut self.last_image_assets_hash,
                &mut self.image_assets_epoch,
            );
        }

        GpuFrame {
            zoom: zoom as f32,
            anchor_offset_rel: self.retained.anchor_offset_rel(input.camera.origin),
            static_epoch: self.retained.static_epoch(),
            static_rect_floats: prefix.rect_floats,
            static_ink_floats: prefix.ink_floats,
            static_glyph_floats: prefix.glyph_floats,
            static_image_quad_floats: prefix.image_quad_floats,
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

fn pack_env_from_input<'a, T: TextCrdt>(
    input: &FrameInput<'a, T>,
    scene: &'a EffectiveScene<'a>,
    memo_text: &'a PerFrameTextMemo<'a, T>,
    view: (Camera, Vec2),
) -> PackEnv<'a, PerFrameTextMemo<'a, T>> {
    let (pack_cam, viewport) = view;
    let editing_id = match input.tool {
        ToolState::EditingText { node_id, .. } => Some(node_id),
        _ => None,
    };
    PackEnv {
        scene,
        text: memo_text,
        tool: input.tool,
        peers: input.peers,
        camera: pack_cam,
        view_camera: input.camera,
        viewport,
        dpr: input.dpr,
        active_color: input.active_color,
        is_dark: input.is_dark,
        fonts: input.fonts,
        media_statuses: input.media_statuses,
        paused_widgets: input.paused_widgets,
        selection: input.selection,
        hovered_node: input.hovered_node,
        hover_screen: input.hover_screen,
        tool_mode: input.tool_mode,
        input_modality: input.input_modality,
        editing_id,
        inline_edit: input.inline_edit,
        html_in_canvas_enabled: input.html_in_canvas_enabled,
    }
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

    #[must_use]
    pub fn anchor_offset_rel(&self, camera_origin: Vec2) -> [f32; 2] {
        self.retained.anchor_offset_rel(camera_origin)
    }

    #[must_use]
    pub const fn static_epoch(&self) -> u64 {
        self.retained.static_epoch()
    }

    #[must_use]
    pub const fn static_rect_floats(&self) -> usize {
        self.retained.prefix().rect_floats
    }

    #[must_use]
    pub const fn static_ink_floats(&self) -> usize {
        self.retained.prefix().ink_floats
    }

    #[must_use]
    pub const fn static_glyph_floats(&self) -> usize {
        self.retained.prefix().glyph_floats
    }

    #[must_use]
    pub const fn static_image_quad_floats(&self) -> usize {
        self.retained.prefix().image_quad_floats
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

#[expect(clippy::cast_possible_truncation, reason = "bounded anchor rel f32")]
fn finite_f32(value: f64) -> f32 {
    if value.is_finite() {
        value.clamp(f64::from(f32::MIN), f64::from(f32::MAX)) as f32
    } else {
        0.0
    }
}

/// Pack world bounds padded by `pad_world` into anchor-relative `f32` coordinates so translucent
/// `draw_ops[4..8]` remain invariant across pans while the static scene is retained.
pub(crate) fn pack_anchor_bounds(world: Rect, pack_camera: Camera, pad_world: f64) -> ScreenRect {
    let pad = if pad_world.is_finite() {
        pad_world.max(0.0)
    } else {
        0.0
    };
    let min_x = finite_f32(world.x - pad - pack_camera.origin.x);
    let min_y = finite_f32(world.y - pad - pack_camera.origin.y);
    let max_x = finite_f32(world.x + world.width.max(0.0) + pad - pack_camera.origin.x).max(min_x);
    let max_y = finite_f32(world.y + world.height.max(0.0) + pad - pack_camera.origin.y).max(min_y);
    ScreenRect {
        min_x,
        min_y,
        max_x,
        max_y,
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
    fn pack_anchor_bounds_handles_non_finite_and_preserves_order() {
        let world = Rect::new(10.0, 20.0, 100.0, 80.0);
        let cam = Camera {
            origin: Vec2::new(5.0, 10.0),
            zoom: 1.0,
        };
        let b = pack_anchor_bounds(world, cam, 4.0);
        assert_eq!(
            (b.min_x, b.min_y, b.max_x, b.max_y),
            (1.0, 6.0, 109.0, 94.0)
        );
        let nan = pack_anchor_bounds(Rect::new(f64::NAN, 20.0, 100.0, 80.0), cam, f64::NAN);
        assert!(nan.min_x.is_finite() && nan.min_y.is_finite());
        assert!(nan.max_x >= nan.min_x && nan.max_y >= nan.min_y);
    }
}
