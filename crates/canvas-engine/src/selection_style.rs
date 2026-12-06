use crate::CanvasEngine;
use crate::geometry::{descendants_of, effective_card_size};
use crate::state::ToolState;
use canvas_math::Oklch;
use canvas_schema::{
    CardChrome, CardStyle, Command, ConnectorCap, InkStroke, Node, NodeId, NodeKind, TextAlign,
    TextFont, TextSizing,
};
use canvas_sync::TextCrdt;
use serde::{Serialize, Serializer};
use std::collections::BTreeSet;

#[path = "style_schema.rs"]
pub mod style_schema;

use style_schema::{TEXT_FONT_SIZE_MAX_PX, TEXT_FONT_SIZE_MIN_PX};

const FLOAT_EPS_F64: f64 = 1e-3;
const FLOAT_EPS_F32: f32 = 1e-3;
const HUE_EPS_DEG: f32 = 0.5;

/// Canonical per-property multi-selection state: `Same(value)` when every applicable
/// selected node agrees, or `Mixed` when at least two applicable nodes disagree.
///
/// Serializes as `T | null` so Web and iPad shells receive a compact, unambiguous
/// wire representation inside non-null `active_*_style` projections.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropertyState<T> {
    Same(T),
    Mixed,
}

impl<T> PropertyState<T> {
    #[must_use]
    pub const fn as_same(&self) -> Option<&T> {
        match self {
            Self::Same(v) => Some(v),
            Self::Mixed => None,
        }
    }

    #[must_use]
    pub const fn is_mixed(&self) -> bool {
        matches!(self, Self::Mixed)
    }
}

impl<T: Serialize> Serialize for PropertyState<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Same(v) => serializer.serialize_some(v),
            Self::Mixed => serializer.serialize_none(),
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
enum PropertyFold<T> {
    #[default]
    Empty,
    State(PropertyState<T>),
}

impl<T: Copy> PropertyFold<T> {
    fn push(&mut self, value: T, eq: impl FnOnce(T, T) -> bool) {
        match self {
            Self::Empty => *self = Self::State(PropertyState::Same(value)),
            Self::State(PropertyState::Same(existing)) if !eq(*existing, value) => {
                *self = Self::State(PropertyState::Mixed);
            }
            Self::State(_) => {}
        }
    }

    fn push_eq(&mut self, value: T)
    where
        T: PartialEq,
    {
        self.push(value, |a, b| a == b);
    }

    fn finish(self) -> Option<PropertyState<T>> {
        match self {
            Self::Empty => None,
            Self::State(state) => Some(state),
        }
    }
}

fn approx_eq_f64(a: f64, b: f64) -> bool {
    (a - b).abs() < FLOAT_EPS_F64
}

fn approx_eq_f32(a: f32, b: f32) -> bool {
    (a - b).abs() < FLOAT_EPS_F32
}

pub(crate) fn oklch_eq(a: Oklch, b: Oklch) -> bool {
    if (a.l - b.l).abs() >= FLOAT_EPS_F32
        || (a.c - b.c).abs() >= FLOAT_EPS_F32
        || (a.a - b.a).abs() >= FLOAT_EPS_F32
    {
        return false;
    }
    if a.c.max(b.c) < FLOAT_EPS_F32 {
        return true;
    }
    let delta = (a.h - b.h).rem_euclid(360.0);
    delta.min(360.0 - delta) < HUE_EPS_DEG
}

/// Aggregated typography state projected when the selection includes one or more cards/loose text nodes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct TextStyleView {
    pub sizing: PropertyState<TextSizing>,
    pub align: PropertyState<TextAlign>,
    pub font: PropertyState<TextFont>,
    pub base_font_size: PropertyState<f64>,
}

/// Aggregated ink style projected when the selection includes one or more ink strokes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct InkStyleView {
    pub color: PropertyState<Oklch>,
    pub base_width: PropertyState<f32>,
}

/// Aggregated section style projected when the selection includes one or more `Section` nodes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SectionStyleView {
    pub fill: PropertyState<Oklch>,
}

/// Aggregated connector style projected when the selection includes one or more `Connector` nodes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ConnectorStyleView {
    pub color: PropertyState<Oklch>,
    pub width: PropertyState<f32>,
    pub start_cap: PropertyState<ConnectorCap>,
    pub end_cap: PropertyState<ConnectorCap>,
}

