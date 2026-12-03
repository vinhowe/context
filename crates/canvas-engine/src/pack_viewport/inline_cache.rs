use crate::fonts::FontRegistry;
use crate::slug::{CachedSlugGlyph, SlugGlyphKey};
use canvas_layout::{
    FontBlobMap, needed_scripts_in_parley_layout, optical_font_size, strip_ttf_suffix,
    voice_family_name, voice_font_override,
};
use canvas_schema::TextFont;
use core::hash::{BuildHasherDefault, Hasher};
use parley::fontique::{Blob, Collection, CollectionOptions, SourceCache};
use parley::{
    FontContext, FontFamily, FontFamilyName, FontStyle, FontWeight, LayoutContext, LineHeight,
    PositionedLayoutItem, StyleProperty,
};
use skrifa::{FontRef, MetadataProvider};
use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;

#[derive(Default)]
pub(crate) struct FxHasher(u64);

impl Hasher for FxHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ u64::from(b)).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
    }

    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn write_u32(&mut self, i: u32) {
        self.write_u64(u64::from(i));
    }

    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64);
    }
}

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;

/// Fast `FxHash`-backed per-`FrameScratch` mirror of `SlugGlyphCache` eliminating `BTreeMap` &
/// `FontId::parse` overhead on warm pan/zoom frames.
#[derive(Debug, Default)]
pub(crate) struct FastGlyphCache {
    last_font_gen: u64,
    last_slug_epoch: u64,
    pub(super) last_slug_len: usize,
    pub(super) font_glyphs: FastMap<SlugGlyphKey, CachedSlugGlyph>,
    pub(super) math_glyphs: FastMap<(u64, char), CachedSlugGlyph>,
    pub(super) math_paths: FastMap<u64, CachedSlugGlyph>,
}

impl FastGlyphCache {
    pub(super) fn sync(&mut self, font_gen: u64, slug_epoch: u64, slug_len: usize) {
        if self.last_font_gen != font_gen
            || self.last_slug_epoch != slug_epoch
            || slug_len < self.last_slug_len
        {
            self.font_glyphs.clear();
            self.math_glyphs.clear();
            self.math_paths.clear();
            self.last_font_gen = font_gen;
            self.last_slug_epoch = slug_epoch;
        }
        self.last_slug_len = slug_len;
    }
}

pub(super) const UNIT_SHAPE_PX: f64 = 16.0;
const INLINE_CACHE_CAPACITY: usize = 256;

#[derive(Debug, Clone)]
pub(super) struct CanonicalGlyph {
    pub(super) blob_id: u64,
    pub(super) font_index: u32,
    pub(super) normalized_coords: Vec<i16>,
    pub(super) glyph_id: u32,
    pub(super) x_per_px: f32,
    pub(super) y_offset_per_px: f32,
    pub(super) font_size_per_px: f32,
    pub(super) advance_per_px: f32,
}

#[derive(Debug, Clone)]
pub(super) struct CachedInlineLine {
    pub(super) width_per_px: f64,
    pub(super) glyphs: Vec<CanonicalGlyph>,
    pub(super) blobs: FontBlobMap,
    pub(super) needed_scripts: u32,
    last_used: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum InlineRole {
    SansMedium,
    SansRegular,
    MonoRegular,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct InlineKey {
    text_hash: u64,
    role: InlineRole,
    voice_fingerprint: u64,
}

/// Canonical-size `parley` inline label shaper & LRU cache (zero re-shaping on pan/zoom).
pub(crate) struct InlineTextCache {
    font_cx: FontContext,
    layout_cx: LayoutContext<u32>,
    last_font_gen: u64,
    voice_fingerprint: u64,
    extra_fallback_families: Vec<String>,
    entries: FastMap<InlineKey, (String, Arc<CachedInlineLine>)>,
    ellipsis_sans_med: Option<Arc<CachedInlineLine>>,
    ellipsis_sans_reg: Option<Arc<CachedInlineLine>>,
    ellipsis_mono_reg: Option<Arc<CachedInlineLine>>,
    clock: u64,
}

impl Default for InlineTextCache {
    fn default() -> Self {
        Self {
            font_cx: empty_font_context(),
            layout_cx: LayoutContext::new(),
            last_font_gen: u64::MAX,
            voice_fingerprint: 0,
            extra_fallback_families: Vec::new(),
            entries: FastMap::default(),
            ellipsis_sans_med: None,
            ellipsis_sans_reg: None,
            ellipsis_mono_reg: None,
            clock: 0,
        }
    }
}

impl fmt::Debug for InlineTextCache {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("InlineTextCache")
            .field("last_font_gen", &self.last_font_gen)
            .field("entries", &self.entries.len())
            .finish_non_exhaustive()
    }
}

fn empty_font_context() -> FontContext {
    FontContext {
        collection: Collection::new(CollectionOptions {
            shared: false,
            system_fonts: false,
        }),
        source_cache: SourceCache::default(),
    }
}

impl InlineTextCache {
    #[must_use]
    pub(crate) fn cached_width_per_px(&self, text: &str, role: InlineRole) -> Option<f64> {
        let key = InlineKey {
            text_hash: fnv1a_bytes(text.as_bytes()),
            role,
            voice_fingerprint: self.voice_fingerprint,
        };
        self.entries
            .get(&key)
            .filter(|(cached, _)| cached == text)
            .map(|(_, line)| line.width_per_px)
    }

