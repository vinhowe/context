//! Full Figma viewport frame packing into unified `DRAW_OP_RECT`, `DRAW_OP_INK`, and `DRAW_OP_GLYPH`
//! GPU command buffers (`<= 2.0ms` budget via `InlineTextCache` & `FontCharmapCache`).

use crate::connector::{connector_midpoint, route_connector_in_scene};
use crate::fonts::FontRegistry;
use crate::frame::{
    DRAW_OP_FLOATS, DRAW_OP_GLYPH, FrameScratch, GLYPH_FLOATS_PER_INSTANCE, GlyphInstance,
    INK_FLOATS_PER_SEGMENT, ImageAssetDescriptor, RectOpSpec, ScreenRect, emit_capsule,
    pack_connector_route, pack_creating_connector, pack_ink_node, pack_remote_draft,
    pack_wet_slice, project_screen_bounds, push_ink_op, push_rect_op, push_rect_op_with_mode,
    safe_linear_srgb, surface_oklch,
};
use crate::geometry::node_local_to_world;
use crate::inspect::connector_label_pill_screen_size;
use crate::pack_media::{
    ImageAssetDedup, MediaAssetStatus, is_safe_raster_snapshot_url, pack_media_node,
    pack_widget_html, pack_widget_snapshot,
};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::select::{
    FrameSelectionChrome, ScreenBox, SelectionChromeInput, project_frame_selection_chrome,
};
use crate::slug::{CachedSlugGlyph, SlugGlyphCache, SlugGlyphKey, coords_hash};
use crate::spatial::InkTessCache;
use crate::state::{InputModality, ToolMode, ToolState};
use canvas_layout::{
    CardLayout, FontBlobMap, RunKind, baseline_from_top_for_font, needed_scripts_in_parley_layout,
    optical_font_size, strip_ttf_suffix, voice_family_name, voice_font_override,
};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, CardStyle, Node, NodeId, NodeKind, TextFont};
use canvas_sync::TextCrdt;
use core::hash::{BuildHasherDefault, Hasher};
use parley::fontique::{Blob, Collection, CollectionOptions, SourceCache};
use parley::{
    FontContext, FontFamily, FontFamilyName, FontStyle, FontWeight, LayoutContext, LineHeight,
    PositionedLayoutItem, StyleProperty,
};
use ratex_font::FontId;
use ratex_types::path_command::PathCommand;
use skrifa::{FontRef, MetadataProvider};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap};
use std::fmt;
use std::sync::Arc;

#[derive(Default)]
pub(crate) struct FxHasher(u64);

impl Hasher for FxHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ u64::from(b)).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
    }

    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn write_u32(&mut self, i: u32) {
        self.write_u64(u64::from(i));
    }

    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64);
    }
}

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;

pub(crate) struct VisibleNode<'a> {
    pub node: &'a Node,
    pub card_layout: Option<(Arc<CardLayout>, Rect)>,
}

/// Fast `FxHash`-backed per-`FrameScratch` mirror of `SlugGlyphCache` eliminating `BTreeMap` &
/// `FontId::parse` overhead on warm pan/zoom frames.
#[derive(Debug, Default)]
pub(crate) struct FastGlyphCache {
    last_font_gen: u64,
    last_slug_epoch: u64,
    last_slug_len: usize,
    font_glyphs: FastMap<SlugGlyphKey, CachedSlugGlyph>,
    math_glyphs: FastMap<(u64, char), CachedSlugGlyph>,
    math_paths: FastMap<u64, CachedSlugGlyph>,
}

impl FastGlyphCache {
    fn sync(&mut self, font_gen: u64, slug_epoch: u64, slug_len: usize) {
        if self.last_font_gen != font_gen
            || self.last_slug_epoch != slug_epoch
            || slug_len < self.last_slug_len
        {
            self.font_glyphs.clear();
            self.math_glyphs.clear();
            self.math_paths.clear();
            self.last_font_gen = font_gen;
            self.last_slug_epoch = slug_epoch;
        }
        self.last_slug_len = slug_len;
    }
}

const UNIT_SHAPE_PX: f64 = 16.0;
const INLINE_CACHE_CAPACITY: usize = 256;
const PEER_DART_PATH_HASH: u64 = 0x5045_4552_4441_5254;

#[derive(Debug, Clone)]
struct CanonicalGlyph {
    blob_id: u64,
    font_index: u32,
    normalized_coords: Vec<i16>,
    glyph_id: u32,
    x_per_px: f32,
    y_offset_per_px: f32,
    font_size_per_px: f32,
    advance_per_px: f32,
}

#[derive(Debug, Clone)]
struct CachedInlineLine {
    width_per_px: f64,
    glyphs: Vec<CanonicalGlyph>,
    blobs: FontBlobMap,
    needed_scripts: u32,
    last_used: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum InlineRole {
    SansMedium,
    SansRegular,
    MonoRegular,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct InlineKey {
    text_hash: u64,
    role: InlineRole,
    voice_fingerprint: u64,
}

/// Canonical-size `parley` inline label shaper & LRU cache (zero re-shaping on pan/zoom).
pub(crate) struct InlineTextCache {
    font_cx: FontContext,
    layout_cx: LayoutContext<u32>,
    last_font_gen: u64,
    voice_fingerprint: u64,
    extra_fallback_families: Vec<String>,
    entries: FastMap<InlineKey, (String, Arc<CachedInlineLine>)>,
    ellipsis_sans_med: Option<Arc<CachedInlineLine>>,
    ellipsis_sans_reg: Option<Arc<CachedInlineLine>>,
    ellipsis_mono_reg: Option<Arc<CachedInlineLine>>,
    clock: u64,
}

impl Default for InlineTextCache {
    fn default() -> Self {
        Self {
            font_cx: empty_font_context(),
            layout_cx: LayoutContext::new(),
            last_font_gen: u64::MAX,
            voice_fingerprint: 0,
            extra_fallback_families: Vec::new(),
            entries: FastMap::default(),
            ellipsis_sans_med: None,
            ellipsis_sans_reg: None,
            ellipsis_mono_reg: None,
            clock: 0,
        }
    }
}

impl fmt::Debug for InlineTextCache {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("InlineTextCache")
            .field("last_font_gen", &self.last_font_gen)
            .field("entries", &self.entries.len())
            .finish_non_exhaustive()
    }
}

fn empty_font_context() -> FontContext {
    FontContext {
        collection: Collection::new(CollectionOptions {
            shared: false,
            system_fonts: false,
        }),
        source_cache: SourceCache::default(),
    }
}

impl InlineTextCache {
    fn sync_fonts(&mut self, fonts: &FontRegistry) {
        let font_gen = fonts.generation();
        if self.last_font_gen == font_gen {
            return;
        }
        self.last_font_gen = font_gen;
        let fp = compute_voice_fingerprint(fonts);
        if fp == self.voice_fingerprint {
            return;
        }
        self.voice_fingerprint = fp;
        self.entries.clear();
        self.ellipsis_sans_med = None;
        self.ellipsis_sans_reg = None;
        self.ellipsis_mono_reg = None;
        self.extra_fallback_families.clear();
        self.font_cx.collection.clear();
        self.font_cx.source_cache = SourceCache::default();
        for (key, blob) in fonts.iter_voice_blobs() {
            let info = voice_font_override(strip_ttf_suffix(key));
            if info.is_none() {
                canvas_layout::register_fallback_blob_into(
                    &mut self.font_cx.collection,
                    &mut self.extra_fallback_families,
                    key,
                    blob,
                );
            } else {
                let _ = self.font_cx.collection.register_fonts(blob, info);
            }
        }
        for (path, blob) in canvas_layout::native_fallback_blobs() {
            canvas_layout::register_fallback_blob_into(
                &mut self.font_cx.collection,
                &mut self.extra_fallback_families,
                path,
                blob.clone(),
            );
        }
    }

    fn get_or_shape(
        &mut self,
        text: &str,
        role: InlineRole,
        fonts: &FontRegistry,
    ) -> Option<Arc<CachedInlineLine>> {
        if text.is_empty() {
            return None;
        }
        self.sync_fonts(fonts);
        let key = InlineKey {
            text_hash: fnv1a_bytes(text.as_bytes()),
            role,
            voice_fingerprint: self.voice_fingerprint,
        };
        self.clock = self.clock.saturating_add(1);
        let tick = self.clock;
        if let Some((cached_text, line)) = self.entries.get_mut(&key)
            && cached_text == text
        {
            return Some(Arc::clone(line));
        }
        let mut shaped = self.shape_canonical(text, role)?;
        shaped.last_used = tick;
        if !self.entries.contains_key(&key) && self.entries.len() >= INLINE_CACHE_CAPACITY {
            self.evict_lru();
        }
        let arc = Arc::new(shaped);
        self.entries
            .insert(key, (text.to_owned(), Arc::clone(&arc)));
        Some(arc)
    }

    fn ellipsis(
        &mut self,
        role: InlineRole,
        fonts: &FontRegistry,
    ) -> Option<Arc<CachedInlineLine>> {
        self.sync_fonts(fonts);
        let slot = match role {
            InlineRole::SansMedium => &self.ellipsis_sans_med,
            InlineRole::SansRegular => &self.ellipsis_sans_reg,
            InlineRole::MonoRegular => &self.ellipsis_mono_reg,
        };
        if let Some(hit) = slot {
            return Some(Arc::clone(hit));
        }
        let arc = Arc::new(self.shape_canonical("...", role)?);
        match role {
            InlineRole::SansMedium => self.ellipsis_sans_med = Some(Arc::clone(&arc)),
            InlineRole::SansRegular => self.ellipsis_sans_reg = Some(Arc::clone(&arc)),
            InlineRole::MonoRegular => self.ellipsis_mono_reg = Some(Arc::clone(&arc)),
        }
        Some(arc)
    }

