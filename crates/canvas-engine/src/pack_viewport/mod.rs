mod batch;
pub(crate) mod cache;
mod cards;
mod chrome;
pub(crate) mod cull;
pub(crate) mod ink_ops;
mod inline_cache;
mod peer_chrome;
pub(crate) mod retained;
mod shapes;
mod text_emit;
mod widget_header;
mod widgets;

use crate::connector::{connector_midpoint, route_connector_in_scene};
use crate::fonts::FontRegistry;
use crate::frame::{
    DRAW_OP_FLOATS, ImageAssetDescriptor, SlugBuffers, push_rect_op, safe_linear_srgb,
    surface_oklch,
};
use crate::ink::{InkTessCache, WetInkCache};
use crate::inspect::connector_label_pill_screen_size;
use crate::pack_media::{ImageAssetDedup, MediaAssetStatus, pack_media_node};
use crate::presence::PeerTracker;
use crate::scene::EffectiveScene;
use crate::select::{SelectionChromeInput, project_frame_selection_chrome};
use crate::slug::SlugGlyphCache;
use crate::state::{InlineEditState, InputModality, ToolMode, ToolState};
use canvas_layout::{CardLayout, RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind, TextFont};
use canvas_sync::TextCrdt;
use ink_ops::{
    pack_connector_route, pack_creating_connector, pack_ink_node, pack_remote_draft, pack_wet_local,
};
use shapes::{border_oklch, foreground_oklch, section_pill_colors};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use text_emit::InlineDraw;
use widgets::WidgetPayload;

pub(crate) use inline_cache::{InlineRole, InlineTextCache};
pub(crate) use text_emit::{InlineLabelSpec, emit_centered_inline_label};

pub(crate) struct VisibleNode<'a> {
    pub node: &'a Node,
    pub card_layout: Option<(Arc<CardLayout>, Rect)>,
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
    visible: &[VisibleNode<'_>],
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
    fn pack_static(&mut self, visible: &[VisibleNode<'_>]) {
        for vn in visible {
            if matches!(vn.node.kind, NodeKind::Section { .. }) {
                self.pack_section_surface(vn.node);
            }
        }
        self.pack_section_headers_batched(visible);
        self.pack_content_nodes_batched(visible);
    }

    fn pack_dynamic(
        &mut self,
        excluded_visible: &[VisibleNode<'_>],
        widget_visible: &[VisibleNode<'_>],
    ) {
        if !excluded_visible.is_empty() {
            for vn in excluded_visible {
                if matches!(vn.node.kind, NodeKind::Section { .. }) {
                    self.pack_section_surface(vn.node);
                }
            }
            self.pack_section_headers_batched(excluded_visible);
            self.pack_content_nodes_batched(excluded_visible);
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

    #[expect(clippy::cast_possible_truncation, reason = "GPU pill f32")]
    fn pack_section_header_pill(&mut self, node: &Node) {
        if self.env.inline_edit.section.as_ref() == Some(&node.id) {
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
            && self.env.inline_edit.connector.as_ref() != Some(&node.id)
        {
            self.pack_connector_label_pill(node, connector_midpoint(&route), lbl);
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU pill f32")]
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
