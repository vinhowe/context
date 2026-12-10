//! Overlap-aware layer batching for `pack_viewport` so non-overlapping cards, connectors,
//! and section header pills coalesce into minimal `DrawOp` runs while preserving exact
//! pixel-level z-order whenever bounding boxes intersect.

use super::ink_ops::{pack_cached_ink_rank, pack_connector_route};
use super::text_emit::InlineDraw;
use super::{InlineRole, StaticEntry, ViewportPacker, VisibleNode};
use crate::connector::{ConnectorRoute, connector_midpoint, route_connector_in_scene};
use crate::frame::{push_rect_op, safe_linear_srgb, surface_oklch};
use crate::geometry::rotated_rect_aabb;
use crate::inspect::connector_label_pill_screen_size;
use canvas_layout::{CardLayout, RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{CardStyle, ConnectorCap, Node, NodeKind, TextFont};
use canvas_sync::TextCrdt;
use std::sync::Arc;

use super::shapes::{border_oklch, foreground_oklch, section_pill_colors};

const MAX_LAYER_BATCH: usize = 256;

struct BatchedCard<'a> {
    eff: Rect,
    rot: f64,
    aabb: Rect,
    fill: Oklch,
    style: CardStyle,
    layout: &'a Arc<CardLayout>,
}

struct BatchedConnector<'a> {
    node: &'a Node,
    style: (Oklch, f32, ConnectorCap, ConnectorCap),
    route: ConnectorRoute,
    label: Option<(&'a str, Vec2, Rect)>,
}

fn route_points_aabb(pts: &[Vec2], pad: f64) -> Rect {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in pts {
        min_x = min_x.min(p.x);
        min_y = min_y.min(p.y);
        max_x = max_x.max(p.x);
        max_y = max_y.max(p.y);
    }
    if !min_x.is_finite() {
        return Rect::new(0.0, 0.0, 0.0, 0.0);
    }
    Rect::new(
        min_x - pad,
        min_y - pad,
        (max_x - min_x + pad * 2.0).max(1.0),
        (max_y - min_y + pad * 2.0).max(1.0),
    )
}

