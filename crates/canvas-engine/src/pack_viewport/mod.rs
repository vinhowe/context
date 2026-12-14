mod batch;
pub(crate) mod cache;
mod cards;
mod chrome;
pub(crate) mod cull;
pub(crate) mod ink_ops;
mod inline_cache;
mod link_unfurl;
mod peer_chrome;
pub(crate) mod retained;
pub(crate) mod retained_append;
mod retained_key;
mod shapes;
mod text_emit;
mod text_lod;
mod widget_header;
mod widgets;

use crate::card_links::FaviconRegistry;
use crate::fonts::FontRegistry;
use crate::frame::{DRAW_OP_FLOATS, ImageAssetDescriptor, SlugBuffers};
use crate::ink::{InkTessCache, WetInkCache};
use crate::pack_media::{ImageAssetDedup, MediaAssetStatus, pack_media_node};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::select::{SelectionChromeInput, project_frame_selection_chrome};
use crate::slug::SlugGlyphCache;
use crate::state::{InlineEditState, InputModality, ToolMode, ToolState};
use canvas_layout::CardLayout;
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::TextCrdt;
use ink_ops::{pack_creating_connector, pack_ink_node, pack_remote_draft, pack_wet_local};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use widgets::WidgetPayload;

pub(crate) use inline_cache::{InlineRole, InlineTextCache};
pub(crate) use shapes::foreground_oklch;
pub(crate) use text_emit::{InlineLabelSpec, emit_centered_inline_label};

pub(crate) struct VisibleNode<'a> {
    pub node: &'a Node,
    pub rank: Option<u32>,
    pub card_layout: Option<(Arc<CardLayout>, Rect)>,
}

pub(crate) enum StaticEntry<'a> {
    /// Warm cache hit for a static ink stroke: zero `BTreeMap` lookup during pan/zoom rebuilds.
    CachedInk { rank: u32, aabb: Rect },
    /// General visible node (sections, cards, connectors, media, widgets, or cold/overridden ink).
    Node(VisibleNode<'a>),
}

/// Reusable per-frame GPU staging buffers & inline caches owned by `FrameScratch`.
#[derive(Debug, Default)]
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
    pub ink_cache: InkTessCache,
    pub wet_ink_cache: WetInkCache,
    pub needed_fallback_scripts: u32,
}

impl FrameBuffers {
    pub(crate) fn clear_per_frame(&mut self) {
        self.rect_floats.clear();
        self.ink_floats.clear();
        self.draw_ops.clear();
        self.overlay_draw_op_start = None;
        self.glyph_floats.clear();
        self.image_quad_floats.clear();
        self.image_assets.clear();
        self.image_dedup.clear();
        self.needed_fallback_scripts = 0;
    }

    pub(crate) fn rollback_to_static(&mut self, prefix: &retained::StaticPrefixLens) {
        self.rect_floats.truncate(prefix.rect_floats);
        self.ink_floats.truncate(prefix.ink_floats);
        self.draw_ops.truncate(prefix.draw_ops);
        if let Some(last) = prefix.last_static_draw_op
            && let Some(slot) = self.draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        {
            *slot = last;
        }
        self.overlay_draw_op_start = prefix.overlay_draw_op_start;
        self.glyph_floats.truncate(prefix.glyph_floats);
        self.image_quad_floats.truncate(prefix.image_quad_floats);
        self.image_assets.truncate(prefix.image_assets);
        self.image_dedup.rollback_to_static();
        self.needed_fallback_scripts = prefix.needed_fallback_scripts;
    }
}

pub(crate) struct PackEnv<'a, T: TextCrdt> {
    pub scene: &'a EffectiveScene<'a>,
    pub text: &'a T,
    pub tool: &'a ToolState,
    pub peers: &'a PeerTracker,
    /// Anchor-shifted packing camera (`origin == scene_anchor`, `zoom == view_camera.zoom`).
    pub camera: Camera,
    /// Real viewport camera (`origin == input.camera.origin`) for screen-to-world conversions.
    pub view_camera: Camera,
    pub viewport: Vec2,
    pub dpr: f64,
    pub active_color: Oklch,
    pub is_dark: bool,
    pub fonts: &'a FontRegistry,
    pub media_statuses: &'a HashMap<(String, Option<u32>), MediaAssetStatus>,
    pub favicons: &'a FaviconRegistry,
    pub paused_widgets: &'a BTreeSet<NodeId>,
    pub selection: &'a BTreeSet<NodeId>,
    pub hovered_node: Option<&'a NodeId>,
    pub hover_screen: Option<Vec2>,
    pub tool_mode: ToolMode,
    pub input_modality: InputModality,
    pub editing_id: Option<&'a NodeId>,
    pub inline_edit: &'a InlineEditState,
    pub html_in_canvas_enabled: bool,
}

pub(super) struct ViewportPacker<'a, T: TextCrdt> {
    pub(super) env: &'a PackEnv<'a, T>,
    pub(super) slug: &'a mut SlugBuffers,
    pub(super) slug_cache: &'a mut SlugGlyphCache,
    pub(super) bufs: &'a mut FrameBuffers,
    pub(super) isolated_passes: usize,
}

