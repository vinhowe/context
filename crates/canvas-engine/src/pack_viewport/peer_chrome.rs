use super::ViewportPacker;
use super::inline_cache::InlineRole;
use super::text_emit::InlineDraw;
use crate::frame::{RectOpSpec, push_rect_op_with_mode, safe_linear_srgb};
use crate::presence::PeerSelectionRef;
use canvas_layout::{RunKind, baseline_from_top_for_font};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, Node, NodeId, NodeKind, TextFont};
use canvas_sync::{BoardDoc, TextCrdt};
use ratex_types::path_command::PathCommand;
use std::collections::HashMap;

const PEER_DART_PATH_HASH: u64 = 0x5045_4552_4441_5254;
const PEER_PILL_FONT_PX: f64 = 10.0;
const PEER_PILL_HEIGHT_PX: f64 = 16.0;
const PEER_PILL_PAD_X_PX: f64 = 6.0;
const PEER_OVERLAP_STEP_PX: f64 = 2.5;

#[derive(Clone, Copy)]
struct PeerOutlineStyle {
    hue: f32,
    stroke_px: f64,
    alpha: f32,
    slot: usize,
}

struct PeerOverlapTracker<'a> {
    outline_slots: HashMap<&'a NodeId, usize>,
    badge_cursor_x: HashMap<&'a NodeId, f64>,
}

impl<'a> PeerOverlapTracker<'a> {
    fn new() -> Self {
        Self {
            outline_slots: HashMap::new(),
            badge_cursor_x: HashMap::new(),
        }
    }

    fn claim_outline_slot(&mut self, id: &'a NodeId) -> usize {
        let slot = self.outline_slots.entry(id).or_insert(0);
        let cur = *slot;
        *slot = cur.saturating_add(1);
        cur
    }

    fn claim_badge_x(&mut self, id: &'a NodeId, base_x: f64, width: f64, gap: f64) -> f64 {
        let next_x = self.badge_cursor_x.entry(id).or_insert(base_x);
        let x = *next_x;
        *next_x = x + width + gap;
        x
    }
}

