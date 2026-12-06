//! Typography and surface chrome styling for `NodeKind::Card` (both bordered cards and loose text).

use canvas_math::Oklch;
use serde::{Deserialize, Serialize};

/// Surface chrome for text/card nodes (`Card` box vs. borderless `Loose` canvas text).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardChrome {
    #[default]
    Card,
    Loose,
}

/// Geometric silhouette for framed `CardChrome::Card` nodes (`Rect`, `Ellipse`, `Diamond`).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardShape {
    #[default]
    Rect,
    Ellipse,
    Diamond,
}

impl CardShape {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Rect => "rect",
            Self::Ellipse => "ellipse",
            Self::Diamond => "diamond",
        }
    }

    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "rect" | "rectangle" | "square" => Some(Self::Rect),
            "ellipse" | "circle" | "oval" => Some(Self::Ellipse),
            "diamond" | "rhombus" => Some(Self::Diamond),
            _ => None,
        }
    }

    /// Shader shape code encoded into `RectInstance.params.w = shape_code * 2 + hollow_bit`.
    #[must_use]
    pub const fn shader_code(self) -> f32 {
        match self {
            Self::Rect => 0.0,
            Self::Ellipse => 1.0,
            Self::Diamond => 2.0,
        }
    }
}

/// Optional explicit outline stroke for `CardChrome::Card` (supports colored/outlined callout boxes).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CardStroke {
    pub color: Oklch,
    pub width: f32,
}

impl CardStroke {
    #[must_use]
    pub const fn new(color: Oklch, width: f32) -> Self {
        Self { color, width }
    }

    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.color.l.is_finite()
            && self.color.c.is_finite()
            && self.color.h.is_finite()
            && self.color.a.is_finite()
            && self.width.is_finite()
            && self.width > 0.0
    }
}

/// Figma-style text sizing mode (`AutoWidth` hugs lines, `AutoHeight` wraps at width, `Fixed` explicit).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextSizing {
    #[default]
    AutoHeight,
    AutoWidth,
    Fixed,
}

/// Horizontal text alignment inside cards and loose text nodes.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
    Right,
}

/// Vertical text alignment inside framed cards and shapes (`Top` for notes, `Middle` for shapes).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextVerticalAlign {
    #[default]
    Top,
    Middle,
    Bottom,
}

/// Curated 5-voice typography set shared across Web (`@context/ui-theme`) and iPad.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextFont {
    #[default]
    Serif,
    Sans,
    Rounded,
    Sketch,
    Mono,
}

/// Styling properties for `NodeKind::Card` (backwards-compatible via `#[serde(default)]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CardStyle {
    #[serde(default)]
    pub chrome: CardChrome,
    #[serde(default)]
    pub sizing: TextSizing,
    #[serde(default)]
    pub align: TextAlign,
    #[serde(default)]
    pub vertical_align: TextVerticalAlign,
    #[serde(default)]
    pub font: TextFont,
    #[serde(default = "default_font_size")]
    pub base_font_size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<Oklch>,
    #[serde(default)]
    pub shape: CardShape,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke: Option<CardStroke>,
}

/// Legacy serde deserialization fallback for persisted cards created before `base_font_size` defaulted to 16pt.
const fn default_font_size() -> f64 {
    14.0
}

/// Default font size for newly created cards and loose text (matches `FigJam` `Small = 16pt`).
pub const DEFAULT_NEW_TEXT_FONT_SIZE: f64 = 16.0;

impl Default for CardStyle {
    fn default() -> Self {
        Self {
            chrome: CardChrome::Card,
            sizing: TextSizing::AutoHeight,
            align: TextAlign::Left,
            vertical_align: TextVerticalAlign::Top,
            font: TextFont::Serif,
            base_font_size: default_font_size(),
            text_color: None,
            shape: CardShape::Rect,
            stroke: None,
        }
    }
}

impl CardStyle {
    /// Default style for newly created cards (`S` 16pt, matching `FigJam` sticky/card scale).
    #[must_use]
    pub const fn card() -> Self {
        Self {
            chrome: CardChrome::Card,
            sizing: TextSizing::AutoHeight,
            align: TextAlign::Left,
            vertical_align: TextVerticalAlign::Top,
            font: TextFont::Serif,
            base_font_size: DEFAULT_NEW_TEXT_FONT_SIZE,
            text_color: None,
            shape: CardShape::Rect,
            stroke: None,
        }
    }

    /// Loose borderless canvas text (`T` tool) defaulting to `AutoWidth` and `S` 16pt.
    #[must_use]
    pub const fn loose(sizing: TextSizing) -> Self {
        Self {
            chrome: CardChrome::Loose,
            sizing,
            align: TextAlign::Left,
            vertical_align: TextVerticalAlign::Top,
            font: TextFont::Sans,
            base_font_size: DEFAULT_NEW_TEXT_FONT_SIZE,
            text_color: None,
            shape: CardShape::Rect,
            stroke: None,
        }
    }
}
