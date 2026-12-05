//! Bundled voice font metadata, embedded default fallback font, OS fallback discovery, and
//! Unicode script-coverage bitmasks for `ParleyShaper`.

use crate::metrics::voice_spec;
use canvas_schema::TextFont;
use parley::fontique::{Blob, Collection, FontInfoOverride};
use parley::{FontStyle, FontWeight, PositionedLayoutItem};
use ratex_font::FontId;
use skrifa::{FontRef, MetadataProvider};

pub(crate) const DEFAULT_FALLBACK_FAMILY: &str = "ContextDefaultSans";

static EMBEDDED_DEFAULT_FONT: std::sync::OnceLock<Blob<u8>> = std::sync::OnceLock::new();

pub(crate) fn embedded_default_font_blob() -> Blob<u8> {
    EMBEDDED_DEFAULT_FONT
        .get_or_init(|| {
            const BYTES: &[u8] =
                include_bytes!("../../../assets/fonts/dm-sans-latin-wght-normal.ttf");
            Blob::new(std::sync::Arc::new(BYTES.to_vec()))
        })
        .clone()
}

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
        0x1F300..=0x1F64F | 0x1F680..=0x1F6FF | 0x1F900..=0x1F9FF | 0x1FA70..=0x1FAFF
            | 0x1F1E6..=0x1F1FF | 0x2600..=0x27BF | 0x231A..=0x23FA | 0x2B50 | 0x2B55
            | 0x203C | 0x2049 | 0x2139 | 0x2194..=0x21AA | 0x25AA..=0x25FE
            | 0x2934..=0x2935 | 0x3297 | 0x3299
    )
}

const fn is_cjk_codepoint(cp: u32) -> bool {
    matches!(
        cp,
        0x1100..=0x11FF | 0x2E80..=0x33FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF
            | 0xA960..=0xA97F | 0xAC00..=0xD7FF | 0xF900..=0xFAFF | 0xFF01..=0xFFEF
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
    let mut mask = if has('中') || has('あ') || has('한') {
        FALLBACK_SCRIPT_CJK
    } else {
        0
    };
    for (ch, bit) in [
        ('م', FALLBACK_SCRIPT_ARABIC),
        ('🚀', FALLBACK_SCRIPT_EMOJI),
        ('Д', FALLBACK_SCRIPT_OTHER_NON_LATIN),
        ('א', FALLBACK_SCRIPT_HEBREW),
        ('ก', FALLBACK_SCRIPT_THAI),
        ('अ', FALLBACK_SCRIPT_DEVANAGARI),
    ] {
        if has(ch) {
            mask |= bit;
        }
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

pub(crate) fn register_fallback_blob_checked(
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

/// Canonical `fontique` family name for a [`TextFont`] voice.
#[must_use]
pub const fn voice_family_name(voice: TextFont) -> &'static str {
    voice_spec(voice).family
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
    const W4: Option<FontWeight> = Some(FontWeight::NORMAL);
    const W6: Option<FontWeight> = Some(FontWeight::SEMI_BOLD);
    const W7: Option<FontWeight> = Some(FontWeight::BOLD);
    const N: FontStyle = FontStyle::Normal;
    const I: FontStyle = FontStyle::Italic;
    const O: FontStyle = FontStyle::Oblique(None);
    const TABLE: &[(&str, &str, Option<FontWeight>, FontStyle)] = &[
        ("dm-sans-latin-wght-normal", "DM Sans", None, N),
        ("dm-sans-latin-wght-italic", "DM Sans", None, I),
        (
            "source-serif-pro-latin-400-normal",
            "Source Serif Pro",
            W4,
            N,
        ),
        (
            "source-serif-pro-latin-400-italic",
            "Source Serif Pro",
            W4,
            I,
        ),
        (
            "source-serif-pro-latin-600-normal",
            "Source Serif Pro",
            W6,
            N,
        ),
        (
            "source-serif-pro-latin-600-italic",
            "Source Serif Pro",
            W6,
            I,
        ),
        ("ibm-plex-mono-latin-400-normal", "IBM Plex Mono", W4, N),
        ("ibm-plex-mono-latin-400-italic", "IBM Plex Mono", W4, I),
        ("ibm-plex-mono-latin-600-normal", "IBM Plex Mono", W6, N),
        ("ibm-plex-mono-latin-600-italic", "IBM Plex Mono", W6, I),
        ("comic-relief-latin-400-normal", "Comic Relief", W4, N),
        ("comic-relief-latin-700-normal", "Comic Relief", W7, N),
        ("allovariablefriendly", "Allo", None, N),
        ("allo-oblique", "Allo", None, O),
    ];
    let clean = strip_ttf_suffix(stem);
    TABLE.iter().find_map(|&(key, family, weight, style)| {
        clean.eq_ignore_ascii_case(key).then_some(FontInfoOverride {
            family_name: Some(family),
            weight,
            style: Some(style),
            ..Default::default()
        })
    })
}
