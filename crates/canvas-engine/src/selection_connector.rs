use crate::CanvasEngine;
use crate::selection_style::{
    PropertyFold, PropertyState, approx_eq_f32, fold_selected_nodes, mutate_selected_nodes,
    oklch_eq, sanitize_oklch,
};
use canvas_math::Oklch;
use canvas_schema::{ConnectorCap, ConnectorRouting, NodeKind};
use serde::Serialize;

/// Aggregated connector style projected when the selection includes one or more `Connector` nodes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ConnectorStyleView {
    pub color: PropertyState<Oklch>,
    pub width: PropertyState<f32>,
    pub start_cap: PropertyState<ConnectorCap>,
    pub end_cap: PropertyState<ConnectorCap>,
    pub routing: PropertyState<ConnectorRouting>,
}

#[derive(Default)]
struct ConnectorStyleFold {
    color: PropertyFold<Oklch>,
    width: PropertyFold<f32>,
    start_cap: PropertyFold<ConnectorCap>,
    end_cap: PropertyFold<ConnectorCap>,
    routing: PropertyFold<ConnectorRouting>,
}

#[must_use]
pub(crate) fn aggregate_connector_style(engine: &CanvasEngine) -> Option<ConnectorStyleView> {
    let fold = fold_selected_nodes(engine, |acc: &mut ConnectorStyleFold, node| {
        if let NodeKind::Connector {
            color,
            width,
            start_cap,
            end_cap,
            routing,
            ..
        } = &node.kind
        {
            acc.color.push(*color, oklch_eq);
            acc.width.push(*width, approx_eq_f32);
            acc.start_cap.push_eq(*start_cap);
            acc.end_cap.push_eq(*end_cap);
            acc.routing.push_eq(*routing);
        }
    });
    Some(ConnectorStyleView {
        color: fold.color.finish()?,
        width: fold.width.finish()?,
        start_cap: fold.start_cap.finish()?,
        end_cap: fold.end_cap.finish()?,
        routing: fold.routing.finish()?,
    })
}

/// Recolor targeted Connectors atomically.
pub fn set_selection_connector_color(engine: &mut CanvasEngine, color: Oklch) {
    if let Some(clean) = sanitize_oklch(color) {
        mutate_selected_connectors(engine, |fields| *fields.color = clean);
    }
}

/// Adjust stroke width across targeted Connectors (`1..=12`).
pub fn adjust_selection_connector_width(engine: &mut CanvasEngine, delta: f32) {
    if delta.is_finite() {
        mutate_selected_connectors(engine, |fields| {
            *fields.width = (*fields.width + delta).clamp(1.0, 12.0);
        });
    }
}

/// Set start & end arrowheads uniformly across all targeted Connectors atomically.
pub fn set_selection_connector_caps(
    engine: &mut CanvasEngine,
    start_cap: ConnectorCap,
    end_cap: ConnectorCap,
) {
    mutate_selected_connectors(engine, |fields| {
        *fields.start_cap = start_cap;
        *fields.end_cap = end_cap;
    });
}

/// Set routing mode (`Elbow` or `Straight`) across all targeted Connectors atomically.
pub fn set_selection_connector_routing(engine: &mut CanvasEngine, routing: ConnectorRouting) {
    mutate_selected_connectors(engine, |fields| *fields.routing = routing);
}

/// Cycle arrowheads uniformly across targeted Connectors:
/// `EndArrow -> BothArrows -> None -> EndArrow` (unifying mixed selections to `EndArrow` first).
pub fn cycle_selection_connector_caps(engine: &mut CanvasEngine) {
    let Some(style) = aggregate_connector_style(engine) else {
        return;
    };
    let (ns, ne) = match (style.start_cap, style.end_cap) {
        (PropertyState::Same(ConnectorCap::None), PropertyState::Same(ConnectorCap::Arrow)) => {
            (ConnectorCap::Arrow, ConnectorCap::Arrow)
        }
        (PropertyState::Same(ConnectorCap::Arrow), PropertyState::Same(ConnectorCap::Arrow)) => {
            (ConnectorCap::None, ConnectorCap::None)
        }
        _ => (ConnectorCap::None, ConnectorCap::Arrow),
    };
    set_selection_connector_caps(engine, ns, ne);
}

struct ConnectorStyleFields<'a> {
    color: &'a mut Oklch,
    width: &'a mut f32,
    start_cap: &'a mut ConnectorCap,
    end_cap: &'a mut ConnectorCap,
    routing: &'a mut ConnectorRouting,
}

fn mutate_selected_connectors(
    engine: &mut CanvasEngine,
    mut f: impl FnMut(ConnectorStyleFields<'_>),
) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Connector { .. }),
        |_, next| {
            if let NodeKind::Connector {
                color,
                width,
                start_cap,
                end_cap,
                routing,
                ..
            } = &mut next.kind
            {
                f(ConnectorStyleFields {
                    color,
                    width,
                    start_cap,
                    end_cap,
                    routing,
                });
            }
            true
        },
    );
}
