//! `parley 0.13.0` prose, heading, list, and inline-code text shaper.
//!
//! Applies explicit `FontInfoOverride` metadata for the 14 bundled voice `.ttf` assets, discovers
//! standard OS CJK/Arabic/Pan-Unicode/Emoji fallback fonts on native targets (`Linux`, `iPadOS`,
//! `macOS`) without requiring external system fontconfig bindings, and appends all non-voice
//! fallback families after the primary voice stack (so `wasm32` can also shape non-Latin scripts
//! whenever extra fallback fonts are registered).

use crate::markdown::{
    LayoutPill, LayoutRule, LayoutRun, PROSE_HALF_LEAD_EM, PROSE_LINE_HEIGHT_EM, RunKind,
    SourceGlyphBox, ceil_char_boundary, floor_char_boundary,
};
use crate::math::{MathGlyphItem, MathLayout, MathPathItem, MathRectItem, MathStrokeSegment};
use crate::metrics::{
    FontSpec, baseline_from_top_for_font, measure_text, optical_font_size, resolve_run_voice,
};
use canvas_math::Rect;
use canvas_schema::{CardStyle, TextAlign, TextFont, TextSizing};
use parley::fontique::{Blob, Collection, CollectionOptions, FontInfoOverride, SourceCache};
use parley::{
    Alignment, AlignmentOptions, FontContext, FontFamily, FontFamilyName, FontStyle, FontWeight,
    InlineBox, InlineBoxKind, LayoutContext, LineHeight, PositionedLayoutItem, StyleProperty,
    VerticalAlign,
};
use ratex_font::FontId;
use skrifa::{FontRef, MetadataProvider};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fmt;

/// Bitmask flags for unfulfilled non-Latin / emoji script classes requiring fallback fonts.
pub const FALLBACK_SCRIPT_CJK: u32 = 1 << 0;
pub const FALLBACK_SCRIPT_ARABIC: u32 = 1 << 1;
pub const FALLBACK_SCRIPT_EMOJI: u32 = 1 << 2;
pub const FALLBACK_SCRIPT_OTHER_NON_LATIN: u32 = 1 << 3;
pub const FALLBACK_SCRIPT_HEBREW: u32 = 1 << 4;
pub const FALLBACK_SCRIPT_THAI: u32 = 1 << 5;
pub const FALLBACK_SCRIPT_DEVANAGARI: u32 = 1 << 6;

/// Classify a Unicode scalar into the fallback script bitmask (`0` for ASCII/Latin/punctuation/control).
#[must_use]
pub fn script_mask_for_char(ch: char) -> u32 {
    if ch.is_ascii() || matches!(ch, '\u{200D}' | '\u{FE0E}' | '\u{FE0F}') {
        return 0;
    }
    let cp = u32::from(ch);
    if is_emoji_codepoint(cp) {
        return FALLBACK_SCRIPT_EMOJI;
    }
    if is_cjk_codepoint(cp) {
        return FALLBACK_SCRIPT_CJK;
    }
    match cp {
        0x0600..=0x06FF | 0x0750..=0x077F | 0x0870..=0x08FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF => {
            FALLBACK_SCRIPT_ARABIC
        }
        0x0590..=0x05FF => FALLBACK_SCRIPT_HEBREW,
        0x0E00..=0x0E7F => FALLBACK_SCRIPT_THAI,
        0x0900..=0x097F => FALLBACK_SCRIPT_DEVANAGARI,
        0x0370..=0x058F
        | 0x0700..=0x074F
        | 0x0780..=0x07BF
        | 0x0980..=0x0DFF
        | 0x0E80..=0x10FF
        | 0x1200..=0x137F
        | 0x1780..=0x17FF => FALLBACK_SCRIPT_OTHER_NON_LATIN,
        _ => 0,
    }
}

const fn is_emoji_codepoint(cp: u32) -> bool {
    matches!(
        cp,
        0x1F300..=0x1F64F
            | 0x1F680..=0x1F6FF
            | 0x1F900..=0x1F9FF
            | 0x1FA70..=0x1FAFF
            | 0x1F1E6..=0x1F1FF
            | 0x2600..=0x27BF
            | 0x231A..=0x23FA
            | 0x2B50
            | 0x2B55
            | 0x203C
            | 0x2049
            | 0x2139
            | 0x2194..=0x21AA
            | 0x25AA..=0x25FE
            | 0x2934..=0x2935
            | 0x3297
            | 0x3299
    )
}

const fn is_cjk_codepoint(cp: u32) -> bool {
    matches!(
        cp,
        0x1100..=0x11FF
            | 0x2E80..=0x33FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xA960..=0xA97F
            | 0xAC00..=0xD7FF
            | 0xF900..=0xFAFF
            | 0xFF01..=0xFFEF
            | 0x20000..=0x2FFFF
    )
}

/// Inspect a TrueType/OpenType font binary's `cmap` to determine which fallback script classes it covers.
#[must_use]
pub fn detect_font_script_mask(bytes: &[u8]) -> u32 {
    let Ok(font) = FontRef::from_index(bytes, 0) else {
        return 0;
    };
    let charmap = font.charmap();
    let has = |ch: char| charmap.map(ch).is_some_and(|gid| gid.to_u32() != 0);
    let mut mask = 0_u32;
    if has('中') || has('あ') || has('한') {
        mask |= FALLBACK_SCRIPT_CJK;
    }
    if has('م') {
        mask |= FALLBACK_SCRIPT_ARABIC;
    }
    if has('🚀') {
        mask |= FALLBACK_SCRIPT_EMOJI;
    }
    if has('Д') {
        mask |= FALLBACK_SCRIPT_OTHER_NON_LATIN;
    }
    if has('א') {
        mask |= FALLBACK_SCRIPT_HEBREW;
    }
    if has('ก') {
        mask |= FALLBACK_SCRIPT_THAI;
    }
    if has('अ') {
        mask |= FALLBACK_SCRIPT_DEVANAGARI;
    }
    mask
}

/// Scan a shaped `parley::Layout` for `.notdef` (`glyph_id == 0`) clusters and return the bitmask
/// of non-Latin / emoji scripts that lacked glyph coverage.
#[must_use]
pub fn needed_scripts_in_parley_layout(text: &str, layout: &parley::Layout<u32>) -> u32 {
    let mut mask = 0_u32;
    for line in layout.lines() {
        for item in line.items() {
            let PositionedLayoutItem::GlyphRun(gr) = item else {
                continue;
            };
            let style_idx = gr.style_index();
            for cluster in gr.run().visual_clusters() {
                if cluster.style_index() != style_idx {
                    continue;
                }
                if !cluster.glyphs().any(|g| g.id == 0) {
                    continue;
                }
                let range = cluster.text_range();
                if let Some(slice) = text.get(range.start..range.end) {
                    for ch in slice.chars() {
                        mask |= script_mask_for_char(ch);
                    }
                }
            }
        }
    }
    mask
}

/// Refcounted font blob table keyed by `fontique::Blob::id()` for system/fallback glyph lookup.
#[derive(Clone, Default)]
pub struct FontBlobMap(BTreeMap<u64, Blob<u8>>);