/// Canonical set of nodes targeted by selection style inspection and mutations.
/// Expands selected `NodeKind::Group` containers into their descendants, while leaving
/// `NodeKind::Section` unexpanded so tinting a section never alters cards inside it.
#[must_use]
pub(crate) fn selected_style_target_ids(engine: &CanvasEngine) -> BTreeSet<NodeId> {
    if let ToolState::EditingText { node_id, .. } = &engine.tool {
        return BTreeSet::from([node_id.clone()]);
    }
    let mut ids = BTreeSet::new();
    for id in &engine.selection {
        let Some(node) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        ids.insert(id.clone());
        if matches!(node.kind, NodeKind::Group) {
            ids.extend(descendants_of(&engine.sync.view_doc, id));
        }
    }
    ids
}

pub(crate) fn is_selection_style_active(engine: &CanvasEngine) -> bool {
    !engine.selection.is_empty() && !matches!(engine.tool, ToolState::EditingText { .. })
}

fn fold_selected_nodes<A: Default>(
    engine: &CanvasEngine,
    mut step: impl FnMut(&mut A, &Node),
) -> A {
    let mut acc = A::default();
    for id in selected_style_target_ids(engine) {
        if let Some(node) = engine.sync.view_doc.nodes.get(&id) {
            step(&mut acc, node);
        }
    }
    acc
}

fn fold_active_property<T: Copy>(
    engine: &CanvasEngine,
    extract: impl Fn(&Node) -> Option<T>,
    eq: impl Fn(T, T) -> bool,
) -> Option<PropertyState<T>> {
    if !is_selection_style_active(engine) {
        return None;
    }
    fold_selected_nodes(engine, |fold: &mut PropertyFold<T>, node| {
        if let Some(val) = extract(node) {
            fold.push(val, &eq);
        }
    })
    .finish()
}

/// Clone and mutate every matching targeted selection node atomically via `Command::UpdateNodes`.
pub(crate) fn mutate_selected_nodes(
    engine: &mut CanvasEngine,
    mut pred: impl FnMut(&Node) -> bool,
    mut mutate: impl FnMut(&CanvasEngine, &mut Node) -> bool,
) {
    let updated: Vec<Node> = selected_style_target_ids(engine)
        .into_iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(&id))
        .filter(|existing| pred(existing))
        .filter_map(|existing| {
            let mut next = existing.clone();
            mutate(engine, &mut next).then_some(next)
        })
        .collect();
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

#[must_use]
pub(crate) fn aggregate_text_style(engine: &CanvasEngine) -> Option<TextStyleView> {
    let (sizing, align, font, base_font_size) = fold_selected_nodes(
        engine,
        |(sizing, align, font, size): &mut (
            PropertyFold<_>,
            PropertyFold<_>,
            PropertyFold<_>,
            PropertyFold<_>,
        ),
         node| {
            if let NodeKind::Card { style, .. } = &node.kind {
                sizing.push_eq(style.sizing);
                align.push_eq(style.align);
                font.push_eq(style.font);
                size.push(style.base_font_size, approx_eq_f64);
            }
        },
    );
    Some(TextStyleView {
        sizing: sizing.finish()?,
        align: align.finish()?,
        font: font.finish()?,
        base_font_size: base_font_size.finish()?,
    })
}

#[must_use]
pub fn selected_text_style(engine: &CanvasEngine) -> Option<TextStyleView> {
    is_selection_style_active(engine)
        .then(|| aggregate_text_style(engine))
        .flatten()
}

#[must_use]
pub fn selected_ink_style(engine: &CanvasEngine) -> Option<InkStyleView> {
    if !is_selection_style_active(engine) {
        return None;
    }
    let (color, base_width) = fold_selected_nodes(
        engine,
        |(color, width): &mut (PropertyFold<_>, PropertyFold<_>), node| {
            if let NodeKind::Ink(stroke) = &node.kind {
                color.push(stroke.color, oklch_eq);
                width.push(stroke.base_width, approx_eq_f32);
            }
        },
    );
    Some(InkStyleView {
        color: color.finish()?,
        base_width: base_width.finish()?,
    })
}

#[must_use]
pub fn selected_section_style(engine: &CanvasEngine) -> Option<SectionStyleView> {
    let fill = fold_active_property(
        engine,
        |node| match &node.kind {
            NodeKind::Section { fill, .. } => Some(*fill),
            _ => None,
        },
        oklch_eq,
    )?;
    Some(SectionStyleView { fill })
}

#[must_use]
pub(crate) fn aggregate_connector_style(engine: &CanvasEngine) -> Option<ConnectorStyleView> {
    let (color, width, start_cap, end_cap) = fold_selected_nodes(
        engine,
        |(color, width, start, end): &mut (
            PropertyFold<_>,
            PropertyFold<_>,
            PropertyFold<_>,
            PropertyFold<_>,
        ),
         node| {
            if let NodeKind::Connector {
                color: c,
                width: w,
                start_cap: sc,
                end_cap: ec,
                ..
            } = &node.kind
            {
                color.push(*c, oklch_eq);
                width.push(*w, approx_eq_f32);
                start.push_eq(*sc);
                end.push_eq(*ec);
            }
        },
    );
    Some(ConnectorStyleView {
        color: color.finish()?,
        width: width.finish()?,
        start_cap: start_cap.finish()?,
        end_cap: end_cap.finish()?,
    })
}

