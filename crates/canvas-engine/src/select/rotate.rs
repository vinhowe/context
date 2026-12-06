use super::drag::collect_selected_originals;
use crate::CanvasEngine;
use crate::geometry::{
    LayoutHook, effective_node_bounds_with_layout, rect_center, rotate_node_with_eff,
};
use crate::state::{RotatingState, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeMap;

pub(super) fn pointer_move_rotate(
    engine: &mut CanvasEngine,
    rot: &RotatingState,
    world: Vec2,
    shift: bool,
) {
    let angle = (world.y - rot.pivot_world.y).atan2(world.x - rot.pivot_world.x);
    let mut delta = angle - rot.start_angle;
    if shift {
        let step = core::f64::consts::FRAC_PI_6 * 0.5;
        delta = (delta / step).round() * step;
    }
    let font_gen = engine.fonts.generation();
    apply_rotate_preview(
        &mut engine.sync.view_doc,
        (&engine.sync.text, Some((&engine.layout_runtime, font_gen))),
        &rot.originals,
        rot.pivot_world,
        delta,
    );
    if let ToolState::Rotating(r) = &mut engine.tool {
        r.delta_rad = delta;
    }
}

pub(super) fn begin_rotate(
    engine: &mut CanvasEngine,
    box_world: Rect,
    start_world: Vec2,
    cursor_base_rad: Option<f64>,
) {
    let originals = collect_selected_originals(engine, false);
    if originals.is_empty() {
        return;
    }
    let pivot = rect_center(box_world);
    let start_angle = (start_world.y - pivot.y).atan2(start_world.x - pivot.x);
    engine.tool = ToolState::Rotating(RotatingState {
        pivot_world: pivot,
        start_angle,
        delta_rad: 0.0,
        cursor_base_rad,
        originals,
    });
}

pub(crate) fn apply_rotate_preview(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    originals: &BTreeMap<NodeId, Node>,
    pivot: Vec2,
    delta_rad: f64,
) {
    let (text, layout) = text_and_layout;
    let orig_effs: Vec<(&NodeId, &Node, Rect)> = originals
        .iter()
        .map(|(id, orig)| {
            let eff = match orig.kind {
                NodeKind::Ink(_) | NodeKind::Connector { .. } => orig.bounds,
                _ => effective_node_bounds_with_layout(doc, text, orig, layout),
            };
            (id, orig, eff)
        })
        .collect();
    for (id, orig, eff) in orig_effs {
        let mut next = orig.clone();
        rotate_node_with_eff(&mut next, orig, eff, (pivot, delta_rad));
        doc.nodes.insert(id.clone(), next);
    }
}