    fn evict_lru(&mut self) {
        let oldest = self
            .entries
            .iter()
            .min_by_key(|(_, (_, v))| v.last_used)
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest {
            self.entries.remove(&k);
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn shape_canonical(&mut self, text: &str, role: InlineRole) -> Option<CachedInlineLine> {
        let (voice, weight) = match role {
            InlineRole::SansMedium => (TextFont::Sans, FontWeight::MEDIUM),
            InlineRole::SansRegular => (TextFont::Sans, FontWeight::NORMAL),
            InlineRole::MonoRegular => (TextFont::Mono, FontWeight::NORMAL),
        };
        let family = voice_family_name(voice);
        self.font_cx.collection.family_id(family)?;
        let opt_px = optical_font_size(voice, UNIT_SHAPE_PX) as f32;
        let family_prop = inline_font_family(family, &self.extra_fallback_families);
        let mut builder = self
            .layout_cx
            .ranged_builder(&mut self.font_cx, text, 1.0, false);
        builder.push_default(StyleProperty::FontFamily(family_prop));
        builder.push_default(StyleProperty::FontSize(opt_px));
        builder.push_default(StyleProperty::FontWeight(weight));
        builder.push_default(StyleProperty::FontStyle(FontStyle::Normal));
        builder.push_default(StyleProperty::LineHeight(LineHeight::Absolute(
            (UNIT_SHAPE_PX * 1.4) as f32,
        )));
        let mut layout = builder.build(text);
        layout.break_all_lines(None);
        let line = layout.lines().next()?;
        let (glyphs, blobs) = extract_canonical_glyphs(&line);
        let needed_scripts = needed_scripts_in_parley_layout(text, &layout);
        Some(CachedInlineLine {
            width_per_px: f64::from(layout.width()) / UNIT_SHAPE_PX,
            glyphs,
            blobs,
            needed_scripts,
            last_used: 0,
        })
    }
}

fn inline_font_family<'a>(primary: &'a str, extra_fallbacks: &[String]) -> FontFamily<'a> {
    if extra_fallbacks.is_empty() {
        return FontFamily::named(primary);
    }
    let mut list = Vec::with_capacity(1 + extra_fallbacks.len());
    list.push(FontFamilyName::Named(Cow::Owned(primary.to_owned())));
    for name in extra_fallbacks {
        list.push(FontFamilyName::Named(Cow::Owned(name.clone())));
    }
    FontFamily::List(Cow::Owned(list))
}

#[allow(clippy::cast_possible_truncation)]
fn extract_canonical_glyphs(line: &parley::Line<'_, u32>) -> (Vec<CanonicalGlyph>, FontBlobMap) {
    let baseline = line.metrics().baseline;
    let inv_unit = 1.0 / UNIT_SHAPE_PX as f32;
    let mut glyphs = Vec::new();
    let mut blobs = FontBlobMap::default();
    for item in line.items() {
        let PositionedLayoutItem::GlyphRun(gr) = item else {
            continue;
        };
        let run = gr.run();
        let font_data = run.font();
        blobs.insert(&font_data.data);
        let coords: Vec<i16> = run
            .normalized_coords()
            .iter()
            .map(|c| c.to_bits())
            .collect();
        let fsize = run.font_size();
        for g in gr.positioned_glyphs() {
            glyphs.push(CanonicalGlyph {
                blob_id: font_data.data.id(),
                font_index: font_data.index,
                normalized_coords: coords.clone(),
                glyph_id: g.id,
                x_per_px: g.x * inv_unit,
                y_offset_per_px: (g.y - baseline) * inv_unit,
                font_size_per_px: fsize * inv_unit,
                advance_per_px: g.advance * inv_unit,
            });
        }
    }
    (glyphs, blobs)
}

/// Per-blob character-to-glyph-ID cache cleared on `font_generation` change.
#[derive(Debug, Default)]
pub(crate) struct FontCharmapCache {
    last_font_gen: u64,
    entries: FastMap<(u64, char), u32>,
}

impl FontCharmapCache {
    fn resolve(&mut self, blob: &Blob<u8>, ch: char, font_gen: u64) -> Option<u32> {
        if self.last_font_gen != font_gen {
            self.entries.clear();
            self.last_font_gen = font_gen;
        }
        let key = (blob.id(), ch);
        if let Some(&gid) = self.entries.get(&key) {
            return (gid != 0).then_some(gid);
        }
        let gid = FontRef::from_index(blob.data(), 0)
            .ok()
            .and_then(|f| f.charmap().map(ch))
            .map_or(0, skrifa::GlyphId::to_u32);
        self.entries.insert(key, gid);
        (gid != 0).then_some(gid)
    }
}

/// Mutable GPU buffer staging moved out of `FrameScratch` during `build`.
pub(crate) struct FrameBuffers {
    pub rect_floats: Vec<f32>,
    pub ink_floats: Vec<f32>,
    pub draw_ops: Vec<f32>,
    pub overlay_draw_op_start: Option<usize>,
    pub glyph_floats: Vec<f32>,
    pub image_quad_floats: Vec<f32>,
    pub image_assets: Vec<ImageAssetDescriptor>,
    pub image_dedup: ImageAssetDedup,
    pub remote_ink_scratch: Vec<canvas_schema::InkPointDelta>,
    pub inline_cache: InlineTextCache,
    pub charmap_cache: FontCharmapCache,
    pub fast_glyph_cache: FastGlyphCache,
    pub ink_cache: InkTessCache,
    pub needed_fallback_scripts: u32,
}

pub(crate) struct PackEnv<'a, T: TextCrdt> {
    pub scene: &'a EffectiveScene<'a>,
    pub text: &'a T,
    pub tool: &'a ToolState,
    pub peers: &'a PeerTracker,
    pub camera: Camera,
    pub viewport: Vec2,
    pub dpr: f64,
    pub active_color: Oklch,
    pub is_dark: bool,
    pub fonts: &'a FontRegistry,
    pub media_statuses: &'a HashMap<(String, Option<u32>), MediaAssetStatus>,
    pub selection: &'a BTreeSet<NodeId>,
    pub hovered_node: Option<&'a NodeId>,
    pub hover_screen: Option<Vec2>,
    pub tool_mode: ToolMode,
    pub input_modality: InputModality,
    pub editing_id: Option<&'a NodeId>,
    pub editing_section: Option<&'a NodeId>,
    pub editing_connector: Option<&'a NodeId>,
    pub html_in_canvas_enabled: bool,
}

pub(crate) struct InlineLabelSpec<'a> {
    pub text: &'a str,
    pub origin: Vec2,
    pub rot: f64,
    pub font_world: f64,
    pub max_width_world: Option<f64>,
    pub color: LinearRgb,
}

pub(crate) fn emit_centered_inline_label<T: TextCrdt>(
    env: &PackEnv<'_, T>,
    scratch: &mut FrameScratch,
    slug_cache: &mut SlugGlyphCache,
    bufs: &mut FrameBuffers,
    spec: &InlineLabelSpec<'_>,
) {
    let mut packer = ViewportPacker {
        env,
        scratch,
        slug_cache,
        bufs,
        isolated_passes: 0,
    };
    packer.emit_inline_text(&InlineDraw {
        text: spec.text,
        role: InlineRole::SansMedium,
        origin: spec.origin,
        rot: spec.rot,
        font_world: spec.font_world,
        max_width_world: spec.max_width_world,
        center_x: true,
        color: spec.color,
    });
}

struct InlineDraw<'a> {
    text: &'a str,
    role: InlineRole,
    origin: Vec2,
    rot: f64,
    font_world: f64,
    max_width_world: Option<f64>,
    center_x: bool,
    color: LinearRgb,
}

struct WidgetPayload<'a> {
    bundle_id: &'a str,
    html: Option<&'a str>,
    state_json: &'a str,
    title: Option<&'a str>,
    snapshot_data_url: Option<&'a str>,
    summary: Option<&'a str>,
    error_message: Option<&'a str>,
}

struct ViewportPacker<'a, T: TextCrdt> {
    env: &'a PackEnv<'a, T>,
    scratch: &'a mut FrameScratch,
    slug_cache: &'a mut SlugGlyphCache,
    bufs: &'a mut FrameBuffers,
    isolated_passes: usize,
}