#[must_use]
pub fn selected_connector_style(engine: &CanvasEngine) -> Option<ConnectorStyleView> {
    is_selection_style_active(engine)
        .then(|| aggregate_connector_style(engine))
        .flatten()
}

/// Aggregated lock state projected when the selection targets one or more `Media` nodes.
#[must_use]
pub fn selected_media_lock(engine: &CanvasEngine) -> Option<PropertyState<bool>> {
    fold_active_property(
        engine,
        |node| match &node.kind {
            NodeKind::Media { is_locked, .. } => Some(*is_locked),
            _ => None,
        },
        |a, b| a == b,
    )
}

/// Aggregated aspect-ratio lock state projected when the selection targets resizable unlocked nodes.
#[must_use]
pub fn selected_aspect_lock(engine: &CanvasEngine) -> Option<PropertyState<bool>> {
    fold_active_property(
        engine,
        |node| (!node.is_locked() && node.supports_aspect_lock()).then(|| node.is_aspect_locked()),
        |a, b| a == b,
    )
}

/// Apply a style mutation across all currently targeted Card/Loose-Text nodes atomically.
pub fn mutate_selected_card_style(engine: &mut CanvasEngine, mut f: impl FnMut(&mut CardStyle)) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Card { .. }),
        |engine, next| {
            if let NodeKind::Card {
                text_key, style, ..
            } = &mut next.kind
            {
                f(style);
                let text = engine.sync.text.get_text(text_key);
                let laid = engine.layout_card(&text, next.bounds.width, style);
                let min_h = match style.chrome {
                    CardChrome::Card => next.bounds.height.max(130.0),
                    CardChrome::Loose => 0.0,
                };
                match style.sizing {
                    TextSizing::AutoWidth => {
                        next.bounds.width = laid.size_width;
                        next.bounds.height = laid.size_height.max(min_h);
                    }
                    TextSizing::AutoHeight => {
                        next.bounds.width = next.bounds.width.max(laid.size_width);
                        next.bounds.height = laid.size_height.max(min_h);
                    }
                    TextSizing::Fixed => {}
                }
            }
            true
        },
    );
}

pub fn set_selected_font(engine: &mut CanvasEngine, font: TextFont) {
    mutate_selected_card_style(engine, |style| style.font = font);
}

pub fn set_selected_align(engine: &mut CanvasEngine, align: TextAlign) {
    mutate_selected_card_style(engine, |style| style.align = align);
}

pub(crate) fn sanitize_oklch(color: Oklch) -> Option<Oklch> {
    if !(color.l.is_finite() && color.c.is_finite() && color.h.is_finite() && color.a.is_finite()) {
        return None;
    }
    Some(Oklch::new(
        color.l.clamp(0.0, 1.0),
        color.c.clamp(0.0, 1.0),
        color.h.rem_euclid(360.0),
        color.a.clamp(0.0, 1.0),
    ))
}

/// Switch Figma text sizing mode (`AutoWidth` | `AutoHeight` | `Fixed`) atomically across all
/// targeted Card/Loose-Text nodes without unexpected layout jumps:
/// - `AutoWidth -> AutoHeight / Fixed` and `AutoHeight -> Fixed` freeze current rendered bounds.
/// - `Fixed -> AutoHeight` preserves width and recomputes height from layout.
/// - `* -> AutoWidth` recomputes intrinsic width and height while honoring alignment anchor.
pub fn set_selected_text_sizing(engine: &mut CanvasEngine, sizing: TextSizing) {
    mutate_selected_nodes(
        engine,
        |n| matches!(&n.kind, NodeKind::Card { style, .. } if style.sizing != sizing),
        |engine, next| {
            let NodeKind::Card {
                text_key, style, ..
            } = &mut next.kind
            else {
                return false;
            };
            let old_style = *style;
            let text = engine.sync.text.get_text(text_key);
            let prev_layout = engine.layout_card(&text, next.bounds.width, &old_style);
            let (prev_w, prev_h) = effective_card_size(next.bounds, old_style, &prev_layout);
            style.sizing = sizing;
            match sizing {
                TextSizing::Fixed => {
                    next.bounds.width = prev_w;
                    next.bounds.height = prev_h;
                }
                TextSizing::AutoHeight => {
                    let laid = engine.layout_card(&text, prev_w, style);
                    next.bounds.width = prev_w.max(laid.size_width);
                    next.bounds.height = match style.chrome {
                        CardChrome::Loose => laid.size_height,
                        CardChrome::Card if old_style.sizing == TextSizing::AutoWidth => {
                            prev_h.max(laid.size_height)
                        }
                        CardChrome::Card => laid.size_height.max(130.0),
                    };
                }
                TextSizing::AutoWidth => {
                    let laid = engine.layout_card(&text, prev_w, style);
                    let dw = laid.size_width - prev_w;
                    if dw.abs() >= 0.25 {
                        match style.align {
                            TextAlign::Left => {}
                            TextAlign::Center => next.bounds.x -= dw * 0.5,
                            TextAlign::Right => next.bounds.x -= dw,
                        }
                    }
                    next.bounds.width = laid.size_width;
                    next.bounds.height = match style.chrome {
                        CardChrome::Loose => laid.size_height,
                        CardChrome::Card => laid.size_height.max(130.0),
                    };
                }
            }
            true
        },
    );
}

