use crate::CanvasEngine;
use crate::selection_style::{
    PropertyState, approx_eq_f32, fold_style_view, mutate_selected_nodes, oklch_eq, sanitize_oklch,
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

#[must_use]
pub(crate) fn aggregate_connector_style(engine: &CanvasEngine) -> Option<ConnectorStyleView> {
    fold_style_view!(
        engine,
        ConnectorStyleView,
        NodeKind::Connector { color, width, start_cap, end_cap, routing, .. } => {
            color: *color => oklch_eq,
            width: *width => approx_eq_f32,
            start_cap: *start_cap,
            end_cap: *end_cap,
            routing: *routing,
        }
    )
}

impl CanvasEngine {
    /// Recolor targeted Connectors atomically.
    pub fn set_selection_connector_color(&mut self, color: Oklch) {
        if let Some(clean) = sanitize_oklch(color) {
            mutate_selected_connectors(self, |fields| *fields.color = clean);
        }
    }

    /// Adjust stroke width across targeted Connectors (`1..=12`).
    pub fn adjust_selection_connector_width(&mut self, delta: f32) {
        if delta.is_finite() {
            mutate_selected_connectors(self, |fields| {
                *fields.width = (*fields.width + delta).clamp(1.0, 12.0);
            });
        }
    }

    /// Set start & end arrowheads uniformly across all targeted Connectors atomically.
    pub fn set_selection_connector_caps(&mut self, start_cap: ConnectorCap, end_cap: ConnectorCap) {
        mutate_selected_connectors(self, |fields| {
            *fields.start_cap = start_cap;
            *fields.end_cap = end_cap;
        });
    }

    /// Set routing mode (`Elbow` or `Straight`) across all targeted Connectors atomically.
    pub fn set_selection_connector_routing(&mut self, routing: ConnectorRouting) {
        mutate_selected_connectors(self, |fields| *fields.routing = routing);
    }

    /// Cycle arrowheads uniformly across targeted Connectors:
    /// `EndArrow -> BothArrows -> None -> EndArrow` (unifying mixed selections to `EndArrow` first).
    pub fn cycle_selection_connector_caps(&mut self) {
        let Some(style) = aggregate_connector_style(self) else {
            return;
        };
        let (ns, ne) = match (style.start_cap, style.end_cap) {
            (PropertyState::Same(ConnectorCap::None), PropertyState::Same(ConnectorCap::Arrow)) => {
                (ConnectorCap::Arrow, ConnectorCap::Arrow)
            }
            (
                PropertyState::Same(ConnectorCap::Arrow),
                PropertyState::Same(ConnectorCap::Arrow),
            ) => (ConnectorCap::None, ConnectorCap::None),
            _ => (ConnectorCap::None, ConnectorCap::Arrow),
        };
        self.set_selection_connector_caps(ns, ne);
    }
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
