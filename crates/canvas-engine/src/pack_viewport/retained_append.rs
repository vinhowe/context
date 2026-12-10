//! O(1) append-only static prefix commits for newly appended top-z-order ink strokes.
//!
//! When a stroke commits (local pen-up or remote append) without changing any existing node,
//! z-order, or non-doc `StaticSceneKey` fields, this module appends only the newly committed
//! ink stroke(s) directly onto the retained static prefix in `FrameBuffers` instead of
//! repacking all 25k+ existing nodes.

use super::FrameBuffers;
use super::ink_ops::pack_ink_node;
use super::retained::{RetainedSceneState, StaticSceneKey};
use crate::frame::{DRAW_OP_FLOATS, FrameInput};
use crate::scene::EffectiveScene;
use crate::spatial::SpatialIndex;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{InkStroke, Node, NodeKind};
use canvas_sync::TextCrdt;

/// Attempt to append newly committed top-z-order ink strokes onto the retained static prefix.
/// Returns `true` if handled in O(|new strokes|), or `false` if a full static rebuild is needed.
pub(crate) fn try_append_static_ink<T: TextCrdt>(
    state: (&mut RetainedSceneState, &SpatialIndex, &mut FrameBuffers),
    frame: (&FrameInput<'_, T>, &EffectiveScene<'_>),
    ctx: (&StaticSceneKey, Rect, Vec2, f64),
) -> bool {
    let (retained, spatial, bufs) = state;
    let (input, scene) = frame;
    let (next_key, view_world, viewport, zoom) = ctx;
    if !retained.can_append_delta_ink(next_key, spatial, (view_world, input.camera.origin, zoom))
        || spatial.hierarchy.has_hidden_sections()
        || scene.has_active_ink_overrides()
    {
        return false;
    }
    let Some(deltas) = input.doc.deltas_since(retained.key_doc_rev()) else {
        return false;
    };
    if deltas.is_empty() {
        return false;
    }
    let Some(appended) = collect_appendable_ink_strokes(retained, spatial, input.doc, deltas)
    else {
        return false;
    };

    retained.reuse_static_buffers(bufs, input.media_statuses, zoom);
    let pack_cam = Camera {
        origin: retained.scene_anchor(),
        zoom,
    };
    bufs.ink_cache.ensure_anchor(pack_cam);
    let padded = retained.padded_world();
    let mut iso = retained.prefix().isolated_passes;
    for (rank, node, stroke) in appended {
        if node.bounds.intersects(padded) {
            pack_ink_node(
                (node, Some(rank), stroke),
                scene,
                (pack_cam, viewport),
                (bufs, &mut iso),
            );
        }
    }
    retained.commit_appended_static(
        next_key.clone(),
        spatial.rank_len(),
        (
            bufs,
            iso,
            bufs.draw_ops.last_chunk::<DRAW_OP_FLOATS>().copied(),
        ),
    );
    true
}

fn collect_appendable_ink_strokes<'a>(
    retained: &RetainedSceneState,
    spatial: &SpatialIndex,
    doc: &'a canvas_sync::BoardDoc,
    deltas: &[canvas_sync::BoardDelta],
) -> Option<Vec<(u32, &'a Node, &'a InkStroke)>> {
    let mut min_rank = retained.static_rank_watermark();
    let mut out = Vec::new();
    for delta in deltas {
        if !delta.removed.is_empty() {
            return None;
        }
        for id in &delta.upserted {
            if retained.excluded_ids().contains(id) {
                return None;
            }
            let rank = spatial.rank_of(id)?;
            if (rank as usize) < min_rank {
                return None;
            }
            let node = doc.nodes.get(id)?;
            if node.parent.is_some() {
                return None;
            }
            let NodeKind::Ink(stroke) = &node.kind else {
                return None;
            };
            min_rank = (rank as usize).saturating_add(1);
            out.push((rank, node, stroke));
        }
    }
    Some(out)
}
