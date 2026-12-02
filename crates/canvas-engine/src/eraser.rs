use crate::ink::stroke_bounds;
use crate::state::ActiveErase;
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    AtomicPatch, EraserMode, InkPointDelta, InkStroke, Node, NodeId, NodeKind, NodeOp,
};
use canvas_sync::BoardDoc;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy)]
struct AbsPoint {
    pos: Vec2,
    dt_ms: u32,
    pressure: f32,
    tilt_x: f32,
    tilt_y: f32,
}

/// Begin an eraser swipe at `world_pos` with a screen-consistent world radius and mode.
#[must_use]
pub fn begin_erase(world_pos: Vec2, radius_world: f64, mode: EraserMode) -> ActiveErase {
    ActiveErase {
        last_world: world_pos,
        radius_world: radius_world.max(1.0),
        mode,
        originals: BTreeMap::new(),
        created: BTreeSet::new(),
        pending_removals: BTreeSet::new(),
        fragment_sources: BTreeMap::new(),
        fragment_nodes: BTreeMap::new(),
    }
}

/// Sweep the eraser capsule from `erase.last_world` to `next_world`.
/// - `VectorSplit`: splits intersected strokes live at 120fps.
/// - `WholeStroke`: marks hit strokes in `pending_removals` so they dim during drag and delete on `PointerUp`.
pub fn sweep_erase(
    erase: &mut ActiveErase,
    doc: &mut BoardDoc,
    next_world: Vec2,
    mut alloc_id: impl FnMut() -> NodeId,
) {
    let seg_a = erase.last_world;
    let seg_b = next_world;
    erase.last_world = next_world;

    let aabb = segment_aabb(seg_a, seg_b, erase.radius_world);
    let candidate_ids: Vec<NodeId> = doc
        .nodes
        .iter()
        .filter_map(|(id, node)| {
            matches!(node.kind, NodeKind::Ink(_))
                .then_some(node.bounds.intersects(aabb))
                .filter(|hit| *hit)
                .map(|_| id.clone())
        })
        .collect();

    for id in candidate_ids {
        if erase.mode == EraserMode::WholeStroke && erase.pending_removals.contains(&id) {
            continue;
        }
        let Some(node) = doc.nodes.get(&id).cloned() else {
            continue;
        };
        let NodeKind::Ink(ref stroke) = node.kind else {
            continue;
        };
        let threshold = erase.radius_world + f64::from(stroke.base_width) * 0.5;
        if erase.mode == EraserMode::WholeStroke {
            if stroke_hits_segment(stroke, seg_a, seg_b, threshold) {
                erase.pending_removals.insert(id);
            }
            continue;
        }

        let Some(fragments) = split_ink_stroke(stroke, seg_a, seg_b, threshold) else {
            continue;
        };

        doc.nodes.remove(&id);
        let root_orig_id = if erase.created.remove(&id) {
            erase.fragment_nodes.remove(&id);
            erase
                .fragment_sources
                .remove(&id)
                .unwrap_or_else(|| id.clone())
        } else {
            erase
                .originals
                .entry(id.clone())
                .or_insert_with(|| node.clone());
            id
        };

        for frag in fragments {
            let new_id = alloc_id();
            let frag_node = Node {
                id: new_id.clone(),
                parent: node.parent.clone(),
                bounds: stroke_bounds(&frag),
                rotation_rad: 0.0,
                z_order: node.z_order.clone(),
                kind: NodeKind::Ink(frag),
                extra: BTreeMap::new(),
            };
            doc.nodes.insert(new_id.clone(), frag_node.clone());
            erase.created.insert(new_id.clone());
            erase
                .fragment_sources
                .insert(new_id.clone(), root_orig_id.clone());
            erase.fragment_nodes.insert(new_id, frag_node);
        }
        doc.revision = doc.revision.saturating_add(1);
    }
}

/// Commit any deferred whole-stroke removals and build one atomic `AtomicPatch` for `UndoStack`.
#[must_use]
pub fn finalize_erase_patch(erase: &ActiveErase, doc: &mut BoardDoc) -> Option<AtomicPatch> {
    let cap = erase.originals.len() + erase.created.len() + erase.pending_removals.len();
    if cap == 0 {
        return None;
    }
    let mut ops = Vec::with_capacity(cap);
    let mut inverse = Vec::with_capacity(cap);

    for id in &erase.pending_removals {
        if let Some(orig) = doc.nodes.remove(id) {
            ops.push(NodeOp::Remove(id.clone()));
            inverse.push(NodeOp::Upsert(orig));
            doc.revision = doc.revision.saturating_add(1);
        }
    }
    for (id, orig) in &erase.originals {
        ops.push(NodeOp::Remove(id.clone()));
        inverse.push(NodeOp::Upsert(orig.clone()));
    }
    for id in &erase.created {
        if let Some(frag) = doc.nodes.get(id) {
            ops.push(NodeOp::Upsert(frag.clone()));
            inverse.push(NodeOp::Remove(id.clone()));
        }
    }
    if ops.is_empty() {
        return None;
    }
    Some(AtomicPatch {
        ops,
        inverse,
        agent_turn: None,
    })
}

/// Roll back an in-flight eraser swipe cleanly on `PointerCancel`.
pub fn cancel_erase(erase: ActiveErase, doc: &mut BoardDoc) {
    for id in erase.created {
        doc.nodes.remove(&id);
    }
    for (id, mut orig) in erase.originals {
        if let Some(pid) = &orig.parent
            && !doc.nodes.contains_key(pid)
        {
            orig.parent = None;
        }
        doc.nodes.insert(id, orig);
    }
}