impl FontBlobMap {
    pub fn insert(&mut self, blob: &Blob<u8>) {
        self.0.entry(blob.id()).or_insert_with(|| blob.clone());
    }

    #[must_use]
    pub fn get(&self, blob_id: u64) -> Option<&Blob<u8>> {
        self.0.get(&blob_id)
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl fmt::Debug for FontBlobMap {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FontBlobMap")
            .field("len", &self.0.len())
            .finish()
    }
}

impl PartialEq for FontBlobMap {
    fn eq(&self, other: &Self) -> bool {
        self.0.keys().eq(other.0.keys())
    }
}

/// Single shaped glyph emitted by `parley` in card-local coordinates.
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedGlyph {
    pub blob_id: u64,
    pub font_index: u32,
    pub normalized_coords: Vec<i16>,
    pub glyph_id: u32,
    /// Card-local baseline-origin X (px).
    pub x: f64,
    /// Card-local baseline-origin Y (px, y-down).
    pub y: f64,
    pub font_size: f32,
    pub advance: f32,
    pub kind: RunKind,
}

/// Piece of an inline Markdown paragraph/heading/list item passed into [`ParleyShaper`].
#[derive(Debug, Clone)]
pub enum InlinePiece {
    Text {
        text: String,
        byte_start: usize,
        byte_end: usize,
        font_size: f64,
        kind: RunKind,
        bold: bool,
        italic: bool,
    },
    InlineCode {
        code: String,
        byte_start: usize,
        byte_end: usize,
        font_size: f64,
    },
    InlineMath {
        laid: MathLayout,
        byte_start: usize,
        byte_end: usize,
    },
}

/// Mutable output accumulator passed to [`ParleyShaper::shape_paragraph`].
#[derive(Debug)]
pub struct ShapedOutput<'a> {
    pub runs: &'a mut Vec<LayoutRun>,
    pub rules: &'a mut Vec<LayoutRule>,
    pub pills: &'a mut Vec<LayoutPill>,
    pub glyph_boxes: &'a mut Vec<SourceGlyphBox>,
    pub shaped_glyphs: &'a mut Vec<ShapedGlyph>,
    pub glyph_blobs: &'a mut FontBlobMap,
    pub math_glyphs: &'a mut Vec<MathGlyphItem>,
    pub math_paths: &'a mut Vec<MathPathItem>,
    pub math_rects: &'a mut Vec<MathRectItem>,
    pub math_strokes: &'a mut Vec<MathStrokeSegment>,
    pub spoken_parts: &'a mut Vec<String>,
    pub math_mls: &'a mut Vec<String>,
}

/// Context for shaping a single Markdown paragraph/heading/item block.
#[derive(Debug, Clone, Copy)]
pub struct BlockShapeParams<'a> {
    pub style: CardStyle,
    pub base_font_size: f64,
    pub pad_x: f64,
    pub indent: f64,
    pub inner_w: f64,
    pub cursor_y: f64,
    /// Optional list item marker `(text, parent_indent)`.
    pub marker: Option<(&'a str, f64)>,
}

/// Result of shaping one paragraph/heading/item block.
#[derive(Debug, Clone, Copy)]
pub struct BlockShapeResult {
    pub next_y: f64,
    pub max_right_x: f64,
    pub emitted_content: bool,
    pub needed_fallback_scripts: u32,
}

/// Reusable `parley 0.13.0` font & layout context wrapping bundled voice fonts + fallback fonts.
pub struct ParleyShaper {
    font_cx: FontContext,
    layout_cx: LayoutContext<u32>,
    registered_voice_blobs: usize,
    registered_extra_families: Vec<String>,
    native_fallback_families: Vec<String>,
    extra_fallback_families: Vec<String>,
    registered_fallback_scripts: u32,
    needed_fallback_scripts: u32,
}

impl Default for ParleyShaper {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for ParleyShaper {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ParleyShaper")
            .field("registered_voice_blobs", &self.registered_voice_blobs)
            .field("needed_fallback_scripts", &self.needed_fallback_scripts)
            .finish_non_exhaustive()
    }
}

#[cfg(not(target_arch = "wasm32"))]
static NATIVE_FALLBACK_BLOBS: std::sync::OnceLock<Vec<(String, Blob<u8>)>> =
    std::sync::OnceLock::new();

#[cfg(not(target_arch = "wasm32"))]
#[must_use]
pub fn native_fallback_blobs() -> &'static [(String, Blob<u8>)] {
    NATIVE_FALLBACK_BLOBS
        .get_or_init(|| {
            const MANIFEST_VECTOR_EMOJI: &str = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../assets/fallback-fonts/NotoEmoji-VariableFont_wght.ttf"
            );
            const MANIFEST_ARABIC: &str = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../assets/fallback-fonts/NotoSansArabic-Regular.ttf"
            );
            const MANIFEST_CJK: &str = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../assets/fallback-fonts/DroidSansFallbackFull.ttf"
            );
            const SCRIPT_GROUPS: &[&[&str]] = &[
                &[
                    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
                    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                    "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
                    "/usr/share/fonts/noto-cjk/NotoSerifCJK-Regular.ttc",
                    "/System/Library/Fonts/PingFang.ttc",
                    "/System/Library/Fonts/STHeiti Medium.ttc",
                    "/System/Library/Fonts/Hiragino Sans GB.ttc",
                    "assets/fallback-fonts/DroidSansFallbackFull.ttf",
                    "../../assets/fallback-fonts/DroidSansFallbackFull.ttf",
                    MANIFEST_CJK,
                ],
                &[
                    "/usr/share/fonts/noto/NotoSansArabic-Regular.ttf",
                    "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
                    "/usr/share/fonts/google-noto/NotoSansArabic-Regular.ttf",
                    "/System/Library/Fonts/Core/GeezaPro.ttc",
                    "/System/Library/Fonts/GeezaPro.ttc",
                    "/System/Library/Fonts/Supplemental/Damascus.ttc",
                    "assets/fallback-fonts/NotoSansArabic-Regular.ttf",
                    "../../assets/fallback-fonts/NotoSansArabic-Regular.ttf",
                    MANIFEST_ARABIC,
                ],
                &[
                    "/usr/share/fonts/TTF/DejaVuSans.ttf",
                    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                    "/usr/share/fonts/noto/NotoSans-Regular.ttf",
                    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
                    "/System/Library/Fonts/Helvetica.ttc",
                ],
                &[
                    "assets/fallback-fonts/NotoEmoji-VariableFont_wght.ttf",
                    "../../assets/fallback-fonts/NotoEmoji-VariableFont_wght.ttf",
                    MANIFEST_VECTOR_EMOJI,
                ],
            ];
            let mut out = Vec::new();
            for candidates in SCRIPT_GROUPS {
                for path in *candidates {
                    if let Ok(bytes) = std::fs::read(path)
                        && !bytes.is_empty()
                    {
                        out.push(((*path).to_owned(), Blob::new(std::sync::Arc::new(bytes))));
                        break;
                    }
                }
            }
            out
        })
        .as_slice()
}

#[cfg(target_arch = "wasm32")]
#[must_use]
pub fn native_fallback_blobs() -> &'static [(String, Blob<u8>)] {
    &[]
}

