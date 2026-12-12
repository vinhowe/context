#[path = "card_palette.rs"]
pub mod card_palette;

use canvas_layout::{
    CARD_SHAPE_PADDING, CardShapePaddingSpec, HEADING_SCALES, PROSE_LINE_HEIGHT_EM,
    TARGET_X_HEIGHT, VOICE_SPECS, VoiceSpec,
};
pub use card_palette::{
    CARD_FILL_DEFAULT, CARD_FILL_NONE, CARD_FILL_PRESETS, CardFillPreset, CardStyleView,
    card_shape_contains_local, node_local_contains, resolve_card_fill_oklch,
    resolve_card_stroke_oklch, resolve_card_text_oklch, selected_card_style,
};
use serde::Serialize;

pub const TEXT_FONT_SIZE_MIN_PX: f64 = 10.0;
pub const TEXT_FONT_SIZE_MAX_PX: f64 = 2048.0;

/// Canonical `FigJam`-style typography size preset exported from Rust to Web and iPad `SelectionBar`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct TextSizePreset {
    pub id: &'static str,
    pub short_label: &'static str,
    pub copy_id: &'static str,
    pub fallback_label: &'static str,
    pub size_px: f64,
}

/// Canonical ordered `FigJam` whiteboard text size presets (`Small` through `Extra large`).
pub const TEXT_SIZE_PRESETS: &[TextSizePreset] = &[
    TextSizePreset {
        id: "sm",
        short_label: "S",
        copy_id: "text_size.preset_sm",
        fallback_label: "Small",
        size_px: 16.0,
    },
    TextSizePreset {
        id: "md",
        short_label: "M",
        copy_id: "text_size.preset_md",
        fallback_label: "Medium",
        size_px: 24.0,
    },
    TextSizePreset {
        id: "lg",
        short_label: "L",
        copy_id: "text_size.preset_lg",
        fallback_label: "Large",
        size_px: 40.0,
    },
    TextSizePreset {
        id: "xl",
        short_label: "XL",
        copy_id: "text_size.preset_xl",
        fallback_label: "Extra large",
        size_px: 64.0,
    },
];

/// Canonical style schema exported once at runtime from Rust to Web (WASM) and iPad (FFI).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct StyleSchema {
    pub text_font_size_min_px: f64,
    pub text_font_size_max_px: f64,
    pub text_size_presets: &'static [TextSizePreset],
    pub target_x_height: f64,
    pub prose_line_height_em: f64,
    pub heading_scales: [f64; 3],
    pub voices: &'static [VoiceSpec],
    pub card_fill_presets: &'static [CardFillPreset],
    pub card_shape_padding: CardShapePaddingSpec,
}

pub const STYLE_SCHEMA: StyleSchema = StyleSchema {
    text_font_size_min_px: TEXT_FONT_SIZE_MIN_PX,
    text_font_size_max_px: TEXT_FONT_SIZE_MAX_PX,
    text_size_presets: TEXT_SIZE_PRESETS,
    target_x_height: TARGET_X_HEIGHT,
    prose_line_height_em: PROSE_LINE_HEIGHT_EM,
    heading_scales: HEADING_SCALES,
    voices: VOICE_SPECS,
    card_fill_presets: CARD_FILL_PRESETS,
    card_shape_padding: CARD_SHAPE_PADDING,
};

/// Serialize canonical `STYLE_SCHEMA` to JSON for Web/iPad runtime hydration.
#[must_use]
pub fn style_schema_json() -> String {
    serde_json::to_string(&STYLE_SCHEMA).unwrap_or_else(|_| "{}".to_owned())
}