impl<'a, T: TextCrdt> ViewportPacker<'a, T> {
    /// Emit Figma-style peer-colored selection and active-focus outlines plus top-left name badges.
    pub(super) fn pack_peer_selections(&mut self) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let peers: Vec<PeerSelectionRef<'a>> = self.env.peers.peer_selections().collect();
        if peers.is_empty() {
            return;
        }
        let mut overlap = PeerOverlapTracker::new();
        for peer in peers {
            self.pack_single_peer_selection(peer, zoom, &mut overlap);
        }
    }

    fn pack_single_peer_selection(
        &mut self,
        peer: PeerSelectionRef<'a>,
        zoom: f64,
        overlap: &mut PeerOverlapTracker<'a>,
    ) {
        let nodes = resolve_peer_nodes(self.env.scene.doc, peer);
        if let [single] = nodes.as_slice() {
            let is_focused = peer.focused == Some(&single.id);
            let slot = overlap.claim_outline_slot(&single.id);
            self.emit_peer_node_outline(
                single,
                PeerOutlineStyle {
                    hue: peer.hue,
                    stroke_px: if is_focused { 2.0 } else { 1.5 },
                    alpha: if is_focused { 1.0 } else { 0.85 },
                    slot,
                },
                zoom,
            );
            let aabb = self.env.scene.node_world_aabb(self.env.text, single);
            let pill_w = self.measure_peer_pill_width(peer.display_name, zoom);
            let badge_x = overlap.claim_badge_x(&single.id, aabb.x, pill_w, 4.0 / zoom);
            let badge_y = aabb.y - (PEER_PILL_HEIGHT_PX + 4.0) / zoom;
            self.emit_peer_name_pill(
                peer.display_name,
                peer.hue,
                Vec2::new(badge_x, badge_y),
                zoom,
            );
        } else if !nodes.is_empty() {
            self.pack_multi_peer_selection(&nodes, peer, zoom, overlap);
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU group outline f32")]
    fn pack_multi_peer_selection(
        &mut self,
        nodes: &[&'a Node],
        peer: PeerSelectionRef<'a>,
        zoom: f64,
        overlap: &mut PeerOverlapTracker<'a>,
    ) {
        for node in nodes {
            let is_focused = peer.focused == Some(&node.id);
            let slot = overlap.claim_outline_slot(&node.id);
            self.emit_peer_node_outline(
                node,
                PeerOutlineStyle {
                    hue: peer.hue,
                    stroke_px: if is_focused { 2.0 } else { 1.0 },
                    alpha: if is_focused { 1.0 } else { 0.65 },
                    slot,
                },
                zoom,
            );
        }
        if let Some(group_aabb) = self
            .env
            .scene
            .union_node_aabbs(nodes.iter().copied(), self.env.text)
        {
            self.emit_peer_stroke(
                group_aabb,
                0.0,
                Oklch::new(0.55, 0.15, peer.hue, 0.90),
                ((3.0 / zoom) as f32, (1.5 / zoom) as f32),
            );
            let badge_y = group_aabb.y - (PEER_PILL_HEIGHT_PX + 4.0) / zoom;
            self.emit_peer_name_pill(
                peer.display_name,
                peer.hue,
                Vec2::new(group_aabb.x, badge_y),
                zoom,
            );
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU stroke f32")]
    #[expect(clippy::cast_precision_loss, reason = "peer overlap slot to f64")]
    fn emit_peer_node_outline(&mut self, node: &Node, style: PeerOutlineStyle, zoom: f64) {
        let expand = (style.slot as f64) * PEER_OVERLAP_STEP_PX / zoom;
        let bounds = expand_rect(
            self.env.scene.effective_node_bounds(self.env.text, node),
            expand,
        );
        let rot = self.env.scene.node_rotation(node);
        let radius = node_outline_corner_radius(node, zoom) + expand as f32;
        let stroke_w = (style.stroke_px / zoom) as f32;
        self.emit_peer_stroke(
            bounds,
            rot,
            Oklch::new(0.55, 0.15, style.hue, style.alpha),
            (radius, stroke_w),
        );
    }

    fn emit_peer_stroke(&mut self, bounds: Rect, rot: f64, color: Oklch, style: (f32, f32)) {
        let (corner_radius, stroke_width) = style;
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds,
                rotation_rad: rot,
                color: safe_linear_srgb(color),
                corner_radius,
                stroke_width,
                stroke_mode: 1.0,
            },
            self.env.camera,
        );
    }

    #[expect(clippy::cast_precision_loss, reason = "label char count to f64")]
    fn measure_peer_pill_width(&mut self, name: &str, zoom: f64) -> f64 {
        let text_w_px = self
            .bufs
            .inline_cache
            .get_or_shape(name, InlineRole::SansMedium, self.env.scene.layout)
            .map_or(name.chars().count() as f64 * 6.0, |l| {
                l.width_per_px * PEER_PILL_FONT_PX
            });
        (text_w_px + PEER_PILL_PAD_X_PX * 2.0) / zoom
    }

    #[expect(clippy::cast_possible_truncation, reason = "GPU pill f32")]
    fn emit_peer_name_pill(&mut self, name: &str, hue: f32, top_left: Vec2, zoom: f64) {
        if name.trim().is_empty() {
            return;
        }
        let font_world = PEER_PILL_FONT_PX / zoom;
        let pill_w = self.measure_peer_pill_width(name, zoom);
        let pill_h = PEER_PILL_HEIGHT_PX / zoom;
        let pill_rect = Rect::new(top_left.x, top_left.y, pill_w, pill_h);
        push_rect_op_with_mode(
            &mut self.bufs.draw_ops,
            &mut self.bufs.rect_floats,
            RectOpSpec {
                bounds: pill_rect,
                rotation_rad: 0.0,
                color: safe_linear_srgb(Oklch::new(0.55, 0.15, hue, 1.0)),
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
            text: name,
            role: InlineRole::SansMedium,
            origin: Vec2::new(pill_rect.x + PEER_PILL_PAD_X_PX / zoom, baseline_y),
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

    #[expect(clippy::cast_possible_truncation, reason = "GPU cursor f32")]
    pub(super) fn pack_peer_cursors(&mut self) {
        let zoom = Camera::clamped_zoom(self.env.camera.zoom);
        let peers = self.env.peers.project_screen(self.env.view_camera);
        for peer in peers {
            let (Some(sx), Some(sy)) = (peer.screen_x, peer.screen_y) else {
                continue;
            };
            if !(sx.is_finite() && sy.is_finite()) {
                continue;
            }
            let tip_world = self.env.view_camera.screen_to_world(Vec2::new(sx, sy));
            let dart_sz = 16.0 / zoom;
            let outline_col = safe_linear_srgb(Oklch::new(1.0, 0.0, 0.0, 0.92));
            self.emit_peer_dart_outline(tip_world, dart_sz, (0.5 / zoom) as f32, outline_col);
            if let Some(cached) = self.slug_cache.get_or_insert_path(
                self.slug,
                PEER_DART_PATH_HASH,
                &peer_dart_commands(),
            ) && !cached.is_empty()
            {
                let dart_col = safe_linear_srgb(Oklch::new(0.65, 0.16, peer.hue, 1.0));
                self.emit_slug_glyph((tip_world, dart_sz as f32, (1.0, 0.0)), dart_col, cached);
            }
            let pill_tl = self
                .env
                .view_camera
                .screen_to_world(Vec2::new(sx + 18.0, sy + 2.0));
            self.emit_peer_name_pill(&peer.display_name, peer.hue, pill_tl, zoom);
        }
    }
}

fn resolve_peer_nodes<'a>(doc: &'a BoardDoc, peer: PeerSelectionRef<'_>) -> Vec<&'a Node> {
    let mut nodes = Vec::with_capacity(peer.selected.len().saturating_add(1));
    for id in peer.selected {
        if let Some(node) = doc.nodes.get(id) {
            nodes.push(node);
        }
    }
    if let Some(fid) = peer.focused
        && !peer.selected.contains(fid)
        && let Some(node) = doc.nodes.get(fid)
    {
        nodes.push(node);
    }
    nodes
}

fn expand_rect(r: Rect, amount: f64) -> Rect {
    if amount <= 0.0 {
        return r;
    }
    Rect::new(
        r.x - amount,
        r.y - amount,
        r.width + amount * 2.0,
        r.height + amount * 2.0,
    )
}

#[expect(clippy::cast_possible_truncation, reason = "GPU corner radius f32")]
pub(super) fn node_outline_corner_radius(node: &Node, zoom: f64) -> f32 {
    match &node.kind {
        NodeKind::Section { .. } => 14.0,
        NodeKind::Widget { .. } | NodeKind::Media { .. } | NodeKind::LinkUnfurl { .. } => 12.0,
        NodeKind::Card { style, .. } if style.chrome == CardChrome::Card => 12.0,
        _ => (2.0 / zoom) as f32,
    }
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
