//! Viewport spatial culling & visibility evaluation for `FrameScratch::build`.

use super::cache::FastSet;
use super::{StaticEntry, VisibleNode};
use crate::geometry::{effective_card_size, layout_card_cached, rotated_rect_aabb};
use crate::ink::{InkLodTier, InkTessCache};
use crate::layout_cache::PerFrameTextMemo;
use crate::pack_media::MAX_PREFETCH_OFFSCREEN_MEDIA;
use crate::scene::EffectiveScene;
use crate::spatial::SpatialIndex;
use crate::widget_header::widget_header_intersects;
use canvas_math::{Camera, Rect};
use canvas_schema::{Node, NodeId, NodeKind, TextSizing};
use canvas_sync::{BoardDoc, TextCrdt};

pub(crate) fn collect_static_entries<'a, T: TextCrdt>(
    spatial: &mut SpatialIndex,
    candidate_ranks: &[u32],
    filters: (&FastSet<NodeId>, &mut InkTessCache),
    scene: &EffectiveScene<'_>,
    ctx: (&PerFrameTextMemo<'_, T>, &'a BoardDoc, Rect, Camera),
) -> (Vec<StaticEntry<'a>>, Vec<&'a Node>) {
    let (memo_text, doc, view_world, _pack_cam) = ctx;
    let visible = collect_static_visible_only(spatial, candidate_ranks, filters, scene, ctx);
    let offscreen_media = collect_offscreen_media(spatial, scene, memo_text, (doc, view_world));
    (visible, offscreen_media)
}

pub(crate) fn collect_static_visible_only<'a, T: TextCrdt>(
    spatial: &mut SpatialIndex,
    candidate_ranks: &[u32],
    filters: (&FastSet<NodeId>, &mut InkTessCache),
    scene: &EffectiveScene<'_>,
    ctx: (&PerFrameTextMemo<'_, T>, &'a BoardDoc, Rect, Camera),
) -> Vec<StaticEntry<'a>> {
    let (excluded, ink_cache) = filters;
    let (memo_text, doc, view_world, pack_cam) = ctx;
    let zoom = pack_cam.zoom;
    ink_cache.ensure_anchor(pack_cam);
    let lod = InkLodTier::from_zoom(zoom);
    let can_fast_ink = !scene.has_active_ink_overrides();
    let has_excluded = !excluded.is_empty();
    let mut visible: Vec<StaticEntry<'a>> = Vec::with_capacity(candidate_ranks.len());
    let mut measured_cards: Vec<(u32, Rect)> = Vec::new();
    for &rank in candidate_ranks {
        if can_fast_ink
            && let Some((id, aabb)) = spatial.static_ink_at(rank)
            && ink_cache.has_cached(rank, lod)
        {
            if aabb.intersects(view_world)
                && (!has_excluded || !excluded.contains(id))
                && !spatial.hierarchy.is_masked(id)
            {
                visible.push(StaticEntry::CachedInk { rank, aabb });
            }
            continue;
        }
        let Some(id) = spatial.node_id_at(rank) else {
            continue;
        };
        if (has_excluded && excluded.contains(id)) || spatial.hierarchy.is_masked(id) {
            continue;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        let vis = evaluate_visible_node_recording(
            node,
            Some(rank),
            (scene, memo_text),
            (view_world, zoom),
            Some(&mut measured_cards),
        );
        if let Some(vis) = vis {
            visible.push(StaticEntry::Node(vis));
        }
    }
    spatial.promote_measured_cards(&measured_cards);
    visible
}

fn collect_offscreen_media<'a, T: TextCrdt>(
    spatial: &SpatialIndex,
    scene: &EffectiveScene<'_>,
    memo_text: &PerFrameTextMemo<'_, T>,
    ctx: (&'a BoardDoc, Rect),
) -> Vec<&'a Node> {
    let (doc, view_world) = ctx;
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
    offscreen_media
}

pub(crate) fn evaluate_visible_node<'a, T: TextCrdt>(
    node: &'a Node,
    rank: Option<u32>,
    scene: &EffectiveScene<'_>,
    memo_text: &PerFrameTextMemo<'_, T>,
    view: (Rect, f64),
) -> Option<VisibleNode<'a>> {
    evaluate_visible_node_recording(node, rank, (scene, memo_text), view, None)
}

fn evaluate_visible_node_recording<'a, T: TextCrdt>(
    node: &'a Node,
    rank: Option<u32>,
    ctx: (&EffectiveScene<'_>, &PerFrameTextMemo<'_, T>),
    view: (Rect, f64),
    measured_cards: Option<&mut Vec<(u32, Rect)>>,
) -> Option<VisibleNode<'a>> {
    let (scene, memo_text) = ctx;
    let rot = scene.node_rotation(node);
    match &node.kind {
        NodeKind::Section { .. } => (scene.node_bounds_raw(node).intersects(view.0)
            || scene.section_header_rect(node).intersects(view.0))
        .then_some(VisibleNode {
            node,
            rank,
            card_layout: None,
        }),
        NodeKind::Ink(_) => scene
            .node_bounds_raw(node)
            .intersects(view.0)
            .then_some(VisibleNode {
                node,
                rank,
                card_layout: None,
            }),
        NodeKind::Card {
            text_key, style, ..
        } => {
            let effective_style = scene.card_style(node, *style);
            let raw = scene.node_bounds_raw(node);
            if effective_style.sizing == TextSizing::Fixed {
                if !rotated_rect_aabb(raw, rot).intersects(view.0) {
                    return None;
                }
            } else if rot.abs() < 1e-6
                && (raw.x > view.0.x + view.0.width || raw.y > view.0.y + view.0.height)
            {
                return None;
            }
            let body = memo_text.get_text_arc(text_key);
            let laid = layout_card_cached(&body, raw.width, &effective_style, scene.layout);
            let eff = if effective_style.sizing == TextSizing::Fixed {
                raw
            } else {
                let (w, h) = effective_card_size(raw, effective_style, &laid);
                Rect::new(raw.x, raw.y, w, h)
            };
            let aabb = rotated_rect_aabb(eff, rot);
            if effective_style.sizing != TextSizing::Fixed
                && let (Some(r), Some(out)) = (rank, measured_cards)
            {
                out.push((r, aabb));
            }
            (effective_style.sizing == TextSizing::Fixed || aabb.intersects(view.0)).then_some(
                VisibleNode {
                    node,
                    rank,
                    card_layout: Some((laid, eff)),
                },
            )
        }
        _ => (scene
            .node_visible_bounds(memo_text, node)
            .intersects(view.0)
            || widget_header_intersects(node, scene, view))
        .then_some(VisibleNode {
            node,
            rank,
            card_layout: None,
        }),
    }
}
