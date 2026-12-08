//! Dark-mode-adapted OKLCH card fill palette, shape/stroke rendering helpers,
//! and selection-style projection/mutations for framed `NodeKind::Card` nodes.

use crate::CanvasEngine;
use crate::frame::surface_oklch;
use crate::pack_viewport::foreground_oklch;
use crate::selection_style::{
    PropertyState, is_selection_style_active, mutate_selected_card_style, mutate_selected_nodes,
    oklch_eq, sanitize_oklch, selected_style_target_ids,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, CardShape, CardStroke, NodeKind};
use serde::Serialize;

/// Curated light/dark-adapted OKLCH card fill swatch exported in `STYLE_SCHEMA`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct CardFillPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub light: Oklch,
    pub dark: Oklch,
}

/// Default neutral card surface fill (adapts directly to `surface_oklch(is_dark)`).
pub const CARD_FILL_DEFAULT: Oklch = Oklch::new(0.98, 0.0, 0.0, 1.0);
/// Transparent card fill (used with `CardStyle::stroke` for outlined callout frames).
pub const CARD_FILL_NONE: Oklch = Oklch::new(0.0, 0.0, 0.0, 0.0);

/// Curated OKLCH card surface palette shared across Rust, Web, iPad, and `FigJam` import.
pub const CARD_FILL_PRESETS: &[CardFillPreset] = &[
    CardFillPreset {
        id: "default",
        label: "Default",
        light: CARD_FILL_DEFAULT,
        dark: Oklch::new(0.215, 0.0, 0.0, 1.0),
    },
    CardFillPreset {
        id: "none",
        label: "Transparent",
        light: CARD_FILL_NONE,
        dark: CARD_FILL_NONE,
    },
    CardFillPreset {
        id: "butter",
        label: "Yellow",
        light: Oklch::new(0.94, 0.095, 92.0, 1.0),
        dark: Oklch::new(0.32, 0.065, 88.0, 1.0),
    },
    CardFillPreset {
        id: "apricot",
        label: "Orange",
        light: Oklch::new(0.91, 0.095, 62.0, 1.0),
        dark: Oklch::new(0.32, 0.070, 58.0, 1.0),
    },
    CardFillPreset {
        id: "coral",
        label: "Red",
        light: Oklch::new(0.89, 0.088, 28.0, 1.0),
        dark: Oklch::new(0.31, 0.075, 25.0, 1.0),
    },
    CardFillPreset {
        id: "rose",
        label: "Pink",
        light: Oklch::new(0.90, 0.082, 344.0, 1.0),
        dark: Oklch::new(0.31, 0.070, 344.0, 1.0),
    },
    CardFillPreset {
        id: "lavender",
        label: "Purple",
        light: Oklch::new(0.89, 0.082, 302.0, 1.0),
        dark: Oklch::new(0.30, 0.068, 300.0, 1.0),
    },
    CardFillPreset {
        id: "sky",
        label: "Blue",
        light: Oklch::new(0.90, 0.075, 232.0, 1.0),
        dark: Oklch::new(0.30, 0.065, 236.0, 1.0),
    },
    CardFillPreset {
        id: "mint",
        label: "Green",
        light: Oklch::new(0.91, 0.082, 152.0, 1.0),
        dark: Oklch::new(0.30, 0.064, 154.0, 1.0),
    },
    CardFillPreset {
        id: "slate",
        label: "Slate",
        light: Oklch::new(0.90, 0.018, 255.0, 1.0),
        dark: Oklch::new(0.285, 0.016, 255.0, 1.0),
    },
];

/// Resolve a stored `NodeKind::Card.fill` into the active theme's OKLCH surface color.
/// Returns `None` for transparent fills (`alpha <= 0.01`).
#[must_use]
pub fn resolve_card_fill_oklch(fill: Oklch, is_dark: bool) -> Option<Oklch> {
    if !fill.a.is_finite() || fill.a <= 0.01 {
        return None;
    }
    let alpha = fill.a.clamp(0.0, 1.0);
    if !fill.l.is_finite() || !fill.c.is_finite() || !fill.h.is_finite() {
        return Some(surface_oklch(is_dark));
    }
    if fill.c < 0.01 {
        let base = surface_oklch(is_dark);
        return Some(Oklch::new(base.l, base.c, base.h, alpha));
    }
    for preset in CARD_FILL_PRESETS {
        if preset.id != "none" && oklch_eq(fill, preset.light) {
            let target = if is_dark { preset.dark } else { preset.light };
            return Some(Oklch::new(target.l, target.c, target.h, alpha));
        }
    }
    if is_dark && fill.l > 0.55 {
        let dark_l = 0.25 + (1.0 - fill.l).clamp(0.0, 0.5) * 0.22;
        let dark_c = (fill.c * 0.78).min(0.09);
        return Some(Oklch::new(dark_l, dark_c, fill.h.rem_euclid(360.0), alpha));
    }
    Some(Oklch::new(
        fill.l.clamp(0.0, 1.0),
        fill.c.clamp(0.0, 0.4),
        fill.h.rem_euclid(360.0),
        alpha,
    ))
}