/// Register one extra/fallback font blob into `collection` and append its family name(s) to `fallbacks`.
pub fn register_fallback_blob_into(
    collection: &mut Collection,
    fallbacks: &mut Vec<String>,
    key: &str,
    blob: Blob<u8>,
) {
    let _ = register_fallback_blob_checked(collection, fallbacks, key, blob);
}

fn register_fallback_blob_checked(
    collection: &mut Collection,
    fallbacks: &mut Vec<String>,
    key: &str,
    blob: Blob<u8>,
) -> bool {
    let is_emoji = key.to_ascii_lowercase().contains("emoji")
        || (detect_font_script_mask(blob.data()) & FALLBACK_SCRIPT_EMOJI) != 0;
    let added = collection.register_fonts(blob, None);
    if added.is_empty() {
        return false;
    }
    for (fid, _) in &added {
        if is_emoji {
            collection.append_generic_families(parley::GenericFamily::Emoji, [*fid].into_iter());
        }
        if let Some(name) = collection.family_name(*fid) {
            let owned = name.to_owned();
            if !fallbacks.contains(&owned) {
                fallbacks.push(owned);
            }
        }
    }
    true
}

impl ParleyShaper {
    #[must_use]
    pub fn new() -> Self {
        let mut shaper = Self {
            font_cx: FontContext {
                collection: Collection::new(CollectionOptions {
                    shared: false,
                    system_fonts: false,
                }),
                source_cache: SourceCache::default(),
            },
            layout_cx: LayoutContext::new(),
            registered_voice_blobs: 0,
            registered_extra_families: Vec::new(),
            native_fallback_families: Vec::new(),
            extra_fallback_families: Vec::new(),
            registered_fallback_scripts: 0,
            needed_fallback_scripts: 0,
        };
        shaper.register_native_fallback_fonts();
        shaper
    }

    /// Bitmask of non-Latin / emoji script classes that hit `.notdef` during shaping
    /// and are not yet covered by registered fallback fonts.
    #[must_use]
    pub const fn needed_fallback_scripts(&self) -> u32 {
        self.needed_fallback_scripts
    }

    /// Clear bits in `needed_fallback_scripts` once matching fallback fonts are registered.
    pub fn clear_needed_fallback_scripts(&mut self, mask: u32) {
        self.needed_fallback_scripts &= !mask;
    }

    fn sync_extra_fallback_families(&mut self) {
        self.extra_fallback_families.clear();
        for fam in &self.registered_extra_families {
            if !self.extra_fallback_families.contains(fam) {
                self.extra_fallback_families.push(fam.clone());
            }
        }
        for fam in &self.native_fallback_families {
            if !self.extra_fallback_families.contains(fam) {
                self.extra_fallback_families.push(fam.clone());
            }
        }
    }

    fn register_native_fallback_fonts(&mut self) {
        for (path, blob) in native_fallback_blobs() {
            let script_mask = detect_font_script_mask(blob.data());
            if register_fallback_blob_checked(
                &mut self.font_cx.collection,
                &mut self.native_fallback_families,
                path,
                blob.clone(),
            ) {
                self.registered_fallback_scripts |= script_mask;
            }
        }
        self.sync_extra_fallback_families();
    }

