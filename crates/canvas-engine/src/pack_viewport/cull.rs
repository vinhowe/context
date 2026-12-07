//! Viewport spatial culling & visibility evaluation for `FrameScratch::build`.

use super::VisibleNode;
use crate::geometry::{effective_card_size, layout_card_cached, rotated_rect_aabb};
use crate::layout_cache::PerFrameTextMemo;
use crate::pack_media::MAX_PREFETCH_OFFSCREEN_MEDIA;
use crate::scene::EffectiveScene;
use crate::spatial::SpatialIndex;
use crate::widget_header::widget_header_intersects;
use canvas_math::Rect;
use canvas_schema::{Node, NodeKind, TextSizing};
use canvas_sync::{BoardDoc, TextCrdt};

pub(crate) fn collect_frame_nodes<'a, T: TextCrdt>(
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
        if spatial.hierarchy.is_masked(id) {
            continue;
        }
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

pub(crate) fn evaluate_visible_node<'a, T: TextCrdt>(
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
                && (raw.x > view.0.x + view.0.width
                    || raw.y > view.0.y + view.0.height
                    || (style.sizing == TextSizing::AutoHeight && raw.x + raw.width < view.0.x))
            {
                return None;
            }
            let body = memo_text.get_text_arc(text_key);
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
