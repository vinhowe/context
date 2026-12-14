use super::rect_from_points;
use crate::CanvasEngine;
use crate::geometry::{
    LayoutHook, node_world_aabb_with_layout, polygon_aabb, polygon_intersects_node_with_layout,
    section_header_rect, selectable_unit_for,
};
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind, StylusSample};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;

fn marquee_hits_node(
    doc: &BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    node: &Node,
    start: Vec2,
    rect: Rect,
) -> bool {
    let (text, layout) = text_and_layout;
    if crate::selection_style::section_nested::is_node_masked(doc, node) {
        return false;
    }
    match node.kind {
        NodeKind::Group | NodeKind::Comment(_) => false,
        NodeKind::Section { .. } => {
            if section_header_rect(node).intersects(rect) {
                return true;
            }
            if node.bounds.contains_point(start) {
                return false;
            }
            let strictly_inside = rect.x > node.bounds.x
                && rect.y > node.bounds.y
                && rect.x + rect.width < node.bounds.x + node.bounds.width
                && rect.y + rect.height < node.bounds.y + node.bounds.height;
            !strictly_inside && node.bounds.intersects(rect)
        }
        _ => node_world_aabb_with_layout(doc, node, text, layout).intersects(rect),
    }
}

pub(super) fn pointer_move_marquee(engine: &mut CanvasEngine, world: Vec2) {
    let ToolState::Marquee {
        start_world,
        additive,
        deep,
        initial_selection,
        ..
    } = &engine.tool
    else {
        return;
    };
    let (start, add, is_deep, init) = (*start_world, *additive, *deep, initial_selection.clone());
    let rect = rect_from_points(start, world);
    let mut ranks = Vec::new();
    engine
        .scratch
        .spatial_index
        .query_area_ranks(&engine.sync.view_doc, rect, true, &mut ranks);
    let hook = Some(engine.layout_hook());
    let mut next_sel = if add { init.clone() } else { BTreeSet::new() };
    for &rank in &ranks {
        let Some(id) = engine.scratch.spatial_index.node_id_at(rank) else {
            continue;
        };
        let Some(node) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if !node.is_locked()
            && marquee_hits_node(
                &engine.sync.view_doc,
                (&engine.sync.text, hook),
                node,
                start,
                rect,
            )
        {
            let unit = if is_deep {
                node.id.clone()
            } else {
                selectable_unit_for(
                    &engine.sync.view_doc,
                    &node.id,
                    engine.entered_group.as_ref(),
                )
            };
            next_sel.insert(unit);
        }
    }
    engine.selection = next_sel;
    engine.tool = ToolState::Marquee {
        start_world: start,
        current_world: world,
        additive: add,
        deep: is_deep,
        initial_selection: init,
    };
}

pub(super) fn pointer_move_lasso(engine: &mut CanvasEngine, world: Vec2) {
    append_lasso_world_point(engine, world);
    evaluate_lasso_selection(engine);
}

/// Append all non-predicted coalesced stylus samples to the active lasso polygon before running one spatial query.
pub(crate) fn pointer_move_lasso_batch(engine: &mut CanvasEngine, samples: &[StylusSample]) {
    let mut appended = false;
    for s in samples {
        if s.is_predicted || !s.screen.is_finite() {
            continue;
        }
        let world = engine.camera.screen_to_world(s.screen);
        if crate::is_bounded_world(world) {
            append_lasso_world_point(engine, world);
            appended = true;
        }
    }
    if appended {
        evaluate_lasso_selection(engine);
    }
}

fn append_lasso_world_point(engine: &mut CanvasEngine, world: Vec2) {
    let min_step = (4.0 / Camera::clamped_zoom(engine.camera.zoom)).max(0.5);
    let min_step_sq = min_step * min_step;
    if let ToolState::Lasso { polygon_world, .. } = &mut engine.tool
        && polygon_world
            .last()
            .is_none_or(|prev| (world - *prev).length_sq() >= min_step_sq)
    {
        polygon_world.push(world);
    }
}

fn evaluate_lasso_selection(engine: &mut CanvasEngine) {
    let (poly, add, is_deep, init) = match &engine.tool {
        ToolState::Lasso {
            polygon_world,
            additive,
            deep,
            initial_selection,
        } => (
            polygon_world.clone(),
            *additive,
            *deep,
            initial_selection.clone(),
        ),
        _ => return,
    };
    let mut next_sel: BTreeSet<NodeId> = if add { init } else { BTreeSet::new() };
    if poly.len() >= 3
        && let Some(paabb) = polygon_aabb(&poly)
    {
        let mut ranks = Vec::new();
        engine.scratch.spatial_index.query_area_ranks(
            &engine.sync.view_doc,
            paabb,
            true,
            &mut ranks,
        );
        let hook = Some(engine.layout_hook());
        for &rank in &ranks {
            let Some(id) = engine.scratch.spatial_index.node_id_at(rank) else {
                continue;
            };
            let Some(node) = engine.sync.view_doc.nodes.get(id) else {
                continue;
            };
            if !node.is_locked()
                && !crate::selection_style::section_nested::is_node_masked(
                    &engine.sync.view_doc,
                    node,
                )
                && polygon_intersects_node_with_layout(
                    &engine.sync.view_doc,
                    &engine.sync.text,
                    node,
                    &poly,
                    hook,
                )
            {
                let unit = if is_deep {
                    node.id.clone()
                } else {
                    selectable_unit_for(
                        &engine.sync.view_doc,
                        &node.id,
                        engine.entered_group.as_ref(),
                    )
                };
                next_sel.insert(unit);
            }
        }
    }
    engine.selection = next_sel;
}