    fn sync_fonts(&mut self, fonts: &FontRegistry) {
        let font_gen = fonts.generation();
        if self.last_font_gen == font_gen {
            return;
        }
        self.last_font_gen = font_gen;
        let fp = compute_voice_fingerprint(fonts);
        if fp == self.voice_fingerprint {
            return;
        }
        self.voice_fingerprint = fp;
        self.entries.clear();
        self.ellipsis_sans_med = None;
        self.ellipsis_sans_reg = None;
        self.ellipsis_mono_reg = None;
        self.extra_fallback_families.clear();
        self.font_cx.collection.clear();
        self.font_cx.source_cache = SourceCache::default();
        for (key, blob) in fonts.iter_voice_blobs() {
            let info = voice_font_override(strip_ttf_suffix(key));
            if info.is_none() {
                canvas_layout::register_fallback_blob_into(
                    &mut self.font_cx.collection,
                    &mut self.extra_fallback_families,
                    key,
                    blob,
                );
            } else {
                let _ = self.font_cx.collection.register_fonts(blob, info);
            }
        }
        for (path, blob) in canvas_layout::native_fallback_blobs() {
            canvas_layout::register_fallback_blob_into(
                &mut self.font_cx.collection,
                &mut self.extra_fallback_families,
                path,
                blob.clone(),
            );
        }
    }

    pub(super) fn get_or_shape(
        &mut self,
        text: &str,
        role: InlineRole,
        fonts: &FontRegistry,
    ) -> Option<Arc<CachedInlineLine>> {
        if text.is_empty() {
            return None;
        }
        self.sync_fonts(fonts);
        let key = InlineKey {
            text_hash: fnv1a_bytes(text.as_bytes()),
            role,
            voice_fingerprint: self.voice_fingerprint,
        };
        self.clock = self.clock.saturating_add(1);
        let tick = self.clock;
        if let Some((cached_text, line)) = self.entries.get_mut(&key)
            && cached_text == text
        {
            return Some(Arc::clone(line));
        }
        let mut shaped = self.shape_canonical(text, role)?;
        shaped.last_used = tick;
        if !self.entries.contains_key(&key) && self.entries.len() >= INLINE_CACHE_CAPACITY {
            self.evict_lru();
        }
        let arc = Arc::new(shaped);
        self.entries
            .insert(key, (text.to_owned(), Arc::clone(&arc)));
        Some(arc)
    }

    pub(super) fn ellipsis(
        &mut self,
        role: InlineRole,
        fonts: &FontRegistry,
    ) -> Option<Arc<CachedInlineLine>> {
        self.sync_fonts(fonts);
        let slot = match role {
            InlineRole::SansMedium => &self.ellipsis_sans_med,
            InlineRole::SansRegular => &self.ellipsis_sans_reg,
            InlineRole::MonoRegular => &self.ellipsis_mono_reg,
        };
        if let Some(hit) = slot {
            return Some(Arc::clone(hit));
        }
        let arc = Arc::new(self.shape_canonical("...", role)?);
        match role {
            InlineRole::SansMedium => self.ellipsis_sans_med = Some(Arc::clone(&arc)),
            InlineRole::SansRegular => self.ellipsis_sans_reg = Some(Arc::clone(&arc)),
            InlineRole::MonoRegular => self.ellipsis_mono_reg = Some(Arc::clone(&arc)),
        }
        Some(arc)
    }

    fn evict_lru(&mut self) {
        let oldest = self
            .entries
            .iter()
            .min_by_key(|(_, (_, v))| v.last_used)
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest {
            self.entries.remove(&k);
        }
    }