impl<T: TextCrdt> ViewportPacker<'_, T> {
    pub(super) fn pack_section_surface(&mut self, node: &Node) {
        let NodeKind::Section {
            fill, is_hidden, ..
        } = &node.kind
        else {
            return;
        };
        let raw_bounds = self.env.scene.node_bounds_raw(node);
        if *is_hidden {
            let (cover_fill, cover_border, label_color) =
                crate::selection_style::section_nested::hidden_section_cover_colors(
                    *fill,
                    self.env.is_dark,
                );
            self.emit_filled_bordered_rect(
                raw_bounds,
                0.0,
                (safe_linear_srgb(cover_fill), safe_linear_srgb(cover_border)),
                (14.0, 1.5),
            );
            let zoom = Camera::clamped_zoom(self.env.camera.zoom);
            if raw_bounds.width * zoom >= 96.0 && raw_bounds.height * zoom >= 48.0 {
                let font_world = (13.0 / zoom).clamp(10.0, 28.0);
                let baseline_y = raw_bounds.y
                    + (raw_bounds.height - font_world) * 0.5
                    + baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
                self.emit_inline_text(&InlineDraw {
                    text: "Contents hidden",
                    role: InlineRole::SansMedium,
                    origin: Vec2::new(raw_bounds.x + raw_bounds.width * 0.5, baseline_y),
                    rot: 0.0,
                    font_world,
                    max_width_world: Some((raw_bounds.width - 24.0).max(0.0)),
                    center_x: true,
                    color: safe_linear_srgb(label_color),
                });
            }
            return;
        }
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

    fn pack_section_header_pill(&mut self, node: &Node) {
        if self.env.inline_edit.section.as_ref() == Some(&node.id) {
            return;
        }
        let NodeKind::Section { title, fill, .. } = &node.kind else {
            return;
        };
        let hdr = self.env.scene.section_header_rect(node);
        self.emit_section_header_rect(node, hdr, *fill);
        self.emit_section_header_glyphs(hdr, title);
    }

    /// Emit visible section header pills in two coalesced passes (rects then glyphs) whenever
    /// no two section header pills overlap, falling back to strict per-section order otherwise.
    pub(super) fn pack_section_headers_batched(&mut self, sections: &[&Node]) {
        let mut items: Vec<(&Node, Rect, &str, Oklch)> = Vec::new();
        let mut any_overlap = false;
        for &node in sections {
            if self.env.inline_edit.section.as_ref() == Some(&node.id) {
                continue;
            }
            let NodeKind::Section { title, fill, .. } = &node.kind else {
                continue;
            };
            let hdr = self.env.scene.section_header_rect(node);
            if !any_overlap && items.iter().any(|(_, r, _, _)| r.intersects(hdr)) {
                any_overlap = true;
            }
            items.push((node, hdr, title.as_str(), *fill));
        }
        if any_overlap {
            for (node, _, _, _) in items {
                self.pack_section_header_pill(node);
            }
            return;
        }
        for &(node, hdr, _, fill) in &items {
            self.emit_section_header_rect(node, hdr, fill);
        }
        for &(_, hdr, title, _) in &items {
            self.emit_section_header_glyphs(hdr, title);
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU pill f32")]
    fn emit_section_header_rect(&mut self, node: &Node, hdr: Rect, fill: Oklch) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let (pill_fill, pill_border) = section_pill_colors(
            fill,
            self.env.is_dark,
            self.env.selection.contains(&node.id),
        );
        self.emit_filled_bordered_rect(
            hdr,
            0.0,
            (pill_fill, pill_border),
            ((6.0 / zoom) as f32, (1.0 / zoom) as f32),
        );
    }

    fn emit_section_header_glyphs(&mut self, hdr: Rect, title: &str) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let max_w = (hdr.width - 16.0 / zoom).max(0.0);
        if hdr.height * zoom < 2.0 || max_w <= 1.0 / zoom || title.trim().is_empty() {
            return;
        }
        let font_world = if hdr.height * zoom < 8.0 {
            (hdr.height * 0.55).max(1.0 / zoom)
        } else {
            (12.0 * zoom).max(10.0) / zoom
        };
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

    /// Pack static entries in exact z-order, streaming cached ink hits directly from the arena
    /// while coalescing contiguous runs of non-overlapping Cards and Connectors.
    pub(super) fn pack_static_entries_batched(&mut self, entries: &[StaticEntry<'_>]) {
        let mut card_run: Vec<BatchedCard<'_>> = Vec::new();
        let mut conn_run: Vec<BatchedConnector<'_>> = Vec::new();
        for entry in entries {
            match entry {
                StaticEntry::CachedInk { rank, aabb } => {
                    self.flush_card_run(&mut card_run);
                    self.flush_connector_run(&mut conn_run);
                    pack_cached_ink_rank(
                        *rank,
                        *aabb,
                        self.env.camera,
                        (self.bufs, &mut self.isolated_passes),
                    );
                }
                StaticEntry::Node(vn) => {
                    self.pack_batched_visible_node(vn, &mut card_run, &mut conn_run);
                }
            }
        }
        self.flush_card_run(&mut card_run);
        self.flush_connector_run(&mut conn_run);
    }

    /// Pack visible content nodes in exact z-order while coalescing contiguous runs of
    /// non-overlapping Cards and non-overlapping Connectors into batched `DrawOp` layers.
    pub(super) fn pack_content_nodes_batched(
        &mut self,
        visible: &[VisibleNode<'_>],
        check_masked: bool,
    ) {
        let mut card_run: Vec<BatchedCard<'_>> = Vec::new();
        let mut conn_run: Vec<BatchedConnector<'_>> = Vec::new();

        for vn in visible {
            if check_masked
                && crate::selection_style::section_nested::is_node_masked(
                    self.env.scene.doc,
                    vn.node,
                )
            {
                continue;
            }
            self.pack_batched_visible_node(vn, &mut card_run, &mut conn_run);
        }
        self.flush_card_run(&mut card_run);
        self.flush_connector_run(&mut conn_run);
    }

    fn pack_batched_visible_node<'a>(
        &mut self,
        vn: &'a VisibleNode<'a>,
        card_run: &mut Vec<BatchedCard<'a>>,
        conn_run: &mut Vec<BatchedConnector<'a>>,
    ) {
        match &vn.node.kind {
            NodeKind::Section { .. } | NodeKind::Group => {}
            NodeKind::Card { fill, style, .. } => {
                self.flush_connector_run(conn_run);
                let effective_style = self.env.scene.card_style(vn.node, *style);
                self.push_or_flush_card(card_run, vn, *fill, effective_style);
            }
            NodeKind::Connector {
                color,
                width,
                start_cap,
                end_cap,
                label,
                ..
            } => {
                self.flush_card_run(card_run);
                self.push_or_flush_connector(
                    conn_run,
                    vn.node,
                    (*color, *width, *start_cap, *end_cap),
                    label.as_deref(),
                );
            }
            _ => {
                self.flush_card_run(card_run);
                self.flush_connector_run(conn_run);
                self.pack_content_node(vn);
            }
        }
    }

    fn push_or_flush_card<'a>(
        &mut self,
        run: &mut Vec<BatchedCard<'a>>,
        vn: &'a VisibleNode<'a>,
        fill: Oklch,
        style: CardStyle,
    ) {
        if self.env.editing_id == Some(&vn.node.id) {
            return;
        }
        let Some((layout, eff)) = &vn.card_layout else {
            return;
        };
        let rot = self.env.scene.node_rotation(vn.node);
        // Cards containing math ink strokes or inline favicon quads interleave draw ops; flush before them.
        if !layout.math_strokes.is_empty() || !layout.links.is_empty() {
            self.flush_card_run(run);
            self.pack_card_node((*eff, rot), layout, fill, style);
            return;
        }
        let aabb = rotated_rect_aabb(*eff, rot);
        if run.len() >= MAX_LAYER_BATCH || run.iter().any(|c| c.aabb.intersects(aabb)) {
            self.flush_card_run(run);
        }
        run.push(BatchedCard {
            eff: *eff,
            rot,
            aabb,
            fill,
            style,
            layout,
        });
    }

    fn flush_card_run(&mut self, run: &mut Vec<BatchedCard<'_>>) {
        if run.is_empty() {
            return;
        }
        for c in run.iter() {
            self.pack_card_surface_and_decorations((c.eff, c.rot), c.layout, c.fill, c.style);
        }
        for c in run.iter() {
            self.pack_card_glyphs((c.eff, c.rot), c.fill, c.style, c.layout);
        }
        run.clear();
    }

    fn push_or_flush_connector<'a>(
        &mut self,
        run: &mut Vec<BatchedConnector<'a>>,
        node: &'a Node,
        style: (Oklch, f32, ConnectorCap, ConnectorCap),
        label: Option<&'a str>,
    ) {
        let Some(route) = route_connector_in_scene(self.env.scene, self.env.text, node) else {
            return;
        };
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let route_aabb = route_points_aabb(&route.points, f64::from(style.1).max(2.0) + 4.0 / zoom);
        let label_info = label
            .filter(|lbl| {
                !lbl.is_empty() && self.env.inline_edit.connector.as_ref() != Some(&node.id)
            })
            .map(|lbl| {
                let mid = connector_midpoint(&route);
                let (pill_w_px, pill_height_px) = connector_label_pill_screen_size(lbl, false);
                let (pill_w, pill_h) = (pill_w_px / zoom, pill_height_px / zoom);
                let pill_rect =
                    Rect::new(mid.x - pill_w * 0.5, mid.y - pill_h * 0.5, pill_w, pill_h);
                (lbl, mid, pill_rect)
            });

        // Batching is pixel-exact unless this route crosses an earlier label pill or two pills overlap.
        let conflicts = run.len() >= MAX_LAYER_BATCH
            || run.iter().any(|prev| {
                prev.label.is_some_and(|(_, _, prev_pill)| {
                    prev_pill.intersects(route_aabb)
                        || label_info.is_some_and(|(_, _, cur_pill)| prev_pill.intersects(cur_pill))
                })
            });
        if conflicts {
            self.flush_connector_run(run);
        }
        run.push(BatchedConnector {
            node,
            style,
            route,
            label: label_info,
        });
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU pill f32")]
    fn flush_connector_run(&mut self, run: &mut Vec<BatchedConnector<'_>>) {
        if run.is_empty() {
            return;
        }
        for c in run.iter() {
            pack_connector_route(
                &c.route,
                c.style,
                (self.env.camera, self.env.viewport),
                self.bufs,
                &mut self.isolated_passes,
            );
        }
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let surf = surface_oklch(self.env.is_dark);
        let fill = safe_linear_srgb(Oklch::new(surf.l, surf.c, surf.h, 0.95));
        let sel_border = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let def_border = safe_linear_srgb(border_oklch(self.env.is_dark));
        for c in run.iter() {
            if let Some((_, _, pill_rect)) = c.label {
                let border = if self.env.selection.contains(&c.node.id) {
                    sel_border
                } else {
                    def_border
                };
                self.emit_filled_bordered_rect(
                    pill_rect,
                    0.0,
                    (fill, border),
                    ((6.0 / zoom) as f32, (1.0 / zoom) as f32),
                );
            }
        }
        let font_world = (12.0 * zoom).max(10.0) / zoom;
        let fg = safe_linear_srgb(foreground_oklch(self.env.is_dark));
        let base_off = baseline_from_top_for_font(RunKind::Prose, TextFont::Sans, font_world);
        for c in run.iter() {
            if let Some((lbl, mid, pill_rect)) = c.label {
                let max_w = (pill_rect.width - 16.0 / zoom).max(0.0);
                let baseline_y = pill_rect.y + (pill_rect.height - font_world) * 0.5 + base_off;
                self.emit_inline_text(&InlineDraw {
                    text: lbl,
                    role: InlineRole::SansMedium,
                    origin: Vec2::new(mid.x, baseline_y),
                    rot: 0.0,
                    font_world,
                    max_width_world: Some(max_w),
                    center_x: true,
                    color: fg,
                });
            }
        }
        run.clear();
    }
}