/// Fast early-exit hit test for `EraserMode::WholeStroke`.
fn stroke_hits_segment(stroke: &InkStroke, ea: Vec2, eb: Vec2, radius: f64) -> bool {
    let r_sq = radius * radius;
    let mut prev: Option<Vec2> = None;
    let mut cur = stroke.origin;
    for pt in &stroke.points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        if dist_point_to_seg_sq(cur, ea, eb) <= r_sq {
            return true;
        }
        if let Some(p) = prev
            && seg_dist_sq(p, cur, ea, eb) <= r_sq
        {
            return true;
        }
        prev = Some(cur);
    }
    false
}

/// Split `stroke` wherever its points or chords fall within `radius` of eraser segment `(ea, eb)`.
/// Returns `None` if the stroke was not hit at all; `Some(vec![])` if fully erased;
/// `Some(fragments)` if partially split into 1+ surviving sub-strokes.
fn split_ink_stroke(stroke: &InkStroke, ea: Vec2, eb: Vec2, radius: f64) -> Option<Vec<InkStroke>> {
    let abs_pts = decode_abs_points(stroke);
    if abs_pts.is_empty() {
        return None;
    }
    let r_sq = radius * radius;
    let mut hit_any = false;
    let mut runs: Vec<Vec<AbsPoint>> = Vec::new();
    let mut current: Vec<AbsPoint> = Vec::new();

    for (idx, pt) in abs_pts.iter().enumerate() {
        let pt_hit = dist_point_to_seg_sq(pt.pos, ea, eb) <= r_sq;
        let seg_hit = idx > 0
            && abs_pts
                .get(idx - 1)
                .is_some_and(|prev| seg_dist_sq(prev.pos, pt.pos, ea, eb) <= r_sq);

        if pt_hit {
            hit_any = true;
            flush_run(&mut current, &mut runs);
            continue;
        }
        if seg_hit {
            hit_any = true;
            flush_run(&mut current, &mut runs);
        }
        current.push(*pt);
    }
    flush_run(&mut current, &mut runs);

    if !hit_any {
        return None;
    }

    let fragments = runs
        .into_iter()
        .filter_map(|run| encode_fragment(stroke, &run))
        .collect();
    Some(fragments)
}

fn flush_run(current: &mut Vec<AbsPoint>, runs: &mut Vec<Vec<AbsPoint>>) {
    if !current.is_empty() {
        runs.push(core::mem::take(current));
    }
}

fn decode_abs_points(stroke: &InkStroke) -> Vec<AbsPoint> {
    let mut out = Vec::with_capacity(stroke.points.len());
    let mut cur = stroke.origin;
    for pt in &stroke.points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        out.push(AbsPoint {
            pos: cur,
            dt_ms: pt.dt_ms,
            pressure: pt.pressure,
            tilt_x: pt.tilt_x,
            tilt_y: pt.tilt_y,
        });
    }
    out
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "ink point deltas stored as f32"
)]
fn encode_fragment(template: &InkStroke, run: &[AbsPoint]) -> Option<InkStroke> {
    let first = run.first()?;
    let origin = first.pos;
    let mut points = Vec::with_capacity(run.len());
    points.push(InkPointDelta {
        dx: 0.0,
        dy: 0.0,
        dt_ms: 0,
        pressure: first.pressure,
        tilt_x: first.tilt_x,
        tilt_y: first.tilt_y,
    });
    let mut prev = origin;
    for pt in run.iter().skip(1) {
        let delta = pt.pos - prev;
        points.push(InkPointDelta {
            dx: delta.x as f32,
            dy: delta.y as f32,
            dt_ms: pt.dt_ms,
            pressure: pt.pressure,
            tilt_x: pt.tilt_x,
            tilt_y: pt.tilt_y,
        });
        prev = pt.pos;
    }
    Some(InkStroke {
        origin,
        created_at_ms: template.created_at_ms,
        color: template.color,
        base_width: template.base_width,
        points,
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    })
}

fn segment_aabb(a: Vec2, b: Vec2, pad: f64) -> Rect {
    let min_x = a.x.min(b.x) - pad;
    let min_y = a.y.min(b.y) - pad;
    let max_x = a.x.max(b.x) + pad;
    let max_y = a.y.max(b.y) + pad;
    Rect::new(min_x, min_y, max_x - min_x, max_y - min_y)
}

fn dist_point_to_seg_sq(p: Vec2, a: Vec2, b: Vec2) -> f64 {
    let ab = b - a;
    let ap = p - a;
    let len_sq = ab.x * ab.x + ab.y * ab.y;
    if len_sq <= 1e-12 {
        return ap.x * ap.x + ap.y * ap.y;
    }
    let t = ((ap.x * ab.x + ap.y * ab.y) / len_sq).clamp(0.0, 1.0);
    let dx = p.x - (a.x + ab.x * t);
    let dy = p.y - (a.y + ab.y * t);
    dx * dx + dy * dy
}

fn seg_dist_sq(p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2) -> f64 {
    if segments_intersect(p0, p1, q0, q1) {
        return 0.0;
    }
    dist_point_to_seg_sq(p0, q0, q1)
        .min(dist_point_to_seg_sq(p1, q0, q1))
        .min(dist_point_to_seg_sq(q0, p0, p1))
        .min(dist_point_to_seg_sq(q1, p0, p1))
}

fn segments_intersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> bool {
    let o1 = orient(a, b, c);
    let o2 = orient(a, b, d);
    let o3 = orient(c, d, a);
    let o4 = orient(c, d, b);
    (o1 * o2 < 0.0) && (o3 * o4 < 0.0)
}

fn orient(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}