    #[expect(clippy::cast_possible_truncation, reason = "parley uses f32")]
    fn shape_canonical(&mut self, text: &str, role: InlineRole) -> Option<CachedInlineLine> {
        let (voice, weight) = match role {
            InlineRole::SansMedium => (TextFont::Sans, FontWeight::MEDIUM),
            InlineRole::SansRegular => (TextFont::Sans, FontWeight::NORMAL),
            InlineRole::MonoRegular => (TextFont::Mono, FontWeight::NORMAL),
        };
        let family = voice_family_name(voice);
        self.font_cx.collection.family_id(family)?;
        let opt_px = optical_font_size(voice, UNIT_SHAPE_PX) as f32;
        let family_prop = inline_font_family(family, &self.extra_fallback_families);
        let mut builder = self
            .layout_cx
            .ranged_builder(&mut self.font_cx, text, 1.0, false);
        builder.push_default(StyleProperty::FontFamily(family_prop));
        builder.push_default(StyleProperty::FontSize(opt_px));
        builder.push_default(StyleProperty::FontWeight(weight));
        builder.push_default(StyleProperty::FontStyle(FontStyle::Normal));
        builder.push_default(StyleProperty::LineHeight(LineHeight::Absolute(
            (UNIT_SHAPE_PX * 1.4) as f32,
        )));
        let mut layout = builder.build(text);
        layout.break_all_lines(None);
        let line = layout.lines().next()?;
        let (glyphs, blobs) = extract_canonical_glyphs(&line);
        let needed_scripts = needed_scripts_in_parley_layout(text, &layout);
        Some(CachedInlineLine {
            width_per_px: f64::from(layout.width()) / UNIT_SHAPE_PX,
            glyphs,
            blobs,
            needed_scripts,
            last_used: 0,
        })
    }
}

fn inline_font_family<'a>(primary: &'a str, extra_fallbacks: &[String]) -> FontFamily<'a> {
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

#[expect(clippy::cast_possible_truncation, reason = "glyph metrics f32")]
fn extract_canonical_glyphs(line: &parley::Line<'_, u32>) -> (Vec<CanonicalGlyph>, FontBlobMap) {
    let baseline = line.metrics().baseline;
    let inv_unit = 1.0 / UNIT_SHAPE_PX as f32;
    let mut glyphs = Vec::new();
    let mut blobs = FontBlobMap::default();
    for item in line.items() {
        let PositionedLayoutItem::GlyphRun(gr) = item else {
            continue;
        };
        let run = gr.run();
        let font_data = run.font();
        blobs.insert(&font_data.data);
        let coords: Vec<i16> = run
            .normalized_coords()
            .iter()
            .map(|c| c.to_bits())
            .collect();
        let fsize = run.font_size();
        for g in gr.positioned_glyphs() {
            glyphs.push(CanonicalGlyph {
                blob_id: font_data.data.id(),
                font_index: font_data.index,
                normalized_coords: coords.clone(),
                glyph_id: g.id,
                x_per_px: g.x * inv_unit,
                y_offset_per_px: (g.y - baseline) * inv_unit,
                font_size_per_px: fsize * inv_unit,
                advance_per_px: g.advance * inv_unit,
            });
        }
    }
    (glyphs, blobs)
}

/// Per-blob character-to-glyph-ID cache cleared on `font_generation` change.
#[derive(Debug, Default)]
pub(crate) struct FontCharmapCache {
    last_font_gen: u64,
    entries: FastMap<(u64, char), u32>,
}

impl FontCharmapCache {
    pub(super) fn resolve(&mut self, blob: &Blob<u8>, ch: char, font_gen: u64) -> Option<u32> {
        if self.last_font_gen != font_gen {
            self.entries.clear();
            self.last_font_gen = font_gen;
        }
        let key = (blob.id(), ch);
        if let Some(&gid) = self.entries.get(&key) {
            return (gid != 0).then_some(gid);
        }
        let gid = FontRef::from_index(blob.data(), 0)
            .ok()
            .and_then(|f| f.charmap().map(ch))
            .map_or(0, skrifa::GlyphId::to_u32);
        self.entries.insert(key, gid);
        (gid != 0).then_some(gid)
    }
}

pub(super) fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn compute_voice_fingerprint(fonts: &FontRegistry) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for (k, blob) in fonts.iter_voice_blobs() {
        for &b in k.as_bytes() {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        h ^= blob.id();
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}