/// Pack the entire Figma-grade viewport frame in exact z-order.
pub(crate) fn pack_viewport_frame<T: TextCrdt>(
    visible: &[VisibleNode<'_>],
    env: &PackEnv<'_, T>,
    scratch: &mut FrameScratch,
    slug_cache: &mut SlugGlyphCache,
    bufs: &mut FrameBuffers,
) {
    bufs.fast_glyph_cache.sync(
        env.fonts.generation(),
        scratch.slug_epoch(),
        slug_cache.len(),
    );
    let mut packer = ViewportPacker {
        env,
        scratch,
        slug_cache,
        bufs,
        isolated_passes: 0,
    };
    packer.pack_all(visible);
    packer.bufs.fast_glyph_cache.last_slug_len = packer.slug_cache.len();
}

impl<T: TextCrdt> ViewportPacker<'_, T> {
    fn pack_all(&mut self, visible: &[VisibleNode<'_>]) {
        for vn in visible {
            if matches!(vn.node.kind, NodeKind::Section { .. }) {
                self.pack_section_surface(vn.node);
            }
        }
        for vn in visible {
            if matches!(vn.node.kind, NodeKind::Section { .. }) {
                self.pack_section_header_pill(vn.node);
            }
        }
        for vn in visible {
            if !matches!(vn.node.kind, NodeKind::Section { .. }) {
                self.pack_content_node(vn);
            }
        }
        self.pack_ephemeral_and_wet();
        let chrome = project_frame_selection_chrome(&SelectionChromeInput {
            scene: self.env.scene,
            text: self.env.text,
            tool: self.env.tool,
            tool_mode: self.env.tool_mode,
            input_modality: self.env.input_modality,
            camera: self.env.camera,
            selection: self.env.selection,
            hovered_node: self.env.hovered_node,
            hover_screen: self.env.hover_screen,
        });
        self.pack_selection_chrome(&chrome);
        self.pack_peer_cursors();
    }

    fn pack_section_surface(&mut self, node: &Node) {
        let NodeKind::Section { fill, .. } = &node.kind else {
            return;
        };
        let raw_bounds = self.env.scene.node_bounds_raw(node);
        let tinted = Oklch::new(fill.l, fill.c, fill.h, fill.a.clamp(0.06, 0.28));
        push_rect_op(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            raw_bounds,
            0.0,
            tinted,
            14.0,
            1.5,
            self.env.camera,
        );
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_section_header_pill(&mut self, node: &Node) {
        if self.env.editing_section == Some(&node.id) {
            return;
        }
        let NodeKind::Section { title, fill } = &node.kind else {
            return;
        };
        let hdr = self.env.scene.section_header_rect(node);
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let (pill_fill, pill_border) = section_pill_colors(
            *fill,
            self.env.is_dark,
            self.env.selection.contains(&node.id),
        );
        self.emit_filled_bordered_rect(
            hdr,
            0.0,
            (pill_fill, pill_border),
            ((6.0 / zoom) as f32, (1.0 / zoom) as f32),
        );

        let max_w = (hdr.width - 16.0 / zoom).max(0.0);
        if hdr.height * zoom < 8.0 || max_w <= 1.0 / zoom {
            return;
        }
        let font_world = (12.0 * zoom).max(10.0) / zoom;
        let baseline_y = hdr.y
            + (hdr.height - font_world) * 0.5
            + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
        self.emit_inline_text(&InlineDraw {
            text: title,
            role: InlineRole::SansMedium,
            origin: Vec2::new(hdr.x + 8.0 / zoom, baseline_y),
            rot: 0.0,
            font_world,
            max_width_world: Some(max_w),
            center_x: false,
            color: safe_linear_srgb(foreground_oklch(self.env.is_dark)),
        });
    }

    fn pack_content_node(&mut self, vn: &VisibleNode<'_>) {
        let node = vn.node;
        let raw_bounds = self.env.scene.node_bounds_raw(node);
        let rot = self.env.scene.node_rotation(node);
        match &node.kind {
            NodeKind::Card { style, .. } => {
                if self.env.editing_id != Some(&node.id)
                    && let Some((layout, eff)) = &vn.card_layout
                {
                    self.pack_card_node((*eff, rot), layout, *style);
                }
            }
            NodeKind::Ink(stroke) => pack_ink_node(
                node,
                stroke,
                self.env.scene,
                (self.env.camera, self.env.viewport),
                (self.bufs, &mut self.isolated_passes),
            ),
            NodeKind::Connector {
                color,
                width,
                start_cap,
                end_cap,
                label,
                ..
            } => {
                self.pack_connector_node(
                    node,
                    (*color, *width, *start_cap, *end_cap),
                    label.as_deref(),
                );
            }
            NodeKind::Media { source, is_locked } => {
                pack_media_node(
                    node,
                    (raw_bounds, rot),
                    (source, *is_locked),
                    self.env,
                    (self.scratch, self.slug_cache, self.bufs),
                );
            }
            NodeKind::Widget {
                bundle_id,
                html,
                state_json,
                title,
                snapshot_data_url,
                summary,
                error_message,
                ..
            } => {
                self.pack_widget_node(
                    node,
                    (raw_bounds, rot),
                    &WidgetPayload {
                        bundle_id,
                        html: html.as_deref(),
                        state_json,
                        title: title.as_deref(),
                        snapshot_data_url: snapshot_data_url.as_deref(),
                        summary: summary.as_deref(),
                        error_message: error_message.as_deref(),
                    },
                );
            }
            NodeKind::Section { .. } | NodeKind::Group => {}
        }
    }

    fn pack_connector_node(
        &mut self,
        node: &Node,
        style: (
            Oklch,
            f32,
            canvas_schema::ConnectorCap,
            canvas_schema::ConnectorCap,
        ),
        label: Option<&str>,
    ) {
        let Some(route) = route_connector_in_scene(self.env.scene, self.env.text, node) else {
            return;
        };
        pack_connector_route(
            &route,
            style,
            (self.env.camera, self.env.viewport),
            self.bufs,
            &mut self.isolated_passes,
        );
        if let Some(lbl) = label
            && !lbl.is_empty()
            && self.env.editing_connector != Some(&node.id)
        {
            self.pack_connector_label_pill(node, connector_midpoint(&route), lbl);
        }
    }

    fn pack_card_node(&mut self, pose: (Rect, f64), layout: &CardLayout, style: CardStyle) {
        self.bufs.needed_fallback_scripts |= layout.needed_fallback_scripts;
        let (eff, rot) = pose;
        if style.chrome == CardChrome::Card {
            push_rect_op(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                eff,
                rot,
                surface_oklch(self.env.is_dark),
                12.0,
                1.0,
                self.env.camera,
            );
        }
        self.pack_card_decorations(eff, rot, layout);
        self.pack_card_glyphs(eff, rot, style, layout);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_card_decorations(&mut self, eff: Rect, rot: f64, layout: &CardLayout) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let fg_lin = safe_linear_srgb(fg);
        let muted = muted_oklch(self.env.is_dark);
        let muted_pill = safe_linear_srgb(Oklch::new(muted.l, muted.c, muted.h, 0.90));
        let dest = destructive_oklch(self.env.is_dark);
        let err_fill = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.10));
        let err_border = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.40));
        let bw = (1.0 / zoom) as f32;

        for pill in &layout.pills {
            if pill.is_error {
                self.emit_card_sub_rect((eff, rot), pill.rect, (err_fill, 4.0, 0.0, 0.0));
                self.emit_card_sub_rect((eff, rot), pill.rect, (err_border, 4.0, bw, 1.0));
            } else {
                self.emit_card_sub_rect((eff, rot), pill.rect, (muted_pill, 4.0, 0.0, 0.0));
            }
        }
        for mr in &layout.math_rects {
            let color = mr.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let local = Rect::new(mr.x, mr.y, mr.width, mr.height);
            self.emit_card_sub_rect((eff, rot), local, (color, 0.0, 0.0, 0.0));
        }
        let rule_col = safe_linear_srgb(Oklch::new(fg.l, 0.0, 0.0, 0.80));
        let min_rule_h = 1.0 / zoom;
        for rule in &layout.rules {
            let local = Rect::new(rule.x, rule.y, rule.width, rule.thickness.max(min_rule_h));
            self.emit_card_sub_rect((eff, rot), local, (rule_col, 0.0, 0.0, 0.0));
        }
        self.pack_math_strokes(eff, rot, layout, fg_lin);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_math_strokes(&mut self, eff: Rect, rot: f64, layout: &CardLayout, fg_lin: LinearRgb) {
        if layout.math_strokes.is_empty() {
            return;
        }
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let start_seg = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        let min_r = (0.5 / zoom) as f32;
        for st in &layout.math_strokes {
            let color = st.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p0 = node_local_to_world(Vec2::new(st.x0, st.y0), eff, rot);
            let p1 = node_local_to_world(Vec2::new(st.x1, st.y1), eff, rot);
            emit_capsule(
                (p0, p1),
                color,
                (st.stroke_width * 0.5).max(min_r),
                self.env.camera,
                &mut self.bufs.ink_floats,
            );
        }
        let seg_count = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = project_screen_bounds(eff, self.env.camera, self.env.viewport, 4.0);
        push_ink_op(
            &mut self.bufs.draw_ops,
            (start_seg, seg_count),
            1.0,
            bounds,
            &mut self.isolated_passes,
        );
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_card_glyphs(&mut self, eff: Rect, rot: f64, style: CardStyle, layout: &CardLayout) {
        let fg_lin = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let text_lin = style.text_color.map_or(fg_lin, safe_linear_srgb);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let is_axis_aligned = rot.abs() < 1e-6;
        let (s_rot, c_rot) = if is_axis_aligned {
            (0.0_f32, 1.0_f32)
        } else {
            (rot as f32).sin_cos()
        };

        for sg in &layout.shaped_glyphs {
            let Some(cached) = self.resolve_font_glyph(
                (sg.blob_id, sg.font_index, sg.glyph_id),
                &sg.normalized_coords,
                Some(&layout.glyph_blobs),
            ) else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let color = if sg.kind == RunKind::MathFallback {
                dest_lin
            } else {
                text_lin
            };
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (sg.x, sg.y));
            self.emit_slug_glyph((p_world, sg.font_size, (c_rot, s_rot)), color, cached);
        }

        self.pack_card_math_glyphs((eff, rot), layout, (c_rot, s_rot), fg_lin);
        self.pack_card_math_paths((eff, rot), layout, (c_rot, s_rot), fg_lin);
    }

    fn pack_card_math_glyphs(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot) = pose;
        let is_axis_aligned = rot.abs() < 1e-6;
        let font_gen = self.env.fonts.generation();
        for mg in &layout.math_glyphs {
            let stripped = mg.font_name.strip_prefix("KaTeX_").unwrap_or(&mg.font_name);
            let mkey = (fnv1a_bytes(stripped.as_bytes()), mg.mapped_char);
            let cached = if let Some(&hit) = self.bufs.fast_glyph_cache.math_glyphs.get(&mkey) {
                hit
            } else {
                let Some(fid) = FontId::parse(stripped) else {
                    continue;
                };
                let Some(blob) = self.env.fonts.math_font(fid) else {
                    continue;
                };
                let Some(gid) = self
                    .bufs
                    .charmap_cache
                    .resolve(blob, mg.mapped_char, font_gen)
                else {
                    continue;
                };
                let Some(inserted) = self.slug_cache.get_or_insert_font_glyph(
                    self.scratch,
                    blob.data(),
                    blob.id(),
                    0,
                    &[],
                    gid,
                ) else {
                    continue;
                };
                self.bufs
                    .fast_glyph_cache
                    .math_glyphs
                    .insert(mkey, inserted);
                inserted
            };
            if cached.is_empty() {
                continue;
            }
            let color = mg.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mg.x, mg.y));
            self.emit_slug_glyph((p_world, mg.font_size, trig), color, cached);
        }
    }

    fn pack_card_math_paths(
        &mut self,
        pose: (Rect, f64),
        layout: &CardLayout,
        trig: (f32, f32),
        fg_lin: LinearRgb,
    ) {
        let (eff, rot) = pose;
        let is_axis_aligned = rot.abs() < 1e-6;
        for mp in &layout.math_paths {
            let cached = if let Some(&hit) =
                self.bufs.fast_glyph_cache.math_paths.get(&mp.path_hash)
            {
                hit
            } else {
                let Some(inserted) =
                    self.slug_cache
                        .get_or_insert_path(self.scratch, mp.path_hash, &mp.commands)
                else {
                    continue;
                };
                self.bufs
                    .fast_glyph_cache
                    .math_paths
                    .insert(mp.path_hash, inserted);
                inserted
            };
            if cached.is_empty() {
                continue;
            }
            let color = mp.color_rgba.map_or(fg_lin, srgb_to_linear_rgba);
            let p_world = fast_local_to_world(eff, rot, is_axis_aligned, (mp.x, mp.y));
            self.emit_slug_glyph((p_world, mp.scale_px, trig), color, cached);
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_connector_label_pill(&mut self, node: &Node, mid_world: Vec2, label: &str) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let (pill_w_px, pill_height_px) = connector_label_pill_screen_size(label, false);
        let pill_w = pill_w_px / zoom;
        let pill_h = pill_height_px / zoom;
        let pill_rect = Rect::new(
            mid_world.x - pill_w * 0.5,
            mid_world.y - pill_h * 0.5,
            pill_w,
            pill_h,
        );
        let surf = surface_oklch(self.env.is_dark);
        let fill = Oklch::new(surf.l, surf.c, surf.h, 0.95);
        let border = if self.env.selection.contains(&node.id) {
            foreground_oklch(self.env.is_dark)
        } else {
            border_oklch(self.env.is_dark)
        };
        self.emit_filled_bordered_rect(
            pill_rect,
            0.0,
            (safe_linear_srgb(fill), safe_linear_srgb(border)),
            ((6.0 / zoom) as f32, (1.0 / zoom) as f32),
        );

        let font_world = (12.0 * zoom).max(10.0) / zoom;
        let max_w = (pill_w - 16.0 / zoom).max(0.0);
        let baseline_y = pill_rect.y
            + (pill_rect.height - font_world) * 0.5
            + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
        self.emit_inline_text(&InlineDraw {
            text: label,
            role: InlineRole::SansMedium,
            origin: Vec2::new(mid_world.x, baseline_y),
            rot: 0.0,
            font_world,
            max_width_world: Some(max_w),
            center_x: true,
            color: safe_linear_srgb(foreground_oklch(self.env.is_dark)),
        });
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_widget_node(&mut self, node: &Node, pose: (Rect, f64), w: &WidgetPayload<'_>) {
        const LIVE_WIDGET_MIN_ZOOM: f64 = 0.45;
        const LIVE_WIDGET_MIN_SCREEN_W: f64 = 140.0;
        const LIVE_WIDGET_MIN_SCREEN_H: f64 = 100.0;
        let (bounds, rot) = pose;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        push_rect_op(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            bounds,
            rot,
            surface_oklch(self.env.is_dark),
            12.0,
            1.0,
            self.env.camera,
        );
        let is_interacting = matches!(
            self.env.tool,
            ToolState::InteractingWidget { node_id } if node_id == &node.id
        );
        let has_error = w.error_message.map(str::trim).is_some_and(|s| !s.is_empty());
        let has_html = w.html.map(str::trim).is_some_and(|h| !h.is_empty());
        let is_live_dom_eligible = w.bundle_id != "app.frame"
            && !has_error
            && (is_interacting
                || (has_html
                    && zoom >= LIVE_WIDGET_MIN_ZOOM
                    && bounds.width * zoom >= LIVE_WIDGET_MIN_SCREEN_W
                    && bounds.height * zoom >= LIVE_WIDGET_MIN_SCREEN_H));
        if w.bundle_id != "app.frame" && is_interacting {
            // Keep resting quad beneath the live iframe for zero-flash fade-in, then emit a
            // non-coalescing split boundary so all higher-z ops (ink, critiques, peers) render
            // on the transparent foreground WebGPU canvas above the live iframe.
            let _ = self.pack_widget_resting_quad(node, pose, w);
            self.emit_overlay_split_boundary();
            return;
        }
        let pad = 14.0_f64.min(bounds.width * 0.12).min(bounds.height * 0.14);
        let inner_w = (bounds.width - pad * 2.0).max(0.0);
        let title_str = w
            .title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(w.bundle_id);

        if let Some(err) = w.error_message.map(str::trim).filter(|s| !s.is_empty()) {
            let dest = destructive_oklch(self.env.is_dark);
            let err_border = safe_linear_srgb(Oklch::new(dest.l, dest.c, dest.h, 0.40));
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds,
                    rotation_rad: rot,
                    color: err_border,
                    corner_radius: 12.0,
                    stroke_width: (1.0 / zoom) as f32,
                    stroke_mode: 1.0,
                },
                self.env.camera,
            );
            if bounds.width * zoom >= 24.0 && bounds.height * zoom >= 20.0 {
                self.pack_widget_error_chrome((bounds, rot, pad, inner_w), title_str, err);
            }
        } else if self.pack_widget_resting_quad(node, pose, w) {
        } else if bounds.width * zoom >= 24.0 && bounds.height * zoom >= 20.0 {
            self.pack_widget_preview_chrome(
                (bounds, rot, pad, inner_w),
                title_str,
                w.summary,
                w.state_json,
            );
        }
        if is_live_dom_eligible {
            self.emit_overlay_split_boundary();
        }
    }

    fn emit_overlay_split_boundary(&mut self) {
        self.bufs
            .draw_ops
            .extend_from_slice(&[-1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        self.bufs.overlay_draw_op_start = Some(self.bufs.draw_ops.len());
    }

    fn pack_widget_resting_quad(
        &mut self,
        node: &Node,
        pose: (Rect, f64),
        w: &WidgetPayload<'_>,
    ) -> bool {
        let alpha = if self.env.scene.is_dimmed(&node.id) {
            0.24_f32
        } else {
            1.0_f32
        };
        if self.env.html_in_canvas_enabled
            && (w.html.map(str::trim).is_some_and(|h| !h.is_empty()) || w.bundle_id == "app.frame")
        {
            let fallback = w
                .snapshot_data_url
                .filter(|u| is_safe_raster_snapshot_url(u));
            pack_widget_html(
                pose,
                (&node.id.0, fallback),
                alpha,
                (self.env.camera, self.env.dpr),
                self.bufs,
            );
            return true;
        }
        if let Some(url) = w
            .snapshot_data_url
            .filter(|u| is_safe_raster_snapshot_url(u))
        {
            pack_widget_snapshot(pose, url, alpha, (self.env.camera, self.env.dpr), self.bufs);
            return true;
        }
        false
    }

    #[allow(clippy::cast_precision_loss)]
    fn pack_widget_error_chrome(&mut self, geom: (Rect, f64, f64, f64), title: &str, err: &str) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let dest_lin = safe_linear_srgb(destructive_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let screen_w = bounds.width * zoom;
        let screen_h = bounds.height * zoom;
        // At thumbnail zoom, render a single crisp centered warning icon instead of overlapping text.
        if screen_w < 96.0 || screen_h < 68.0 {
            let icon_sz = (bounds.width.min(bounds.height) * 0.38).min(24.0 / zoom);
            let origin = Vec2::new(
                (bounds.width - icon_sz) * 0.5,
                (bounds.height - icon_sz) * 0.5,
            );
            self.emit_warning_icon((bounds, rot), (origin, icon_sz, dest_lin));
            return;
        }

        let icon_sz = 16.0_f64;
        let title_font_w = 13.0_f64;
        let body_font_w = 12.0_f64;
        let foot_font_w = 11.0_f64;
        let gap = 8.0_f64;
        let header_h = icon_sz.max(title_font_w * 1.25);

        self.emit_warning_icon((bounds, rot), (Vec2::new(pad, pad), icon_sz, dest_lin));
        let title_x = pad + icon_sz + 8.0;
        let title_w = (bounds.width - pad - title_x).max(0.0);
        if title_w >= title_font_w * 1.5 {
            let title_base_y =
                pad + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_font_w);
            self.emit_inline_text(&InlineDraw {
                text: title,
                role: InlineRole::SansMedium,
                origin: node_local_to_world(Vec2::new(title_x, title_base_y), bounds, rot),
                rot,
                font_world: title_font_w,
                max_width_world: Some(title_w),
                center_x: false,
                color: dest_lin,
            });
        }

        let foot_h = foot_font_w * 1.25;
        let has_footer = bounds.height - pad * 2.0 >= header_h + gap + foot_h;
        let foot_y = bounds.height - pad - foot_h;
        let body_top = pad + header_h + gap;
        let body_bottom = if has_footer {
            foot_y - gap
        } else {
            bounds.height - pad
        };
        let avail_h = (body_bottom - body_top).max(0.0);
        let line_step = body_font_w * 1.4;
        let max_lines = (avail_h / line_step).floor().clamp(0.0, 3.0) as usize;
        if max_lines >= 1 && inner_w >= body_font_w * 3.0 {
            let lines = wrap_inline_lines(
                err,
                (inner_w / body_font_w, max_lines),
                (
                    InlineRole::SansRegular,
                    self.env.fonts,
                    &mut self.bufs.inline_cache,
                ),
            );
            let mut y = body_top + (avail_h - lines.len() as f64 * line_step) * 0.5;
            let body_base_off =
                baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, body_font_w);
            for line in &lines {
                self.emit_inline_text(&InlineDraw {
                    text: line,
                    role: InlineRole::SansRegular,
                    origin: node_local_to_world(Vec2::new(pad, y + body_base_off), bounds, rot),
                    rot,
                    font_world: body_font_w,
                    max_width_world: Some(inner_w),
                    center_x: false,
                    color: muted_fg_lin,
                });
                y += line_step;
            }
        }

        if has_footer && inner_w >= foot_font_w * 3.0 {
            let foot_base = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, foot_font_w);
            self.emit_inline_text(&InlineDraw {
                text: "Click to retry",
                role: InlineRole::SansRegular,
                origin: node_local_to_world(Vec2::new(pad, foot_y + foot_base), bounds, rot),
                rot,
                font_world: foot_font_w,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    fn pack_widget_preview_chrome(
        &mut self,
        geom: (Rect, f64, f64, f64),
        title: &str,
        summary: Option<&str>,
        state_json: &str,
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg_lin = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let muted_lin = safe_linear_srgb(muted_oklch(self.env.is_dark));
        if bounds.width * zoom < 96.0 || bounds.height * zoom < 68.0 {
            let icon_sz = (bounds.width.min(bounds.height) * 0.36).min(22.0 / zoom);
            let origin = Vec2::new(
                (bounds.width - icon_sz) * 0.5,
                (bounds.height - icon_sz) * 0.5,
            );
            self.emit_blocks_icon(bounds, rot, origin, (icon_sz, muted_fg_lin));
            return;
        }

        let badge_font_px = 10.0;
        let badge_pad_x = 6.0;
        let badge_h = 18.0;
        let badge_text_w = self
            .bufs
            .inline_cache
            .get_or_shape("Widget", InlineRole::SansMedium, self.env.fonts)
            .map_or(badge_font_px * 3.4, |l| l.width_per_px * badge_font_px);
        let badge_w = badge_text_w + badge_pad_x * 2.0;
        let icon_sz = 14.0;
        let show_badge = inner_w >= badge_w + icon_sz + 40.0;
        let title_right = if show_badge {
            let badge_local = Rect::new(bounds.width - pad - badge_w, pad, badge_w, badge_h);
            self.emit_card_sub_rect((bounds, rot), badge_local, (muted_lin, 4.0, 0.0, 0.0));
            let badge_base_y = badge_local.y
                + (badge_h - badge_font_px) * 0.5
                + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, badge_font_px);
            self.emit_inline_text(&InlineDraw {
                text: "Widget",
                role: InlineRole::SansMedium,
                origin: node_local_to_world(
                    Vec2::new(badge_local.x + badge_pad_x, badge_base_y),
                    bounds,
                    rot,
                ),
                rot,
                font_world: badge_font_px,
                max_width_world: Some(badge_w),
                center_x: false,
                color: muted_fg_lin,
            });
            badge_local.x - 8.0
        } else {
            bounds.width - pad
        };

        self.emit_blocks_icon(bounds, rot, Vec2::new(pad, pad + 2.0), (icon_sz, muted_fg_lin));
        let title_font_w = 13.0;
        let title_x = pad + icon_sz + 6.0;
        let title_w = (title_right - title_x).max(0.0);
        if title_w >= title_font_w * 1.5 {
            let title_base_y =
                pad + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, title_font_w);
            self.emit_inline_text(&InlineDraw {
                text: title,
                role: InlineRole::SansMedium,
                origin: node_local_to_world(Vec2::new(title_x, title_base_y), bounds, rot),
                rot,
                font_world: title_font_w,
                max_width_world: Some(title_w),
                center_x: false,
                color: fg_lin,
            });
        }
        self.emit_widget_preview_body((bounds, rot, pad, inner_w), badge_h, summary, state_json);
    }

    #[allow(clippy::cast_precision_loss)]
    fn emit_widget_preview_body(
        &mut self,
        geom: (Rect, f64, f64, f64),
        badge_h: f64,
        summary: Option<&str>,
        state_json: &str,
    ) {
        let (bounds, rot, pad, inner_w) = geom;
        let muted_fg_lin = safe_linear_srgb(muted_foreground_oklch(self.env.is_dark));
        let preview = summary
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map_or_else(|| format_widget_state_preview(state_json), str::to_owned);
        let body_px = 11.0;
        let line_step = body_px * 1.35;
        let body_top = pad + badge_h + 8.0;
        let avail_h = (bounds.height - pad - body_top).max(0.0);
        let max_lines = (avail_h / line_step).floor().clamp(0.0, 3.0) as usize;
        if max_lines == 0 || inner_w < body_px * 3.0 {
            return;
        }
        let (body_role, body_text) = if preview.is_empty() {
            (
                InlineRole::SansRegular,
                "Double-click to interact".to_owned(),
            )
        } else {
            (InlineRole::MonoRegular, preview)
        };
        let voice = if body_role == InlineRole::MonoRegular {
            TextFont::Mono
        } else {
            TextFont::Sans
        };
        let lines = wrap_inline_lines(
            &body_text,
            (inner_w / body_px, max_lines),
            (body_role, self.env.fonts, &mut self.bufs.inline_cache),
        );
        let mut y = (bounds.height - pad - lines.len() as f64 * line_step).max(body_top);
        let base_off = baseline_from_top_for_font(RunKind::Prose, voice, body_px);
        for line in &lines {
            self.emit_inline_text(&InlineDraw {
                text: line,
                role: body_role,
                origin: node_local_to_world(Vec2::new(pad, y + base_off), bounds, rot),
                rot,
                font_world: body_px,
                max_width_world: Some(inner_w),
                center_x: false,
                color: muted_fg_lin,
            });
            y += line_step;
        }
    }

    fn pack_ephemeral_and_wet(&mut self) {
        for (peer_hue, draft) in self.env.peers.remote_drafts() {
            pack_remote_draft(
                peer_hue,
                &draft,
                self.env,
                self.bufs,
                &mut self.isolated_passes,
            );
        }
        if let ToolState::DrawingInk(wet) = self.env.tool {
            pack_wet_slice(
                wet.origin,
                wet.color,
                wet.base_width,
                &wet.points,
                (self.env.camera, self.env.viewport),
                self.bufs,
                &mut self.isolated_passes,
            );
        }
        if let ToolState::CreatingConnector(cc) = self.env.tool {
            pack_creating_connector(
                cc,
                self.env,
                self.env.active_color,
                self.bufs,
                &mut self.isolated_passes,
            );
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let is_editing = matches!(
            self.env.tool,
            ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
        );
        if !is_editing {
            self.pack_resting_selection_chrome(chrome);
        }
        self.pack_active_tool_previews(chrome);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_resting_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);

        if let Some(hb) = &chrome.hover_box {
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: screen_box_to_world(hb, self.env.camera, zoom),
                    rotation_rad: hb.rotation_rad,
                    color: safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.30)),
                    corner_radius: (2.0 / zoom) as f32,
                    stroke_width: (1.0 / zoom) as f32,
                    stroke_mode: 1.0,
                },
                self.env.camera,
            );
        }
        if let Some(sb) = &chrome.selection_box {
            self.pack_selection_box_and_handles(sb, &chrome.handles);
        }
        if let Some(rh) = chrome.rotate_handle {
            let c = self.env.camera.screen_to_world(rh);
            let dia = 28.0 / zoom;
            self.emit_filled_bordered_rect(
                Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
                0.0,
                (
                    safe_linear_srgb(surf),
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.25)),
                ),
                ((14.0 / zoom) as f32, (1.0 / zoom) as f32),
            );
            self.emit_rotate_cw_icon(c, zoom, safe_linear_srgb(fg));
        }
        self.pack_connector_selection_chrome(chrome);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_selection_box_and_handles(
        &mut self,
        sb: &ScreenBox,
        handles: &[crate::select::ScreenHandle],
    ) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: screen_box_to_world(sb, self.env.camera, zoom),
                rotation_rad: sb.rotation_rad,
                color: safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.85)),
                corner_radius: 0.0,
                stroke_width: (1.5 / zoom) as f32,
                stroke_mode: 1.0,
            },
            self.env.camera,
        );
        let (h_px, r_px, b_px) = match self.env.input_modality {
            InputModality::Fine => (8.0, 1.5, 1.0),
            InputModality::Coarse => (11.0, 2.5, 1.5),
        };
        let h_w = h_px / zoom;
        let fill_lin = safe_linear_srgb(surf);
        let border_lin = safe_linear_srgb(fg);
        for h in handles {
            let c = self.env.camera.screen_to_world(Vec2::new(h.x, h.y));
            self.emit_filled_bordered_rect(
                Rect::new(c.x - h_w * 0.5, c.y - h_w * 0.5, h_w, h_w),
                sb.rotation_rad,
                (fill_lin, border_lin),
                ((r_px / zoom) as f32, (b_px / zoom) as f32),
            );
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_connector_selection_chrome(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);
        if let Some(ch) = chrome.connector_handles {
            let dia = 12.0 / zoom;
            let rad = (6.0 / zoom) as f32;
            let bw = (1.5 / zoom) as f32;
            let fg_lin = safe_linear_srgb(fg);
            let surf_lin = safe_linear_srgb(surf);
            for (pt, bound) in [(ch.start, ch.start_bound), (ch.end, ch.end_bound)] {
                let c = self.env.camera.screen_to_world(pt);
                self.emit_filled_bordered_rect(
                    Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
                    0.0,
                    (if bound { fg_lin } else { surf_lin }, fg_lin),
                    (rad, bw),
                );
            }
        }
        if let Some(sp) = chrome.connector_snap_point {
            let c = self.env.camera.screen_to_world(sp);
            let dia = 14.0 / zoom;
            self.emit_filled_bordered_rect(
                Rect::new(c.x - dia * 0.5, c.y - dia * 0.5, dia, dia),
                0.0,
                (
                    safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 0.25)),
                    safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 1.0)),
                ),
                ((7.0 / zoom) as f32, (2.0 / zoom) as f32),
            );
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_active_tool_previews(&mut self, chrome: &FrameSelectionChrome) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let surf = surface_oklch(self.env.is_dark);

        if let Some(mq) = chrome.marquee {
            let wr = screen_rect_to_world(mq, self.env.camera, zoom);
            self.emit_filled_bordered_rect(
                wr,
                0.0,
                (
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.08)),
                    safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.60)),
                ),
                (0.0, (1.0 / zoom) as f32),
            );
        }
        if let Some(ct) = chrome.creating_text {
            self.emit_creating_box(
                ct,
                0.0,
                Oklch::new(fg.l, fg.c, fg.h, 0.04),
                ((4.0, 3.0), 0.55),
            );
        }
        if let Some(cc) = chrome.creating_card {
            self.emit_creating_box(
                cc,
                (10.0 / zoom) as f32,
                Oklch::new(surf.l, surf.c, surf.h, 0.65),
                ((5.0, 3.0), 0.60),
            );
        }
        if let Some(cs) = chrome.creating_section {
            self.emit_creating_box(
                cs,
                (12.0 / zoom) as f32,
                Oklch::new(fg.l, fg.c, fg.h, 0.06),
                ((5.0, 3.0), 0.60),
            );
        }
        if chrome.lasso_polygon.len() >= 2 {
            let world_pts: Vec<Vec2> = chrome
                .lasso_polygon
                .iter()
                .map(|&p| self.env.camera.screen_to_world(p))
                .collect();
            self.emit_dashed_closed_polyline(
                &world_pts,
                (4.0 / zoom, 3.0 / zoom),
                (0.625 / zoom) as f32,
                safe_linear_srgb(Oklch::new(fg.l, fg.c, fg.h, 0.72)),
            );
        }
        self.pack_snap_guides(&chrome.snap_guides);
    }

    fn emit_creating_box(
        &mut self,
        screen_rect: Rect,
        corner_radius: f32,
        fill: Oklch,
        dash_and_alpha: ((f64, f64), f32),
    ) {
        let (dash_px, border_alpha) = dash_and_alpha;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let fg = foreground_oklch(self.env.is_dark);
        let wr = screen_rect_to_world(screen_rect, self.env.camera, zoom);
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: wr,
                rotation_rad: 0.0,
                color: safe_linear_srgb(fill),
                corner_radius,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
        self.emit_dashed_rect(
            wr,
            dash_px,
            (1.0, Oklch::new(fg.l, fg.c, fg.h, border_alpha)),
        );
    }

    #[allow(clippy::cast_possible_truncation)]
    fn pack_snap_guides(&mut self, guides: &[crate::select::ScreenSnapGuide]) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let r = (0.5 / zoom) as f32;
        for g in guides {
            let p1 = self.env.camera.screen_to_world(Vec2::new(g.x1, g.y1));
            let p2 = self.env.camera.screen_to_world(Vec2::new(g.x2, g.y2));
            if g.is_gap {
                let col = safe_linear_srgb(Oklch::new(0.62, 0.21, 25.0, 1.0));
                self.emit_dashed_segment((p1, p2), (3.0 / zoom, 2.0 / zoom), r, col);
            } else {
                let col = safe_linear_srgb(Oklch::new(0.62, 0.19, 255.0, 1.0));
                self.emit_solid_ink_segments(&[(p1, p2)], r, col);
            }
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    fn pack_peer_cursors(&mut self) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let peers = self.env.peers.project_screen(self.env.camera);
        for peer in peers {
            let (Some(sx), Some(sy)) = (peer.screen_x, peer.screen_y) else {
                continue;
            };
            if !(sx.is_finite() && sy.is_finite()) {
                continue;
            }
            let tip_world = self.env.camera.screen_to_world(Vec2::new(sx, sy));
            let dart_sz = 16.0 / zoom;
            let outline_col = safe_linear_srgb(Oklch::new(1.0, 0.0, 0.0, 0.92));
            self.emit_peer_dart_outline(tip_world, dart_sz, (0.5 / zoom) as f32, outline_col);
            if let Some(cached) = self.slug_cache.get_or_insert_path(
                self.scratch,
                PEER_DART_PATH_HASH,
                &peer_dart_commands(),
            ) && !cached.is_empty()
            {
                let dart_col = safe_linear_srgb(Oklch::new(0.65, 0.16, peer.hue, 1.0));
                self.emit_slug_glyph((tip_world, dart_sz as f32, (1.0, 0.0)), dart_col, cached);
            }

            let font_px = 10.0;
            let font_world = font_px / zoom;
            let text_w_px = self
                .bufs
                .inline_cache
                .get_or_shape(&peer.display_name, InlineRole::SansMedium, self.env.fonts)
                .map_or(peer.display_name.chars().count() as f64 * 6.0, |l| {
                    l.width_per_px * font_px
                });
            let pill_w = (text_w_px + 12.0) / zoom;
            let pill_h = 16.0 / zoom;
            let pill_tl = self
                .env
                .camera
                .screen_to_world(Vec2::new(sx + 18.0, sy + 2.0));
            let pill_rect = Rect::new(pill_tl.x, pill_tl.y, pill_w, pill_h);
            push_rect_op_with_mode(
                &mut self.bufs.draw_ops,
                &mut self.bufs.rect_floats,
                RectOpSpec {
                    bounds: pill_rect,
                    rotation_rad: 0.0,
                    color: safe_linear_srgb(Oklch::new(0.55, 0.15, peer.hue, 1.0)),
                    corner_radius: (pill_h * 0.5) as f32,
                    stroke_width: 0.0,
                    stroke_mode: 0.0,
                },
                self.env.camera,
            );
            let baseline_y = pill_rect.y
                + (pill_rect.height - font_world) * 0.5
                + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
            self.emit_inline_text(&InlineDraw {
                text: &peer.display_name,
                role: InlineRole::SansMedium,
                origin: Vec2::new(pill_rect.x + 6.0 / zoom, baseline_y),
                rot: 0.0,
                font_world,
                max_width_world: None,
                center_x: false,
                color: LinearRgb {
                    r: 1.0,
                    g: 1.0,
                    b: 1.0,
                    a: 1.0,
                },
            });
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn emit_inline_text(&mut self, draw: &InlineDraw<'_>) {
        let Some(line) = self
            .bufs
            .inline_cache
            .get_or_shape(draw.text, draw.role, self.env.fonts)
        else {
            return;
        };
        self.bufs.needed_fallback_scripts |= line.needed_scripts;
        let total_w = line.width_per_px * draw.font_world;
        let overflow = draw.max_width_world.is_some_and(|mw| total_w > mw + 1e-4);
        let (s_rot, c_rot) = (draw.rot as f32).sin_cos();

        if !overflow {
            let start_x = if draw.center_x { -total_w * 0.5 } else { 0.0 };
            self.emit_canonical_slice(
                &line.glyphs,
                Some(&line.blobs),
                (draw.origin, start_x, draw.rot, draw.font_world),
                ((c_rot, s_rot), draw.color),
            );
            return;
        }

        let max_w = draw.max_width_world.unwrap_or(total_w);
        let ellipsis = self.bufs.inline_cache.ellipsis(draw.role, self.env.fonts);
        let ell_w = ellipsis
            .as_ref()
            .map_or(0.0, |e| e.width_per_px * draw.font_world);
        let budget = (max_w - ell_w).max(0.0);
        let mut keep = 0_usize;
        let mut drawn_w = 0.0_f64;
        for g in &line.glyphs {
            let right = f64::from(g.x_per_px + g.advance_per_px) * draw.font_world;
            if right <= budget {
                keep += 1;
                drawn_w = right;
            } else {
                break;
            }
        }
        let prefix = line.glyphs.get(..keep).unwrap_or(&[]);
        let start_x = if draw.center_x {
            -(drawn_w + ell_w) * 0.5
        } else {
            0.0
        };
        self.emit_canonical_slice(
            prefix,
            Some(&line.blobs),
            (draw.origin, start_x, draw.rot, draw.font_world),
            ((c_rot, s_rot), draw.color),
        );
        if let Some(ell) = ellipsis {
            self.emit_canonical_slice(
                &ell.glyphs,
                Some(&ell.blobs),
                (draw.origin, start_x + drawn_w, draw.rot, draw.font_world),
                ((c_rot, s_rot), draw.color),
            );
        }
    }

    fn resolve_font_glyph(
        &mut self,
        font_spec: (u64, u32, u32),
        normalized_coords: &[i16],
        fallback_blobs: Option<&FontBlobMap>,
    ) -> Option<CachedSlugGlyph> {
        let (blob_id, font_index, glyph_id) = font_spec;
        let key = SlugGlyphKey::FontGlyph {
            font_blob_id: blob_id,
            font_index,
            coords_hash: coords_hash(normalized_coords),
            glyph_id,
        };
        if let Some(&hit) = self.bufs.fast_glyph_cache.font_glyphs.get(&key) {
            return Some(hit);
        }
        let blob = self
            .env
            .fonts
            .blob_by_id(blob_id)
            .or_else(|| fallback_blobs.and_then(|m| m.get(blob_id)))?;
        let inserted = self.slug_cache.get_or_insert_font_glyph(
            self.scratch,
            blob.data(),
            blob_id,
            font_index,
            normalized_coords,
            glyph_id,
        )?;
        self.bufs.fast_glyph_cache.font_glyphs.insert(key, inserted);
        Some(inserted)
    }

    #[allow(clippy::cast_possible_truncation)]
    fn emit_canonical_slice(
        &mut self,
        glyphs: &[CanonicalGlyph],
        fallback_blobs: Option<&FontBlobMap>,
        placement: (Vec2, f64, f64, f64),
        style: ((f32, f32), LinearRgb),
    ) {
        let (origin, x_offset, rot, font_world) = placement;
        let (trig, color) = style;
        let (s_rot, c_rot) = (rot.sin(), rot.cos());
        for cg in glyphs {
            let Some(cached) = self.resolve_font_glyph(
                (cg.blob_id, cg.font_index, cg.glyph_id),
                &cg.normalized_coords,
                fallback_blobs,
            ) else {
                continue;
            };
            if cached.is_empty() {
                continue;
            }
            let lx = x_offset + f64::from(cg.x_per_px) * font_world;
            let ly = f64::from(cg.y_offset_per_px) * font_world;
            let p_world = Vec2::new(
                origin.x + lx * c_rot - ly * s_rot,
                origin.y + lx * s_rot + ly * c_rot,
            );
            let scale_px = cg.font_size_per_px * font_world as f32;
            self.emit_slug_glyph((p_world, scale_px, trig), color, cached);
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    fn emit_slug_glyph(
        &mut self,
        pose: (Vec2, f32, (f32, f32)),
        color: LinearRgb,
        cached: CachedSlugGlyph,
    ) {
        let (p_world, scale_px, (c, s)) = pose;
        let origin_rel = self.env.camera.world_to_camera_f32(p_world);
        let inst = GlyphInstance {
            origin_rel_x: origin_rel.x,
            origin_rel_y: origin_rel.y,
            m00: scale_px * c,
            m01: scale_px * s,
            m10: scale_px * s,
            m11: -scale_px * c,
            color_r: color.r,
            color_g: color.g,
            color_b: color.b,
            color_a: color.a,
            em_min_x: cached.em_min_x,
            em_min_y: cached.em_min_y,
            em_max_x: cached.em_max_x,
            em_max_y: cached.em_max_y,
            band_offset_bits: GlyphInstance::pack_band_offset(cached.band_offset),
            band_meta_bits: GlyphInstance::pack_band_meta(
                cached.h_bands,
                cached.v_bands,
                cached.flags,
            ),
        };
        let start_idx = self.bufs.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE;
        inst.push_to(&mut self.bufs.glyph_floats);
        if let Some([kind, _, count, ..]) = self.bufs.draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
            && (*kind - DRAW_OP_GLYPH).abs() < 0.5
        {
            *count += 1.0;
            return;
        }
        self.bufs.draw_ops.extend_from_slice(&[
            DRAW_OP_GLYPH,
            start_idx as f32,
            1.0,
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
        ]);
    }

    fn emit_filled_bordered_rect(
        &mut self,
        bounds: Rect,
        rotation_rad: f64,
        colors: (LinearRgb, LinearRgb),
        radii_stroke: (f32, f32),
    ) {
        let (fill, border) = colors;
        let (corner_radius, stroke_w) = radii_stroke;
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad,
                color: fill,
                corner_radius,
                stroke_width: 0.0,
                stroke_mode: 0.0,
            },
            self.env.camera,
        );
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad,
                color: border,
                corner_radius,
                stroke_width: stroke_w,
                stroke_mode: 1.0,
            },
            self.env.camera,
        );
    }

    fn emit_card_sub_rect(
        &mut self,
        card: (Rect, f64),
        local_rect: Rect,
        style: (LinearRgb, f32, f32, f32),
    ) {
        let (eff_bounds, rot) = card;
        let (color, corner_radius, stroke_width, stroke_mode) = style;
        let world_rect = if rot.abs() < 1e-6 {
            Rect::new(
                eff_bounds.x + local_rect.x,
                eff_bounds.y + local_rect.y,
                local_rect.width,
                local_rect.height,
            )
        } else {
            let c_local = Vec2::new(
                local_rect.x + local_rect.width * 0.5,
                local_rect.y + local_rect.height * 0.5,
            );
            let c_world = node_local_to_world(c_local, eff_bounds, rot);
            Rect::new(
                c_world.x - local_rect.width * 0.5,
                c_world.y - local_rect.height * 0.5,
                local_rect.width,
                local_rect.height,
            )
        };
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: world_rect,
                rotation_rad: rot,
                color,
                corner_radius,
                stroke_width,
                stroke_mode,
            },
            self.env.camera,
        );
    }

    #[allow(clippy::cast_possible_truncation)]
    fn emit_warning_icon(&mut self, pose: (Rect, f64), icon: (Vec2, f64, LinearRgb)) {
        let (bounds, rot) = pose;
        let (pos, size, color) = icon;
        let pt = |u: f64, v: f64| {
            node_local_to_world(Vec2::new(pos.x + u * size, pos.y + v * size), bounds, rot)
        };
        let top = pt(0.5, 0.12);
        let br = pt(0.90, 0.85);
        let bl = pt(0.10, 0.85);
        let segs = [
            (top, br),
            (br, bl),
            (bl, top),
            (pt(0.5, 0.39), pt(0.5, 0.61)),
            (pt(0.5, 0.73), pt(0.5, 0.74)),
        ];
        let r = (0.65 / Camera::clamped_zoom(self.env.camera.zoom)) as f32;
        self.emit_solid_ink_segments(&segs, r, color);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn emit_blocks_icon(&mut self, bounds: Rect, rot: f64, pos: Vec2, style: (f64, LinearRgb)) {
        let (size, color) = style;
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let cell = size * 0.36;
        let gap = size * 0.54;
        let r = (1.0 / zoom) as f32;
        let bw = (1.1 / zoom) as f32;
        for (ox, oy) in [(0.0, 0.0), (gap, 0.0), (0.0, gap), (gap, gap)] {
            self.emit_card_sub_rect(
                (bounds, rot),
                Rect::new(pos.x + ox, pos.y + oy, cell, cell),
                (color, r, bw, 1.0),
            );
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    fn emit_rotate_cw_icon(&mut self, center: Vec2, zoom: f64, color: LinearRgb) {
        let scale = 14.0 / (24.0 * zoom);
        let mut segs = Vec::with_capacity(15);
        let steps = 12_usize;
        let mut prev = Vec2::new(center.x + 9.0 * scale, center.y);
        for i in 1..=steps {
            let rad = (325.0 * (i as f64 / steps as f64)).to_radians();
            let next = Vec2::new(
                center.x + rad.cos() * 9.0 * scale,
                center.y + rad.sin() * 9.0 * scale,
            );
            segs.push((prev, next));
            prev = next;
        }
        let head_pt = Vec2::new(center.x + 9.0 * scale, center.y - 4.0 * scale);
        let upper_pt = Vec2::new(center.x + 9.0 * scale, center.y - 9.0 * scale);
        let wing_pt = Vec2::new(center.x + 4.0 * scale, center.y - 4.0 * scale);
        segs.push((prev, head_pt));
        segs.push((upper_pt, head_pt));
        segs.push((head_pt, wing_pt));
        self.emit_solid_ink_segments(&segs, (0.58 / zoom) as f32, color);
    }

    fn emit_peer_dart_outline(&mut self, tip: Vec2, size_w: f64, radius: f32, color: LinearRgb) {
        let pt = |x: f64, y: f64| Vec2::new(tip.x + x * size_w, tip.y + y * size_w);
        let p0 = pt(0.0, 0.0);
        let p1 = pt(1.0, 0.39);
        let p2 = pt(0.58, 0.49);
        let p3 = pt(0.49, 0.53);
        let p4 = pt(0.49, 0.58);
        let p5 = pt(0.39, 1.0);
        let segs = [(p0, p1), (p1, p2), (p2, p3), (p3, p4), (p4, p5), (p5, p0)];
        self.emit_solid_ink_segments(&segs, radius, color);
    }

    fn emit_solid_ink_segments(
        &mut self,
        segs: &[(Vec2, Vec2)],
        radius: f32,
        mut color: LinearRgb,
    ) {
        if segs.is_empty() {
            return;
        }
        let opacity = color.a;
        if opacity < 0.999 {
            color.a = 1.0;
        }
        let start_seg = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT;
        for &(a, b) in segs {
            emit_capsule(
                (a, b),
                color,
                radius,
                self.env.camera,
                &mut self.bufs.ink_floats,
            );
        }
        let seg_count = self.bufs.ink_floats.len() / INK_FLOATS_PER_SEGMENT - start_seg;
        let bounds = full_viewport_bounds(self.env.viewport);
        push_ink_op(
            &mut self.bufs.draw_ops,
            (start_seg, seg_count),
            opacity,
            bounds,
            &mut self.isolated_passes,
        );
    }

    #[allow(clippy::cast_possible_truncation)]
    fn emit_dashed_rect(&mut self, r: Rect, dash_px: (f64, f64), stroke: (f64, Oklch)) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let corners = [
            Vec2::new(r.x, r.y),
            Vec2::new(r.x + r.width, r.y),
            Vec2::new(r.x + r.width, r.y + r.height),
            Vec2::new(r.x, r.y + r.height),
        ];
        self.emit_dashed_closed_polyline(
            &corners,
            (dash_px.0 / zoom, dash_px.1 / zoom),
            (stroke.0 * 0.5 / zoom) as f32,
            safe_linear_srgb(stroke.1),
        );
    }

    fn emit_dashed_closed_polyline(
        &mut self,
        pts: &[Vec2],
        dash_world: (f64, f64),
        radius: f32,
        color: LinearRgb,
    ) {
        if pts.len() < 2 {
            return;
        }
        let mut segs = Vec::new();
        for i in 0..pts.len() {
            let Some(&a) = pts.get(i) else { continue };
            let Some(&b) = pts.get((i + 1) % pts.len()) else {
                continue;
            };
            collect_dashed_segments((a, b), dash_world, &mut segs);
        }
        self.emit_solid_ink_segments(&segs, radius, color);
    }

    fn emit_dashed_segment(
        &mut self,
        seg: (Vec2, Vec2),
        dash_world: (f64, f64),
        radius: f32,
        color: LinearRgb,
    ) {
        let mut segs = Vec::new();
        collect_dashed_segments(seg, dash_world, &mut segs);
        self.emit_solid_ink_segments(&segs, radius, color);
    }
}

#[inline]
fn fast_local_to_world(eff: Rect, rot: f64, is_axis_aligned: bool, pt: (f64, f64)) -> Vec2 {
    if is_axis_aligned {
        Vec2::new(eff.x + pt.0, eff.y + pt.1)
    } else {
        node_local_to_world(Vec2::new(pt.0, pt.1), eff, rot)
    }
}

fn section_pill_colors(fill: Oklch, is_dark: bool, selected: bool) -> (LinearRgb, LinearRgb) {
    let is_neutral = fill.c < 0.01;
    let tint_opaque = Oklch::new(fill.l, fill.c, fill.h, 1.0);
    let surf = surface_oklch(is_dark);
    let border_base = border_oklch(is_dark);
    let pill_fill = if is_neutral {
        surf
    } else {
        oklch_mix(surf, tint_opaque, 0.18)
    };
    let pill_border = if selected {
        foreground_oklch(is_dark)
    } else if is_neutral {
        border_base
    } else {
        oklch_mix(border_base, tint_opaque, 0.55)
    };
    (safe_linear_srgb(pill_fill), safe_linear_srgb(pill_border))
}

fn peer_dart_commands() -> [PathCommand; 6] {
    [
        PathCommand::MoveTo { x: 0.0, y: 0.0 },
        PathCommand::LineTo { x: 1.0, y: 0.39 },
        PathCommand::LineTo { x: 0.58, y: 0.49 },
        PathCommand::QuadTo {
            x1: 0.49,
            y1: 0.49,
            x: 0.49,
            y: 0.58,
        },
        PathCommand::LineTo { x: 0.39, y: 1.0 },
        PathCommand::Close,
    ]
}

fn collect_dashed_segments(seg: (Vec2, Vec2), dash_world: (f64, f64), out: &mut Vec<(Vec2, Vec2)>) {
    let (a, b) = seg;
    let delta = b - a;
    let len = delta.length_sq().sqrt();
    if len <= 1e-6 {
        return;
    }
    let (dash, gap) = (dash_world.0.max(1e-4), dash_world.1.max(1e-4));
    let step = dash + gap;
    let dir = delta.scale(1.0 / len);
    let mut pos = 0.0;
    while pos < len && out.len() < 512 {
        let end = (pos + dash).min(len);
        out.push((a + dir.scale(pos), a + dir.scale(end)));
        pos += step;
    }
}

#[allow(clippy::cast_precision_loss)]
fn wrap_inline_lines(
    text: &str,
    limits: (f64, usize),
    shaper: (InlineRole, &FontRegistry, &mut InlineTextCache),
) -> Vec<String> {
    let (max_em, max_lines) = limits;
    let (role, fonts, cache) = shaper;
    let trimmed = text.trim();
    if trimmed.is_empty() || max_lines == 0 {
        return Vec::new();
    }
    let full_w = cache
        .get_or_shape(trimmed, role, fonts)
        .map_or(trimmed.chars().count() as f64 * 0.55, |l| l.width_per_px);
    if full_w <= max_em || max_em <= 1.0 {
        return vec![trimmed.to_owned()];
    }
    let mut lines: Vec<String> = Vec::with_capacity(max_lines);
    let mut current = String::new();
    for word in trimmed.split_whitespace() {
        let candidate = if current.is_empty() {
            word.to_owned()
        } else {
            format!("{current} {word}")
        };
        let cw = cache
            .get_or_shape(&candidate, role, fonts)
            .map_or(candidate.chars().count() as f64 * 0.55, |l| l.width_per_px);
        if cw <= max_em || current.is_empty() {
            current = candidate;
        } else {
            lines.push(current);
            current = String::new();
            word.clone_into(&mut current);
            if lines.len() == max_lines {
                if let Some(last) = lines.last_mut()
                    && !last.ends_with("...")
                {
                    last.push_str("...");
                }
                return lines;
            }
        }
    }
    if !current.is_empty() && lines.len() < max_lines {
        lines.push(current);
    }
    lines
}

fn format_widget_state_preview(state_json: &str) -> String {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(state_json) else {
        return String::new();
    };
    match val {
        serde_json::Value::String(s) => s.trim().chars().take(80).collect(),
        serde_json::Value::Object(map) => {
            let mut pairs = Vec::with_capacity(3);
            for (k, v) in map.into_iter().take(3) {
                let scalar = match v {
                    serde_json::Value::String(s) => Some(s),
                    serde_json::Value::Number(n) => Some(n.to_string()),
                    serde_json::Value::Bool(b) => Some(b.to_string()),
                    _ => None,
                };
                if let Some(s) = scalar {
                    pairs.push(format!("{k}={s}"));
                } else {
                    pairs.push(k);
                }
            }
            pairs.join(", ").chars().take(80).collect()
        }
        _ => String::new(),
    }
}

fn screen_box_to_world(sb: &ScreenBox, cam: Camera, zoom: f64) -> Rect {
    let tl = cam.screen_to_world(Vec2::new(sb.x, sb.y));
    Rect::new(tl.x, tl.y, sb.width / zoom, sb.height / zoom)
}

fn screen_rect_to_world(r: Rect, cam: Camera, zoom: f64) -> Rect {
    let tl = cam.screen_to_world(Vec2::new(r.x, r.y));
    Rect::new(tl.x, tl.y, r.width / zoom, r.height / zoom)
}

#[allow(clippy::cast_possible_truncation)]
fn full_viewport_bounds(viewport: Vec2) -> ScreenRect {
    let max_vp = f64::from(f32::MAX);
    ScreenRect {
        min_x: 0.0,
        min_y: 0.0,
        max_x: if viewport.x.is_finite() {
            viewport.x.clamp(0.0, max_vp) as f32
        } else {
            0.0
        },
        max_y: if viewport.y.is_finite() {
            viewport.y.clamp(0.0, max_vp) as f32
        } else {
            0.0
        },
    }
}

/// Convert gamma-encoded sRGB `[0..1]` + straight alpha into linear RGB + straight alpha.
#[must_use]
pub(crate) fn srgb_to_linear_rgba(rgba: [f32; 4]) -> LinearRgb {
    let [r, g, b, alpha] = rgba;
    let chan = |c: f32| -> f32 {
        if !c.is_finite() {
            return 0.0;
        }
        let v = c.clamp(0.0, 1.0);
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    LinearRgb {
        r: chan(r),
        g: chan(g),
        b: chan(b),
        a: if alpha.is_finite() {
            alpha.clamp(0.0, 1.0)
        } else {
            1.0
        },
    }
}

fn oklch_mix(color_a: Oklch, color_b: Oklch, t_b: f32) -> Oklch {
    let weight_b = t_b.clamp(0.0, 1.0);
    let weight_a = 1.0 - weight_b;
    let hue = if color_a.c < 1e-4 {
        color_b.h
    } else if color_b.c < 1e-4 {
        color_a.h
    } else {
        let diff = ((color_b.h - color_a.h + 180.0).rem_euclid(360.0)) - 180.0;
        (color_a.h + diff * weight_b).rem_euclid(360.0)
    };
    Oklch::new(
        color_a.l * weight_a + color_b.l * weight_b,
        color_a.c * weight_a + color_b.c * weight_b,
        hue,
        color_a.a * weight_a + color_b.a * weight_b,
    )
}

const fn foreground_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.945, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.18, 0.0, 0.0, 1.0)
    }
}

const fn muted_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.255, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.95, 0.0, 0.0, 1.0)
    }
}

const fn muted_foreground_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.66, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.48, 0.0, 0.0, 1.0)
    }
}

const fn border_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.295, 0.0, 0.0, 1.0)
    } else {
        Oklch::new(0.89, 0.0, 0.0, 1.0)
    }
}

const fn destructive_oklch(is_dark: bool) -> Oklch {
    if is_dark {
        Oklch::new(0.65, 0.19, 25.0, 1.0)
    } else {
        Oklch::new(0.55, 0.20, 25.0, 1.0)
    }
}

fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn compute_voice_fingerprint(fonts: &FontRegistry) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for (k, blob) in fonts.iter_voice_blobs() {
        for &b in k.as_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        h ^= blob.id();
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}