/// Resolve an explicit card outline color for the active light/dark theme.
#[must_use]
pub fn resolve_card_stroke_oklch(color: Oklch, is_dark: bool) -> Oklch {
    if !color.l.is_finite() || !color.c.is_finite() || !color.h.is_finite() || !color.a.is_finite()
    {
        return foreground_oklch(is_dark);
    }
    if color.c < 0.015 {
        let adapted_l = if is_dark && color.l < 0.45 {
            (1.0 - color.l).clamp(0.55, 0.85)
        } else if !is_dark && color.l > 0.75 {
            (1.0 - color.l).clamp(0.20, 0.55)
        } else {
            color.l.clamp(0.0, 1.0)
        };
        return Oklch::new(adapted_l, 0.0, 0.0, color.a.clamp(0.0, 1.0));
    }
    let adapted_l = if is_dark {
        color.l.clamp(0.58, 0.82)
    } else {
        color.l.clamp(0.35, 0.68)
    };
    Oklch::new(
        adapted_l,
        color.c.clamp(0.0, 0.35),
        color.h.rem_euclid(360.0),
        color.a.clamp(0.0, 1.0),
    )
}

/// Resolve legible card foreground text color against an optional adapted card fill.
#[must_use]
pub fn resolve_card_text_oklch(
    resolved_fill: Option<Oklch>,
    explicit_text: Option<Oklch>,
    is_dark: bool,
) -> Oklch {
    if let Some(tc) = explicit_text {
        let on_dark = resolved_fill
            .filter(|f| f.a >= 0.4)
            .map_or(is_dark, |f| f.l < 0.58);
        return tc.adapt_for_theme(on_dark);
    }
    match resolved_fill {
        Some(f) if f.a >= 0.4 => {
            if f.l >= 0.58 {
                foreground_oklch(false)
            } else {
                foreground_oklch(true)
            }
        }
        _ => foreground_oklch(is_dark),
    }
}

/// Local-space point containment test for rectangular and shaped nodes (`Card`, `Section`, `Media`, `Widget`).
#[must_use]
pub fn node_local_contains(kind: &NodeKind, bounds: Rect, local: Vec2, pad: f64) -> bool {
    if let NodeKind::Card { style, .. } = kind
        && style.chrome == CardChrome::Card
    {
        return card_shape_contains_local(style.shape, bounds, local, pad);
    }
    (-pad..=bounds.width + pad).contains(&local.x)
        && (-pad..=bounds.height + pad).contains(&local.y)
}

/// Local-space point containment test honoring `CardShape` (`Rect`, `Ellipse`, `Diamond`).
#[must_use]
pub fn card_shape_contains_local(shape: CardShape, bounds: Rect, local: Vec2, pad: f64) -> bool {
    let hw = (bounds.width * 0.5).max(1.0) + pad;
    let hh = (bounds.height * 0.5).max(1.0) + pad;
    let lx = local.x - bounds.width * 0.5;
    let ly = local.y - bounds.height * 0.5;
    match shape {
        CardShape::Rect => lx.abs() <= hw && ly.abs() <= hh,
        CardShape::Ellipse => {
            let nx = lx / hw;
            let ny = ly / hh;
            nx * nx + ny * ny <= 1.0
        }
        CardShape::Diamond => (lx.abs() / hw) + (ly.abs() / hh) <= 1.0,
    }
}

/// Aggregated surface, shape, and outline state projected when selection includes framed `Card` nodes.
/// Transparent fill / absent stroke are encoded with `a == 0.0` (distinct from `null` = `Mixed`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct CardStyleView {
    pub fill: PropertyState<Oklch>,
    pub shape: PropertyState<CardShape>,
    pub vertical_align: PropertyState<canvas_schema::TextVerticalAlign>,
    pub stroke_color: PropertyState<Oklch>,
    pub stroke_width: PropertyState<f32>,
}

const NO_STROKE_COLOR: Oklch = Oklch::new(0.0, 0.0, 0.0, 0.0);