/// Set an explicit base font size (`10..=128` px) atomically across all targeted Card/Loose-Text nodes.
pub fn set_selected_text_size(engine: &mut CanvasEngine, size_px: f64) {
    if !size_px.is_finite() {
        return;
    }
    let clamped = size_px.clamp(TEXT_FONT_SIZE_MIN_PX, TEXT_FONT_SIZE_MAX_PX);
    if aggregate_text_style(engine).is_none_or(|s| {
        s.base_font_size
            .as_same()
            .is_some_and(|&v| approx_eq_f64(v, clamped))
    }) {
        return;
    }
    mutate_selected_card_style(engine, |style| style.base_font_size = clamped);
}

pub fn adjust_selected_font_size(engine: &mut CanvasEngine, delta_px: f64) {
    if !delta_px.is_finite() {
        return;
    }
    mutate_selected_card_style(engine, |style| {
        style.base_font_size =
            (style.base_font_size + delta_px).clamp(TEXT_FONT_SIZE_MIN_PX, TEXT_FONT_SIZE_MAX_PX);
    });
}

fn mutate_selected_ink(engine: &mut CanvasEngine, mut f: impl FnMut(&mut InkStroke)) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Ink(_)),
        |_, next| {
            if let NodeKind::Ink(stroke) = &mut next.kind {
                f(stroke);
                next.bounds = crate::ink::stroke_bounds(stroke);
            }
            true
        },
    );
}

pub fn set_selected_ink_color(engine: &mut CanvasEngine, color: Oklch) {
    if let Some(clean) = sanitize_oklch(color) {
        mutate_selected_ink(engine, |stroke| stroke.color = clean);
    }
}

pub fn adjust_selected_ink_width(engine: &mut CanvasEngine, delta: f32) {
    if delta.is_finite() {
        mutate_selected_ink(engine, |stroke| {
            stroke.base_width = (stroke.base_width + delta).clamp(1.0, 24.0);
        });
    }
}

/// Recolor targeted Sections atomically (preserving gentle `FigJam` translucent tint alpha).
pub fn set_selection_section_fill(engine: &mut CanvasEngine, color: Oklch) {
    let Some(clean) = sanitize_oklch(color) else {
        return;
    };
    let fill = Oklch::new(clean.l, clean.c, clean.h, 0.16);
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Section { .. }),
        |_, next| {
            if let NodeKind::Section { fill: f, .. } = &mut next.kind {
                *f = fill;
            }
            true
        },
    );
}

/// Recolor targeted Connectors atomically.
pub fn set_selection_connector_color(engine: &mut CanvasEngine, color: Oklch) {
    if let Some(clean) = sanitize_oklch(color) {
        mutate_selected_connectors(engine, |c, _, _, _| *c = clean);
    }
}

/// Adjust stroke width across targeted Connectors (`1..=12`).
pub fn adjust_selection_connector_width(engine: &mut CanvasEngine, delta: f32) {
    if delta.is_finite() {
        mutate_selected_connectors(engine, |_, w, _, _| *w = (*w + delta).clamp(1.0, 12.0));
    }
}

/// Set start & end arrowheads uniformly across all targeted Connectors atomically.
pub fn set_selection_connector_caps(
    engine: &mut CanvasEngine,
    start_cap: ConnectorCap,
    end_cap: ConnectorCap,
) {
    mutate_selected_connectors(engine, |_, _, s_cap, e_cap| {
        *s_cap = start_cap;
        *e_cap = end_cap;
    });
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

fn mutate_selected_connectors(
    engine: &mut CanvasEngine,
    mut f: impl FnMut(&mut Oklch, &mut f32, &mut ConnectorCap, &mut ConnectorCap),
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
                ..
            } = &mut next.kind
            {
                f(color, width, start_cap, end_cap);
            }
            true
        },
    );
}
