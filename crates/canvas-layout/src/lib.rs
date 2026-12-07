//! Portable Markdown + LaTeX layout engine (`pulldown-cmark` + `parley` + `RaTeX`).
//! Deterministic across Linux server, Web WASM, and iPad Swift/Metal — zero layout backflow.

mod font_assets;
mod inline_decor;
mod markdown;
mod math;
mod math_segments;
mod metrics;
mod parley_shaper;
mod ratex_adapter;
mod shaped_types;
mod source_lines;

pub use font_assets::{
    FALLBACK_SCRIPT_ARABIC, FALLBACK_SCRIPT_CJK, FALLBACK_SCRIPT_DEVANAGARI, FALLBACK_SCRIPT_EMOJI,
    FALLBACK_SCRIPT_HEBREW, FALLBACK_SCRIPT_OTHER_NON_LATIN, FALLBACK_SCRIPT_THAI,
    detect_font_script_mask, is_math_font_key, native_fallback_blobs,
    needed_scripts_in_parley_layout, script_mask_for_char, strip_ttf_suffix, voice_family_name,
    voice_font_override,
};
pub use inline_decor::{InlineTextDecor, LayoutLink, extract_http_host, is_safe_http_url};
pub use markdown::{
    CardLayout, LayoutPill, LayoutRule, LayoutRun, RunKind, SourceGlyphBox, layout_card_markdown,
    layout_card_styled, layout_card_styled_with_context, layout_card_styled_with_math,
    layout_card_with_math,
};
pub use math::{
    MathGlyphItem, MathLayout, MathLayouter, MathPathItem, MathRectItem, MathRule, MathRun,
    MathStrokeSegment,
};
pub use metrics::{
    CARD_SHAPE_PADDING, CardShapePaddingSpec, HEADING_SCALES, PROSE_LINE_HEIGHT_EM,
    TARGET_X_HEIGHT, VOICE_SPECS, VoiceSpec, baseline_from_top, baseline_from_top_for_font,
    card_padding, card_padding_for_width, card_vertical_offset, heading_scale, optical_font_size,
    resolve_run_voice, voice_cap_height, voice_scale, voice_spec, voice_vertical_metrics,
    voice_x_height,
};
pub use parley_shaper::ParleyShaper;
pub use ratex_adapter::RatexMathLayouter;
pub use shaped_types::{FontBlobMap, ShapedGlyph};