#[must_use]
pub fn selected_card_style(engine: &CanvasEngine) -> Option<CardStyleView> {
    if !is_selection_style_active(engine) {
        return None;
    }
    let mut fill: Option<PropertyState<Oklch>> = None;
    let mut shape: Option<PropertyState<CardShape>> = None;
    let mut vertical_align: Option<PropertyState<canvas_schema::TextVerticalAlign>> = None;
    let mut stroke_color: Option<PropertyState<Oklch>> = None;
    let mut stroke_width: Option<PropertyState<f32>> = None;

    for id in selected_style_target_ids(engine) {
        let Some(node) = engine.sync.view_doc.nodes.get(&id) else {
            continue;
        };
        let NodeKind::Card {
            fill: node_fill,
            style,
            ..
        } = &node.kind
        else {
            continue;
        };
        if style.chrome != CardChrome::Card {
            continue;
        }
        fold_prop(&mut fill, *node_fill, oklch_eq);
        fold_prop(&mut shape, style.shape, |a, b| a == b);
        fold_prop(&mut vertical_align, style.vertical_align, |a, b| a == b);
        let (sc, sw) = style
            .stroke
            .map_or((NO_STROKE_COLOR, 0.0), |st| (st.color, st.width));
        fold_prop(&mut stroke_color, sc, oklch_eq);
        fold_prop(&mut stroke_width, sw, |a, b| (a - b).abs() < 1e-3);
    }

    Some(CardStyleView {
        fill: fill?,
        shape: shape?,
        vertical_align: vertical_align?,
        stroke_color: stroke_color?,
        stroke_width: stroke_width?,
    })
}

fn fold_prop<T: Copy>(
    slot: &mut Option<PropertyState<T>>,
    value: T,
    eq: impl FnOnce(T, T) -> bool,
) {
    match slot {
        None => *slot = Some(PropertyState::Same(value)),
        Some(PropertyState::Same(existing)) if !eq(*existing, value) => {
            *slot = Some(PropertyState::Mixed);
        }
        Some(_) => {}
    }
}

/// Set fill across all selected framed `Card` nodes (`a <= 0.01` makes the fill transparent).
pub fn set_selection_card_fill(engine: &mut CanvasEngine, color: Oklch) {
    let clean = if color.a.is_finite() && color.a <= 0.01 {
        CARD_FILL_NONE
    } else {
        let Some(c) = sanitize_oklch(color) else {
            return;
        };
        c
    };
    mutate_selected_nodes(
        engine,
        |n| matches!(&n.kind, NodeKind::Card { style, .. } if style.chrome == CardChrome::Card),
        |_, next| {
            if let NodeKind::Card { fill, .. } = &mut next.kind {
                *fill = clean;
            }
            true
        },
    );
}

/// Set geometric shape (`Rect`, `Ellipse`, `Diamond`) across all selected framed `Card` nodes.
pub fn set_selection_card_shape(engine: &mut CanvasEngine, shape: CardShape) {
    mutate_selected_card_style(engine, |style| {
        if style.chrome == CardChrome::Card {
            style.shape = shape;
            if matches!(shape, CardShape::Ellipse | CardShape::Diamond) {
                style.vertical_align = canvas_schema::TextVerticalAlign::Middle;
            }
        }
    });
}

/// Set vertical text alignment (`Top`, `Middle`, `Bottom`) across all selected framed `Card` nodes.
pub fn set_selection_vertical_align(
    engine: &mut CanvasEngine,
    vertical_align: canvas_schema::TextVerticalAlign,
) {
    mutate_selected_card_style(engine, |style| {
        if style.chrome == CardChrome::Card {
            style.vertical_align = vertical_align;
        }
    });
}

/// Set or clear explicit outline stroke across all selected framed `Card` nodes.
/// Passing `color.a <= 0.01` or `width <= 0.0` clears `style.stroke` back to `None`.
pub fn set_selection_card_stroke(engine: &mut CanvasEngine, color: Oklch, width: f32) {
    let next_stroke =
        if !width.is_finite() || width <= 0.0 || !color.a.is_finite() || color.a <= 0.01 {
            None
        } else {
            let Some(clean) = sanitize_oklch(color) else {
                return;
            };
            Some(CardStroke::new(clean, width.clamp(1.0, 12.0)))
        };
    mutate_selected_card_style(engine, |style| {
        if style.chrome == CardChrome::Card {
            style.stroke = next_stroke;
        }
    });
}

impl CanvasEngine {
    /// Set surface fill across selected framed `Card` nodes (`a <= 0.01` = transparent).
    pub fn set_selection_card_fill(&mut self, color: Oklch) {
        set_selection_card_fill(self, color);
    }

    /// Set geometric shape (`Rect`, `Ellipse`, `Diamond`) across selected framed `Card` nodes.
    pub fn set_selection_card_shape(&mut self, shape: CardShape) {
        set_selection_card_shape(self, shape);
    }

    /// Set vertical text alignment (`Top`, `Middle`, `Bottom`) across selected framed `Card` nodes.
    pub fn set_selection_vertical_align(
        &mut self,
        vertical_align: canvas_schema::TextVerticalAlign,
    ) {
        set_selection_vertical_align(self, vertical_align);
    }

    /// Set or clear explicit outline stroke across selected framed `Card` nodes.
    pub fn set_selection_card_stroke(&mut self, color: Oklch, width: f32) {
        set_selection_card_stroke(self, color, width);
    }
}