/// Pack static scene geometry (sections, headers, content nodes) into the prefix of `bufs`.
/// Returns the `isolated_passes` count accumulated during the static pass.
pub(crate) fn pack_static_viewport_frame<T: TextCrdt>(
    visible: &[StaticEntry<'_>],
    env: &PackEnv<'_, T>,
    slug: &mut SlugBuffers,
    slug_cache: &mut SlugGlyphCache,
    bufs: &mut FrameBuffers,
) -> usize {
    let mut packer = ViewportPacker {
        env,
        slug,
        slug_cache,
        bufs,
        isolated_passes: 0,
    };
    packer.pack_static(visible);
    packer.isolated_passes
}

/// Pack dynamic overlay geometry (actively manipulated nodes, ephemeral drafts, wet ink,
/// widget headers, peer selections/cursors, selection chrome) into the tail of `bufs`.
pub(crate) fn pack_dynamic_viewport_frame<T: TextCrdt>(
    excluded_visible: &[VisibleNode<'_>],
    widget_visible: &[VisibleNode<'_>],
    env: &PackEnv<'_, T>,
    gpu: (&mut SlugBuffers, &mut SlugGlyphCache, &mut FrameBuffers),
    static_isolated_passes: usize,
) {
    let (slug, slug_cache, bufs) = gpu;
    let mut packer = ViewportPacker {
        env,
        slug,
        slug_cache,
        bufs,
        isolated_passes: static_isolated_passes,
    };
    packer.pack_dynamic(excluded_visible, widget_visible);
}

impl<T: TextCrdt> ViewportPacker<'_, T> {
    fn pack_static(&mut self, visible: &[StaticEntry<'_>]) {
        let sections = crate::selection_style::section_nested::visible_sections_ordered(
            self.env.scene.doc,
            visible.iter().filter_map(|entry| match entry {
                StaticEntry::Node(vn) => Some(vn.node),
                StaticEntry::CachedInk { .. } => None,
            }),
        );
        for sec in &sections {
            self.pack_section_surface(sec);
        }
        self.pack_section_headers_batched(&sections);
        self.pack_static_entries_batched(visible);
    }

    fn pack_dynamic(
        &mut self,
        excluded_visible: &[VisibleNode<'_>],
        widget_visible: &[VisibleNode<'_>],
    ) {
        if !excluded_visible.is_empty() {
            let sections = crate::selection_style::section_nested::visible_sections_ordered(
                self.env.scene.doc,
                excluded_visible.iter().map(|vn| vn.node),
            );
            for sec in &sections {
                self.pack_section_surface(sec);
            }
            self.pack_section_headers_batched(&sections);
            self.pack_content_nodes_batched(excluded_visible, true);
        }
        self.pack_ephemeral_and_wet();
        self.pack_widget_headers_and_paused_frames(widget_visible);
        let chrome = project_frame_selection_chrome(&SelectionChromeInput {
            scene: self.env.scene,
            text: self.env.text,
            tool: self.env.tool,
            tool_mode: self.env.tool_mode,
            input_modality: self.env.input_modality,
            camera: self.env.view_camera,
            selection: self.env.selection,
            hovered_node: self.env.hovered_node,
            hover_screen: self.env.hover_screen,
        });
        self.pack_peer_selections();
        self.pack_selection_chrome(&chrome);
        self.pack_peer_cursors();
    }

    fn pack_content_node(&mut self, vn: &VisibleNode<'_>) {
        let node = vn.node;
        let raw_bounds = self.env.scene.node_bounds_raw(node);
        let rot = self.env.scene.node_rotation(node);
        match &node.kind {
            NodeKind::Ink(stroke) => pack_ink_node(
                (node, vn.rank, stroke),
                self.env.scene,
                (self.env.camera, self.env.viewport),
                (self.bufs, &mut self.isolated_passes),
            ),
            NodeKind::Media {
                source,
                is_locked,
                crop,
                frame,
            } => {
                let effective_crop = self.env.scene.media_crop(node, *crop);
                pack_media_node(
                    node,
                    (raw_bounds, rot),
                    (source, *is_locked, effective_crop, *frame),
                    self.env,
                    (self.slug, self.slug_cache, self.bufs),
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
            NodeKind::LinkUnfurl { .. } => {
                self.pack_link_unfurl_kind((raw_bounds, rot), &node.kind);
            }
            // Cards, Connectors, Sections, Groups, and Comments (native overlay chrome) emit no direct GPU ops here.
            NodeKind::Card { .. }
            | NodeKind::Connector { .. }
            | NodeKind::Section { .. }
            | NodeKind::Group
            | NodeKind::Comment(_) => {}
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
            pack_wet_local(wet, self.env.camera, self.bufs, &mut self.isolated_passes);
        } else {
            self.bufs.wet_ink_cache.clear();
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
}