    /// Clear `parley::FontContext` registered fonts and re-register all non-math voice/fallback fonts.
    pub fn rebuild_voice_blobs<'a>(&mut self, entries: impl Iterator<Item = (&'a str, Blob<u8>)>) {
        self.font_cx.collection.clear();
        self.font_cx.source_cache = SourceCache::default();
        self.registered_voice_blobs = 0;
        self.registered_extra_families.clear();
        self.native_fallback_families.clear();
        self.extra_fallback_families.clear();
        self.registered_fallback_scripts = 0;
        self.needed_fallback_scripts = 0;
        for (key, blob) in entries {
            let _ = self.register_voice_blob(key, blob);
        }
        self.register_native_fallback_fonts();
    }

    /// Register one font blob into `parley` if it is a voice/fallback font (skipping `KaTeX_*` math fonts).
    pub fn register_voice_blob(&mut self, key: &str, blob: Blob<u8>) -> bool {
        let stem = strip_ttf_suffix(key);
        if is_math_font_key(stem) {
            return false;
        }
        let info_override = voice_font_override(stem);
        let is_extra = info_override.is_none();
        if is_extra {
            let script_mask = detect_font_script_mask(blob.data());
            if register_fallback_blob_checked(
                &mut self.font_cx.collection,
                &mut self.registered_extra_families,
                key,
                blob,
            ) {
                self.sync_extra_fallback_families();
                self.registered_fallback_scripts |= script_mask;
                self.needed_fallback_scripts &= !script_mask;
                self.registered_voice_blobs = self.registered_voice_blobs.saturating_add(1);
                return true;
            }
            return false;
        }
        let added = self.font_cx.collection.register_fonts(blob, info_override);
        if added.is_empty() {
            false
        } else {
            self.registered_voice_blobs = self.registered_voice_blobs.saturating_add(1);
            true
        }
    }

    /// Return `true` if `parley` has a registered font family matching `voice`.
    pub fn has_voice(&mut self, voice: TextFont) -> bool {
        self.registered_voice_blobs > 0
            && self
                .font_cx
                .collection
                .family_id(voice_family_name(voice))
                .is_some()
    }

    /// Return `true` if all voices needed for `style` (including heading fallback to Sans) are registered.
    pub fn ready_for_style(&mut self, style: CardStyle) -> bool {
        if self.registered_voice_blobs == 0 {
            return false;
        }
        let prose_ok = self.has_voice(style.font);
        let heading_voice = resolve_run_voice(RunKind::Heading, style.font);
        let heading_ok = self.has_voice(heading_voice);
        prose_ok && heading_ok
    }

    /// Shape a standalone string (e.g. list bullet `"•"` or fallback pill text) at `(origin_x, baseline_y)`.
    #[allow(clippy::cast_possible_truncation)]
    pub fn shape_inline_fragment(
        &mut self,
        text: &str,
        spec: FontSpec,
        origin: (f64, f64),
    ) -> Option<(f64, Vec<ShapedGlyph>)> {
        let mut ignored = FontBlobMap::default();
        self.shape_inline_fragment_with_blobs(text, spec, origin, &mut ignored)
    }

    /// Shape a standalone string and record all referenced `Blob<u8>`s (including fallback fonts).
    #[allow(clippy::cast_possible_truncation)]
    pub fn shape_inline_fragment_with_blobs(
        &mut self,
        text: &str,
        spec: FontSpec,
        origin: (f64, f64),
        blobs: &mut FontBlobMap,
    ) -> Option<(f64, Vec<ShapedGlyph>)> {
        let FontSpec {
            kind,
            font: voice,
            font_size,
            bold,
            italic,
        } = spec;
        if text.is_empty() || !self.has_voice(voice) {
            return None;
        }
        let resolved = resolve_run_voice(kind, voice);
        let opt_px = optical_font_size(resolved, font_size) as f32;
        let family = voice_font_family(resolved, &self.extra_fallback_families);
        let mut builder = self
            .layout_cx
            .ranged_builder(&mut self.font_cx, text, 1.0, false);
        builder.push_default(StyleProperty::FontFamily(family));
        builder.push_default(StyleProperty::FontSize(opt_px));
        builder.push_default(StyleProperty::FontWeight(weight_for(resolved, bold)));
        builder.push_default(StyleProperty::FontStyle(if italic {
            FontStyle::Italic
        } else {
            FontStyle::Normal
        }));
        builder.push_default(StyleProperty::LineHeight(LineHeight::Absolute(
            (font_size * PROSE_LINE_HEIGHT_EM) as f32,
        )));
        let mut layout = builder.build(text);
        layout.break_all_lines(None);
        let missing =
            needed_scripts_in_parley_layout(text, &layout) & !self.registered_fallback_scripts;
        self.needed_fallback_scripts |= missing;

        let line = layout.lines().next()?;
        let line_base = f64::from(line.metrics().baseline);
        let mut out = Vec::new();
        for item in line.items() {
            if let PositionedLayoutItem::GlyphRun(gr) = item {
                let run = gr.run();
                let font_data = run.font();
                blobs.insert(&font_data.data);
                let blob_id = font_data.data.id();
                let font_index = font_data.index;
                let coords: Vec<i16> = run
                    .normalized_coords()
                    .iter()
                    .map(|c| c.to_bits())
                    .collect();
                let fsize = run.font_size();
                for g in gr.positioned_glyphs() {
                    out.push(ShapedGlyph {
                        blob_id,
                        font_index,
                        normalized_coords: coords.clone(),
                        glyph_id: g.id,
                        x: origin.0 + f64::from(g.x),
                        y: origin.1 + (f64::from(g.y) - line_base),
                        font_size: fsize,
                        advance: g.advance,
                        kind,
                    });
                }
            }
        }
        Some((f64::from(layout.width()), out))
    }

    /// Shape a Markdown paragraph / heading / list item via `parley` with inline math & inline code.
    #[allow(clippy::cast_possible_truncation)]
    pub fn shape_paragraph(
        &mut self,
        source: &str,
        pieces: &[InlinePiece],
        params: BlockShapeParams<'_>,
        out: &mut ShapedOutput<'_>,
    ) -> BlockShapeResult {
        if pieces.is_empty() && params.marker.is_none() {
            return BlockShapeResult {
                next_y: params.cursor_y,
                max_right_x: params.pad_x + params.indent,
                emitted_content: false,
                needed_fallback_scripts: 0,
            };
        }

        let prev_needed = self.needed_fallback_scripts;
        let PreparedParagraph {
            parley_text,
            spans,
            inline_boxes,
            default_nominal,
            default_kind,
        } = self.prepare_paragraph(pieces, params.style, params.base_font_size);
        let inline_needed = self.needed_fallback_scripts & !prev_needed;

        if parley_text.is_empty() {
            let mut max_right = params.pad_x + params.indent;
            if let Some((marker_text, parent_indent)) = params.marker {
                let base = baseline_from_top_for_font(
                    RunKind::Prose,
                    params.style.font,
                    params.base_font_size,
                );
                let line_ascent = base + params.base_font_size * PROSE_HALF_LEAD_EM;
                let right_x = self.emit_list_marker(
                    marker_text,
                    (params.pad_x, params.indent, parent_indent),
                    params.cursor_y + line_ascent,
                    (params.style.font, params.base_font_size),
                    out,
                );
                max_right = max_right.max(right_x);
            }
            return BlockShapeResult {
                next_y: params.cursor_y + params.base_font_size * PROSE_LINE_HEIGHT_EM,
                max_right_x: max_right,
                emitted_content: params.marker.is_some(),
                needed_fallback_scripts: inline_needed,
            };
        }

        let layout = self.build_parley_layout(
            &PreparedBuildInput {
                parley_text: &parley_text,
                spans: &spans,
                inline_boxes: &inline_boxes,
                default_nominal,
                default_kind,
            },
            params,
        );
        let para_needed = needed_scripts_in_parley_layout(&parley_text, &layout)
            & !self.registered_fallback_scripts;
        let needed_fallback_scripts = inline_needed | para_needed;
        self.needed_fallback_scripts |= needed_fallback_scripts;

        let mut res = emit_parley_lines(
            self,
            &ParleyEmitInput {
                layout: &layout,
                source,
                parley_text: &parley_text,
                spans: &spans,
                inline_boxes: &inline_boxes,
                params,
            },
            out,
        );
        res.needed_fallback_scripts |= needed_fallback_scripts;
        res
    }

    fn prepare_paragraph(
        &mut self,
        pieces: &[InlinePiece],
        style: CardStyle,
        base_font_size: f64,
    ) -> PreparedParagraph {
        let mut parley_text = String::new();
        let mut spans = Vec::new();
        let mut inline_boxes = Vec::new();
        let mut default_nominal = base_font_size;
        let mut default_kind = RunKind::Prose;
        let mut saw_text = false;

        for piece in pieces {
            self.push_prepared_piece(
                piece,
                style,
                &mut parley_text,
                &mut spans,
                &mut inline_boxes,
                &mut default_nominal,
                &mut default_kind,
                &mut saw_text,
            );
        }

        PreparedParagraph {
            parley_text,
            spans,
            inline_boxes,
            default_nominal,
            default_kind,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push_prepared_piece(
        &mut self,
        piece: &InlinePiece,
        style: CardStyle,
        parley_text: &mut String,
        spans: &mut Vec<SpanRecord>,
        inline_boxes: &mut Vec<InlineBoxRecord>,
        default_nominal: &mut f64,
        default_kind: &mut RunKind,
        saw_text: &mut bool,
    ) {
        match piece {
            InlinePiece::Text {
                text,
                byte_start,
                byte_end,
                font_size,
                kind,
                bold,
                italic,
            } => {
                if text.is_empty() {
                    return;
                }
                if !*saw_text {
                    *default_nominal = *font_size;
                    *default_kind = *kind;
                    *saw_text = true;
                }
                let p_start = parley_text.len();
                parley_text.push_str(text);
                let p_end = parley_text.len();
                spans.push(SpanRecord {
                    p_start,
                    p_end,
                    orig_start: *byte_start,
                    orig_end: *byte_end,
                    font_size: *font_size,
                    kind: *kind,
                    bold: *bold,
                    italic: *italic,
                });
            }
            InlinePiece::InlineCode {
                code,
                byte_start,
                byte_end,
                font_size,
            } => {
                let (code_w, code_glyphs, code_blobs) = self.measure_inline_code(code, *font_size);
                let width = code_w + 10.0;
                let height = *font_size + 5.0;
                let base = baseline_from_top_for_font(RunKind::Code, style.font, *font_size);
                let p_index = parley_text.len();
                parley_text.push('\u{FFFC}');
                inline_boxes.push(InlineBoxRecord::Code {
                    p_index,
                    width,
                    text_w: code_w,
                    height,
                    baseline_from_top: base + 2.0,
                    font_size: *font_size,
                    code: code.clone(),
                    byte_start: *byte_start,
                    byte_end: *byte_end,
                    glyphs: code_glyphs,
                    blobs: code_blobs,
                });
            }
            InlinePiece::InlineMath {
                laid,
                byte_start,
                byte_end,
            } => {
                let p_index = parley_text.len();
                parley_text.push('\u{FFFC}');
                inline_boxes.push(InlineBoxRecord::Math {
                    p_index,
                    laid: laid.clone(),
                    byte_start: *byte_start,
                    byte_end: *byte_end,
                });
            }
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn measure_inline_code(
        &mut self,
        code: &str,
        font_size: f64,
    ) -> (f64, Vec<ShapedGlyph>, FontBlobMap) {
        let mut blobs = FontBlobMap::default();
        if let Some((w, glyphs)) = self.shape_inline_fragment_with_blobs(
            code,
            FontSpec {
                kind: RunKind::Code,
                font: TextFont::Mono,
                font_size,
                bold: false,
                italic: false,
            },
            (0.0, 0.0),
            &mut blobs,
        ) {
            (w, glyphs, blobs)
        } else {
            (
                measure_text(code, RunKind::Code, font_size, false, false),
                Vec::new(),
                blobs,
            )
        }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn build_parley_layout(
        &mut self,
        input: &PreparedBuildInput<'_>,
        params: BlockShapeParams<'_>,
    ) -> parley::Layout<u32> {
        let def_voice = resolve_run_voice(input.default_kind, params.style.font);
        let def_family = voice_font_family(def_voice, &self.extra_fallback_families);
        let extra_fallbacks = self.extra_fallback_families.clone();
        let mut builder =
            self.layout_cx
                .ranged_builder(&mut self.font_cx, input.parley_text, 1.0, false);

        builder.push_default(StyleProperty::FontFamily(def_family));
        builder.push_default(StyleProperty::FontSize(optical_font_size(
            def_voice,
            input.default_nominal,
        ) as f32));
        builder.push_default(StyleProperty::LineHeight(LineHeight::Absolute(
            (input.default_nominal * PROSE_LINE_HEIGHT_EM) as f32,
        )));

        push_span_styles(
            &mut builder,
            input.spans,
            params.style.font,
            &extra_fallbacks,
        );
        push_inline_box_placeholders(&mut builder, input.inline_boxes);

        let mut layout = builder.build(input.parley_text);
        if params.style.sizing != TextSizing::AutoWidth {
            let align = match params.style.align {
                TextAlign::Left => Alignment::Left,
                TextAlign::Center => Alignment::Center,
                TextAlign::Right => Alignment::Right,
            };
            layout.set_alignment(
                align,
                AlignmentOptions {
                    align_when_overflowing: false,
                    last_line_alignment: None,
                },
            );
        }
        let max_advance = if params.style.sizing == TextSizing::AutoWidth {
            None
        } else {
            Some((params.inner_w - params.indent).max(20.0) as f32)
        };
        layout.break_all_lines(max_advance);
        layout
    }

    fn emit_list_marker(
        &mut self,
        marker_text: &str,
        geom: (f64, f64, f64),
        baseline_y: f64,
        font_spec: (TextFont, f64),
        out: &mut ShapedOutput<'_>,
    ) -> f64 {
        let (pad_x, indent, parent_indent) = geom;
        let (voice, body_size) = font_spec;
        let base = baseline_from_top_for_font(RunKind::Prose, voice, body_size);
        let spec = FontSpec {
            kind: RunKind::Prose,
            font: voice,
            font_size: body_size,
            bold: false,
            italic: false,
        };
        let shaped = self.shape_inline_fragment_with_blobs(
            marker_text,
            spec,
            (0.0, baseline_y),
            out.glyph_blobs,
        );
        let marker_w = if marker_text == "•" {
            8.0
        } else {
            shaped
                .as_ref()
                .map_or_else(|| crate::metrics::measure_text_styled(marker_text, spec), |(w, _)| *w)
        };
        let gap = 4.0;
        let x = if marker_text == "•" {
            pad_x + indent - 12.0
        } else {
            (pad_x + indent - marker_w - gap).max(pad_x + parent_indent)
        };
        out.runs.push(LayoutRun {
            x,
            y: baseline_y - base,
            width: marker_w,
            height: body_size,
            font_size: body_size,
            bold: false,
            italic: false,
            kind: RunKind::Prose,
            text: marker_text.to_owned(),
            byte_start: 0,
            byte_end: 0,
        });
        if let Some((_, glyphs)) = shaped {
            for mut g in glyphs {
                g.x += x;
                out.shaped_glyphs.push(g);
            }
        }
        x + marker_w
    }
}

struct PreparedBuildInput<'a> {
    parley_text: &'a str,
    spans: &'a [SpanRecord],
    inline_boxes: &'a [InlineBoxRecord],
    default_nominal: f64,
    default_kind: RunKind,
}

fn voice_font_family<'a>(voice: TextFont, extra_fallbacks: &[String]) -> FontFamily<'a> {
    let primary = voice_family_name(voice);
    if extra_fallbacks.is_empty() {
        return FontFamily::named(primary);
    }
    let mut list = Vec::with_capacity(1 + extra_fallbacks.len());
    list.push(FontFamilyName::Named(Cow::Owned(primary.to_owned())));
    for name in extra_fallbacks {
        list.push(FontFamilyName::Named(Cow::Owned(name.clone())));
    }
    FontFamily::List(Cow::Owned(list))
}

#[allow(clippy::cast_possible_truncation)]
fn push_span_styles(
    builder: &mut parley::RangedBuilder<'_, u32>,
    spans: &[SpanRecord],
    base_font: TextFont,
    extra_fallbacks: &[String],
) {
    for (idx, span) in spans.iter().enumerate() {
        let voice = resolve_run_voice(span.kind, base_font);
        let range = span.p_start..span.p_end;
        builder.push(
            StyleProperty::FontFamily(voice_font_family(voice, extra_fallbacks)),
            range.clone(),
        );
        builder.push(
            StyleProperty::FontSize(optical_font_size(voice, span.font_size) as f32),
            range.clone(),
        );
        builder.push(
            StyleProperty::FontWeight(weight_for(voice, span.bold)),
            range.clone(),
        );
        builder.push(
            StyleProperty::FontStyle(if span.italic {
                FontStyle::Italic
            } else {
                FontStyle::Normal
            }),
            range.clone(),
        );
        builder.push(
            StyleProperty::LineHeight(LineHeight::Absolute(
                (span.font_size * PROSE_LINE_HEIGHT_EM) as f32,
            )),
            range.clone(),
        );
        let tracking = tracking_px(span.kind, voice, span.font_size);
        if tracking.abs() > 1e-5 {
            builder.push(StyleProperty::LetterSpacing(tracking as f32), range.clone());
        }
        if let Ok(tag) = u32::try_from(idx) {
            builder.push(StyleProperty::Brush(tag), range);
        }
    }
}

#[allow(clippy::cast_possible_truncation)]
fn push_inline_box_placeholders(
    builder: &mut parley::RangedBuilder<'_, u32>,
    inline_boxes: &[InlineBoxRecord],
) {
    for (box_id, ibox) in inline_boxes.iter().enumerate() {
        let (index, width, height, baseline) = match ibox {
            InlineBoxRecord::Code {
                p_index,
                width,
                height,
                baseline_from_top,
                ..
            } => (*p_index, *width + 1.5, *height, *baseline_from_top),
            InlineBoxRecord::Math { p_index, laid, .. } => {
                (*p_index, laid.width + 3.0, laid.height, laid.baseline)
            }
        };
        builder.push_inline_box(InlineBox {
            id: box_id as u64,
            kind: InlineBoxKind::InFlow,
            index,
            width: width as f32,
            height: height as f32,
            baseline: Some(baseline as f32),
            vertical_align: VerticalAlign::BASELINE,
        });
    }
}

struct SpanRecord {
    p_start: usize,
    p_end: usize,
    orig_start: usize,
    orig_end: usize,
    font_size: f64,
    kind: RunKind,
    bold: bool,
    italic: bool,
}

enum InlineBoxRecord {
    Code {
        p_index: usize,
        width: f64,
        text_w: f64,
        height: f64,
        baseline_from_top: f64,
        font_size: f64,
        code: String,
        byte_start: usize,
        byte_end: usize,
        glyphs: Vec<ShapedGlyph>,
        blobs: FontBlobMap,
    },
    Math {
        p_index: usize,
        laid: MathLayout,
        byte_start: usize,
        byte_end: usize,
    },
}

struct PreparedParagraph {
    parley_text: String,
    spans: Vec<SpanRecord>,
    inline_boxes: Vec<InlineBoxRecord>,
    default_nominal: f64,
    default_kind: RunKind,
}

struct ParleyEmitInput<'a> {
    layout: &'a parley::Layout<u32>,
    source: &'a str,
    parley_text: &'a str,
    spans: &'a [SpanRecord],
    inline_boxes: &'a [InlineBoxRecord],
    params: BlockShapeParams<'a>,
}

struct EmitTarget<'a, 'b> {
    out: &'a mut ShapedOutput<'b>,
    spoken: &'a mut Vec<(usize, String)>,
}

fn emit_parley_lines(
    shaper: &mut ParleyShaper,
    input: &ParleyEmitInput<'_>,
    out: &mut ShapedOutput<'_>,
) -> BlockShapeResult {
    let params = input.params;
    let origin_x = params.pad_x + params.indent;
    let para_top = params.cursor_y;
    let mut next_y = para_top;
    let mut max_right_x = origin_x;
    let mut emitted_content = false;
    let mut para_spoken: Vec<(usize, String)> = Vec::new();
    let mut target = EmitTarget {
        out,
        spoken: &mut para_spoken,
    };

    for (line_idx, line) in input.layout.lines().enumerate() {
        let metrics = line.metrics();
        let line_baseline_y = para_top + f64::from(metrics.baseline);

        if line_idx == 0
            && let Some((marker_text, parent_indent)) = params.marker
        {
            shaper.emit_list_marker(
                marker_text,
                (params.pad_x, params.indent, parent_indent),
                line_baseline_y,
                (params.style.font, params.base_font_size),
                target.out,
            );
            emitted_content = true;
        }

        for item in line.items() {
            match item {
                PositionedLayoutItem::GlyphRun(gr) => {
                    emit_glyph_run(
                        &gr,
                        (input.source, input.parley_text, input.spans),
                        (origin_x, para_top, line_baseline_y),
                        params.style.font,
                        &mut target,
                    );
                    emitted_content = true;
                }
                PositionedLayoutItem::InlineBox(ibox) => {
                    if let Ok(idx) = usize::try_from(ibox.id)
                        && let Some(rec) = input.inline_boxes.get(idx)
                    {
                        emit_inline_box(
                            rec,
                            origin_x + f64::from(ibox.x),
                            para_top + f64::from(ibox.y),
                            &mut target,
                        );
                        emitted_content = true;
                    }
                }
            }
        }

        let line_right = origin_x
            + f64::from(metrics.offset)
            + f64::from(metrics.inline_min_coord)
            + f64::from(metrics.advance);
        max_right_x = max_right_x.max(line_right);
        next_y = next_y.max(para_top + f64::from(metrics.block_max_coord));
    }
    para_spoken.sort_by_key(|(bs, _)| *bs);
    out.spoken_parts
        .extend(para_spoken.into_iter().map(|(_, part)| part));
    if input.layout.lines().len() > 0 {
        next_y = next_y.max(para_top + f64::from(input.layout.height()));
    }

    BlockShapeResult {
        next_y,
        max_right_x,
        emitted_content,
        needed_fallback_scripts: 0,
    }
}

fn emit_glyph_run(
    gr: &parley::GlyphRun<'_, u32>,
    source: (&str, &str, &[SpanRecord]),
    coords: (f64, f64, f64),
    voice: TextFont,
    target: &mut EmitTarget<'_, '_>,
) {
    let (orig_source, parley_text, spans) = source;
    let (origin_x, line_top, line_baseline_y) = coords;
    let span_idx = usize::try_from(gr.style().brush).unwrap_or(0);
    let span = spans.get(span_idx);
    let kind = span.map_or(RunKind::Prose, |s| s.kind);
    let bold = span.is_some_and(|s| s.bold);
    let italic = span.is_some_and(|s| s.italic);
    let nominal_size = span.map_or(14.0, |s| s.font_size);

    let run = gr.run();
    let font_data = run.font();
    target.out.glyph_blobs.insert(&font_data.data);
    let blob_id = font_data.data.id();
    let font_index = font_data.index;
    let norm_coords: Vec<i16> = run
        .normalized_coords()
        .iter()
        .map(|c| c.to_bits())
        .collect();
    let glyph_font_size = run.font_size();

    for g in gr.positioned_glyphs() {
        target.out.shaped_glyphs.push(ShapedGlyph {
            blob_id,
            font_index,
            normalized_coords: norm_coords.clone(),
            glyph_id: g.id,
            x: origin_x + f64::from(g.x),
            y: line_top + f64::from(g.y),
            font_size: glyph_font_size,
            advance: g.advance,
            kind,
        });
    }

    let mut sub_range: Option<(usize, usize)> = None;
    for (_, c_start, c_end) in glyph_run_clusters(gr, span) {
        sub_range = Some(match sub_range {
            Some((s, e)) => (s.min(c_start), e.max(c_end)),
            None => (c_start, c_end),
        });
    }
    let Some((sub_start, sub_end)) = sub_range else {
        return;
    };
    let raw_slice = parley_text.get(sub_start..sub_end).unwrap_or("");
    let trimmed = raw_slice.trim_end_matches(['\n', '\r']);
    if trimmed.trim().is_empty() {
        return;
    }

    let base = baseline_from_top_for_font(kind, voice, nominal_size);
    let run_x = origin_x + f64::from(gr.offset());
    let run_w = f64::from(gr.advance());
    let trimmed_end = sub_start.saturating_add(trimmed.len()).min(sub_end);
    let (byte_start, byte_end) = map_range_to_orig(orig_source, span, sub_start, trimmed_end);

    target.out.runs.push(LayoutRun {
        x: run_x,
        y: line_baseline_y - base,
        width: run_w,
        height: nominal_size,
        font_size: nominal_size,
        bold,
        italic,
        kind,
        text: trimmed.to_owned(),
        byte_start,
        byte_end,
    });

    emit_word_glyph_boxes(
        gr,
        (orig_source, parley_text),
        span,
        (origin_x, line_baseline_y - base, nominal_size),
        target,
    );
}

fn glyph_run_clusters<'a>(
    gr: &'a parley::GlyphRun<'a, u32>,
    span: Option<&SpanRecord>,
) -> impl Iterator<Item = (parley::Cluster<'a, u32>, usize, usize)> + 'a {
    let target_style = gr.style_index();
    let span_bounds = span.map(|s| (s.p_start, s.p_end));
    gr.run().visual_clusters().filter_map(move |cluster| {
        if cluster.style_index() != target_style {
            return None;
        }
        let cr = cluster.text_range();
        let (c_start, c_end) = match span_bounds {
            Some((ps, pe)) => {
                if cr.start >= pe || cr.end <= ps {
                    return None;
                }
                (cr.start.max(ps), cr.end.min(pe))
            }
            None => (cr.start, cr.end),
        };
        if c_start >= c_end {
            return None;
        }
        Some((cluster, c_start, c_end))
    })
}

fn emit_word_glyph_boxes(
    gr: &parley::GlyphRun<'_, u32>,
    texts: (&str, &str),
    span: Option<&SpanRecord>,
    geom: (f64, f64, f64),
    target: &mut EmitTarget<'_, '_>,
) {
    let (orig_source, parley_text) = texts;
    let (origin_x, box_top, nominal_size) = geom;
    let is_rtl = gr.run().is_rtl();
    let mut cur_x = origin_x + f64::from(gr.offset());
    let mut word_start_x = cur_x;
    let mut word_p_start: Option<usize> = None;
    let mut word_p_end = 0_usize;

    let flush_word = |start_x: f64,
                      end_x: f64,
                      p_start: Option<usize>,
                      p_end: usize,
                      target: &mut EmitTarget<'_, '_>| {
        let Some(ps) = p_start else {
            return;
        };
        if ps >= p_end {
            return;
        }
        let Some(word) = parley_text.get(ps..p_end) else {
            return;
        };
        if word.is_empty() {
            return;
        }
        let (bs, be) = map_range_to_orig(orig_source, span, ps, p_end);
        if bs < be {
            target.out.glyph_boxes.push(SourceGlyphBox {
                byte_start: bs,
                byte_end: be,
                rect: Rect::new(
                    start_x,
                    box_top,
                    (end_x - start_x).max(1.0),
                    nominal_size * 1.25,
                ),
                is_rtl,
            });
        }
        target.spoken.push((bs, word.to_owned()));
    };

    for (cluster, c_start, c_end) in glyph_run_clusters(gr, span) {
        let adv = f64::from(cluster.advance());
        let is_ws = parley_text
            .get(c_start..c_end)
            .is_some_and(|s| s.chars().all(char::is_whitespace));
        if is_ws {
            flush_word(word_start_x, cur_x, word_p_start.take(), word_p_end, target);
            word_p_end = 0;
            cur_x += adv;
            word_start_x = cur_x;
        } else {
            if word_p_start.is_none() {
                word_start_x = cur_x;
            }
            word_p_start = Some(word_p_start.map_or(c_start, |ps| ps.min(c_start)));
            word_p_end = word_p_end.max(c_end);
            cur_x += adv;
        }
    }
    flush_word(word_start_x, cur_x, word_p_start.take(), word_p_end, target);
}

fn emit_inline_box(rec: &InlineBoxRecord, box_x: f64, box_y: f64, target: &mut EmitTarget<'_, '_>) {
    match rec {
        InlineBoxRecord::Code { .. } => emit_inline_code_box(rec, box_x, box_y, target),
        InlineBoxRecord::Math {
            laid,
            byte_start,
            byte_end,
            ..
        } => emit_inline_math_box(laid, (*byte_start, *byte_end), (box_x, box_y), target),
    }
}

fn emit_inline_code_box(
    rec: &InlineBoxRecord,
    box_x: f64,
    box_y: f64,
    target: &mut EmitTarget<'_, '_>,
) {
    let InlineBoxRecord::Code {
        width,
        text_w,
        height,
        baseline_from_top,
        font_size,
        code,
        byte_start,
        byte_end,
        glyphs,
        blobs,
        ..
    } = rec
    else {
        return;
    };
    for g in glyphs {
        if let Some(blob) = blobs.get(g.blob_id) {
            target.out.glyph_blobs.insert(blob);
        }
    }
    let rect = Rect::new(box_x, box_y, *width, *height);
    target.out.pills.push(LayoutPill {
        rect,
        is_error: false,
    });
    let text_x = box_x + 5.0;
    let text_y = box_y + 2.0;
    let baseline_y = box_y + *baseline_from_top;
    target.out.runs.push(LayoutRun {
        x: text_x,
        y: text_y,
        width: *text_w,
        height: *font_size,
        font_size: *font_size,
        bold: false,
        italic: false,
        kind: RunKind::Code,
        text: code.clone(),
        byte_start: *byte_start,
        byte_end: *byte_end,
    });
    for g in glyphs {
        let mut shifted = g.clone();
        shifted.x += text_x;
        shifted.y += baseline_y;
        target.out.shaped_glyphs.push(shifted);
    }
    target.out.glyph_boxes.push(SourceGlyphBox {
        byte_start: *byte_start,
        byte_end: *byte_end,
        rect,
        is_rtl: false,
    });
    target.spoken.push((*byte_start, code.clone()));
}

fn emit_inline_math_box(
    laid: &MathLayout,
    bytes: (usize, usize),
    box_pos: (f64, f64),
    target: &mut EmitTarget<'_, '_>,
) {
    let (byte_start, byte_end) = bytes;
    let origin_x = box_pos.0 + 1.5;
    let rel_top = box_pos.1;
    let rect = Rect::new(origin_x, rel_top, laid.width, laid.height);
    if laid.is_fallback {
        target.out.pills.push(LayoutPill {
            rect,
            is_error: true,
        });
    }
    let run_kind = if laid.is_fallback {
        RunKind::MathFallback
    } else {
        RunKind::Math
    };
    for run in &laid.runs {
        target.out.runs.push(LayoutRun {
            x: origin_x + run.x,
            y: rel_top + run.y,
            width: run.width,
            height: run.height,
            font_size: run.font_size,
            bold: false,
            italic: run.italic,
            kind: run_kind,
            text: run.text.clone(),
            byte_start,
            byte_end,
        });
    }
    for rule in &laid.rules {
        target.out.rules.push(LayoutRule {
            x: origin_x + rule.x,
            y: rel_top + rule.y,
            width: rule.width,
            thickness: rule.thickness,
        });
    }
    for g in &laid.glyphs {
        let mut shifted = g.clone();
        shifted.x += origin_x;
        shifted.y += rel_top;
        target.out.math_glyphs.push(shifted);
    }
    for p in &laid.paths {
        let mut shifted = p.clone();
        shifted.x += origin_x;
        shifted.y += rel_top;
        target.out.math_paths.push(shifted);
    }
    for r in &laid.rects {
        let mut shifted = r.clone();
        shifted.x += origin_x;
        shifted.y += rel_top;
        target.out.math_rects.push(shifted);
    }
    for s in &laid.strokes {
        let mut shifted = s.clone();
        shifted.x0 += origin_x;
        shifted.y0 += rel_top;
        shifted.x1 += origin_x;
        shifted.y1 += rel_top;
        target.out.math_strokes.push(shifted);
    }
    target.out.glyph_boxes.push(SourceGlyphBox {
        byte_start,
        byte_end,
        rect,
        is_rtl: false,
    });
    target.spoken.push((byte_start, laid.spoken_label.clone()));
    target.out.math_mls.push(laid.math_ml.clone());
}

fn map_range_to_orig(
    source: &str,
    span: Option<&SpanRecord>,
    p_start: usize,
    p_end: usize,
) -> (usize, usize) {
    let Some(s) = span else {
        return (0, 0);
    };
    let p_len = s.p_end.saturating_sub(s.p_start);
    let orig_len = s.orig_end.saturating_sub(s.orig_start);
    if p_len == orig_len {
        let rel_start = p_start.saturating_sub(s.p_start);
        let rel_end = p_end.saturating_sub(s.p_start);
        let bs = s.orig_start.saturating_add(rel_start).min(s.orig_end);
        let be = s.orig_start.saturating_add(rel_end).min(s.orig_end).max(bs);
        return (bs, be);
    }
    if p_start <= s.p_start && p_end >= s.p_end {
        let bs = floor_char_boundary(source, s.orig_start);
        let be = ceil_char_boundary(source, s.orig_end).max(bs);
        return (bs, be);
    }
    let rel_start = p_start.saturating_sub(s.p_start).min(p_len);
    let rel_end = p_end.saturating_sub(s.p_start).min(p_len).max(rel_start);
    let est_start = if p_len > 0 {
        s.orig_start
            .saturating_add(rel_start.saturating_mul(orig_len) / p_len)
    } else {
        s.orig_start
    };
    let est_end = if p_len > 0 {
        s.orig_start
            .saturating_add(rel_end.saturating_mul(orig_len).div_ceil(p_len))
    } else {
        s.orig_end
    };
    let bs = floor_char_boundary(source, est_start).clamp(s.orig_start, s.orig_end);
    let be = ceil_char_boundary(source, est_end).clamp(bs, s.orig_end);
    (bs, be)
}

/// Canonical `fontique` family name for a [`TextFont`] voice.
#[must_use]
pub const fn voice_family_name(voice: TextFont) -> &'static str {
    match voice {
        TextFont::Sans => "DM Sans",
        TextFont::Serif => "Source Serif Pro",
        TextFont::Mono => "IBM Plex Mono",
        TextFont::Sketch => "Comic Relief",
        TextFont::Rounded => "Allo",
    }
}

const fn weight_for(voice: TextFont, bold: bool) -> FontWeight {
    if !bold {
        return FontWeight::NORMAL;
    }
    match voice {
        TextFont::Sketch => FontWeight::BOLD,
        TextFont::Sans | TextFont::Serif | TextFont::Mono | TextFont::Rounded => {
            FontWeight::SEMI_BOLD
        }
    }
}

fn tracking_px(kind: RunKind, voice: TextFont, nominal_size: f64) -> f64 {
    if kind != RunKind::Heading {
        return 0.0;
    }
    match voice {
        TextFont::Sans | TextFont::Serif => -0.025 * nominal_size,
        TextFont::Rounded => -0.01 * nominal_size,
        TextFont::Mono | TextFont::Sketch => 0.0,
    }
}

/// Strip `.ttf` or `.TTF` extension if present.
#[must_use]
pub fn strip_ttf_suffix(key: &str) -> &str {
    key.strip_suffix(".ttf")
        .or_else(|| key.strip_suffix(".TTF"))
        .unwrap_or(key)
}

/// Return `true` if `stem` corresponds to a bundled `KaTeX_*` math font (kept separate from prose).
#[must_use]
pub fn is_math_font_key(stem: &str) -> bool {
    let clean = strip_ttf_suffix(stem);
    if clean.starts_with("KaTeX_") {
        return true;
    }
    matches!(
        FontId::parse(clean),
        Some(fid) if !matches!(
            fid,
            FontId::CjkRegular | FontId::CjkFallback | FontId::EmojiFallback
        )
    )
}

/// Explicit `fontique` metadata override for the 14 bundled voice `.ttf` files.
#[must_use]
pub fn voice_font_override(stem: &str) -> Option<FontInfoOverride<'static>> {
    let clean = strip_ttf_suffix(stem).to_ascii_lowercase();
    match clean.as_str() {
        "dm-sans-latin-wght-normal" => Some(FontInfoOverride {
            family_name: Some("DM Sans"),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "dm-sans-latin-wght-italic" => Some(FontInfoOverride {
            family_name: Some("DM Sans"),
            style: Some(FontStyle::Italic),
            ..Default::default()
        }),
        "source-serif-pro-latin-400-normal" => Some(FontInfoOverride {
            family_name: Some("Source Serif Pro"),
            weight: Some(FontWeight::NORMAL),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "source-serif-pro-latin-400-italic" => Some(FontInfoOverride {
            family_name: Some("Source Serif Pro"),
            weight: Some(FontWeight::NORMAL),
            style: Some(FontStyle::Italic),
            ..Default::default()
        }),
        "source-serif-pro-latin-600-normal" => Some(FontInfoOverride {
            family_name: Some("Source Serif Pro"),
            weight: Some(FontWeight::SEMI_BOLD),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "source-serif-pro-latin-600-italic" => Some(FontInfoOverride {
            family_name: Some("Source Serif Pro"),
            weight: Some(FontWeight::SEMI_BOLD),
            style: Some(FontStyle::Italic),
            ..Default::default()
        }),
        "ibm-plex-mono-latin-400-normal" => Some(FontInfoOverride {
            family_name: Some("IBM Plex Mono"),
            weight: Some(FontWeight::NORMAL),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "ibm-plex-mono-latin-400-italic" => Some(FontInfoOverride {
            family_name: Some("IBM Plex Mono"),
            weight: Some(FontWeight::NORMAL),
            style: Some(FontStyle::Italic),
            ..Default::default()
        }),
        "ibm-plex-mono-latin-600-normal" => Some(FontInfoOverride {
            family_name: Some("IBM Plex Mono"),
            weight: Some(FontWeight::SEMI_BOLD),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "ibm-plex-mono-latin-600-italic" => Some(FontInfoOverride {
            family_name: Some("IBM Plex Mono"),
            weight: Some(FontWeight::SEMI_BOLD),
            style: Some(FontStyle::Italic),
            ..Default::default()
        }),
        "comic-relief-latin-400-normal" => Some(FontInfoOverride {
            family_name: Some("Comic Relief"),
            weight: Some(FontWeight::NORMAL),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "comic-relief-latin-700-normal" => Some(FontInfoOverride {
            family_name: Some("Comic Relief"),
            weight: Some(FontWeight::BOLD),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "allovariablefriendly" => Some(FontInfoOverride {
            family_name: Some("Allo"),
            style: Some(FontStyle::Normal),
            ..Default::default()
        }),
        "allo-oblique" => Some(FontInfoOverride {
            family_name: Some("Allo"),
            style: Some(FontStyle::Oblique(None)),
            ..Default::default()
        }),
        _ => None,
    }
}
