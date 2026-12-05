use crate::geometry::LayoutHook;
use crate::slug::{CachedSlugGlyph, SlugGlyphKey};
use canvas_layout::FontBlobMap;
use canvas_schema::TextFont;
use core::hash::{BuildHasherDefault, Hasher};
use parley::fontique::Blob;
use skrifa::{FontRef, MetadataProvider};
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

impl InlineRole {
    const fn voice_and_weight(self) -> (TextFont, u16) {
        match self {
            Self::SansMedium => (TextFont::Sans, 500),
            Self::SansRegular => (TextFont::Sans, 400),
            Self::MonoRegular => (TextFont::Mono, 400),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct InlineKey {
    text_hash: u64,
    role: InlineRole,
    font_gen: u64,
}

/// Canonical-size inline label LRU cache delegating cold shapes to the engine's `ParleyShaper`.
pub(crate) struct InlineTextCache {
    last_font_gen: u64,
    entries: FastMap<InlineKey, (String, Arc<CachedInlineLine>)>,
    ellipsis_sans_med: Option<Arc<CachedInlineLine>>,
    ellipsis_sans_reg: Option<Arc<CachedInlineLine>>,
    ellipsis_mono_reg: Option<Arc<CachedInlineLine>>,
    clock: u64,
}

impl Default for InlineTextCache {
    fn default() -> Self {
        Self {
            last_font_gen: u64::MAX,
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

impl InlineTextCache {
    #[must_use]
    pub(crate) fn cached_width_per_px(&self, text: &str, role: InlineRole) -> Option<f64> {
        let key = InlineKey {
            text_hash: fnv1a_bytes(text.as_bytes()),
            role,
            font_gen: self.last_font_gen,
        };
        self.entries
            .get(&key)
            .filter(|(cached, _)| cached == text)
            .map(|(_, line)| line.width_per_px)
    }

    fn sync_font_gen(&mut self, font_gen: u64) {
        if self.last_font_gen == font_gen {
            return;
        }
        self.last_font_gen = font_gen;
        self.entries.clear();
        self.ellipsis_sans_med = None;
        self.ellipsis_sans_reg = None;
        self.ellipsis_mono_reg = None;
    }

    pub(super) fn get_or_shape(
        &mut self,
        text: &str,
        role: InlineRole,
        layout: Option<LayoutHook<'_>>,
    ) -> Option<Arc<CachedInlineLine>> {
        if text.is_empty() {
            return None;
        }
        let (rt, font_gen) = layout?;
        self.sync_font_gen(font_gen);
        let key = InlineKey {
            text_hash: fnv1a_bytes(text.as_bytes()),
            role,
            font_gen,
        };
        self.clock = self.clock.saturating_add(1);
        let tick = self.clock;
        if let Some((cached_text, line)) = self.entries.get_mut(&key)
            && cached_text == text
        {
            return Some(Arc::clone(line));
        }
        let mut shaped = shape_canonical(rt, text, role)?;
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
        layout: Option<LayoutHook<'_>>,
    ) -> Option<Arc<CachedInlineLine>> {
        let (rt, font_gen) = layout?;
        self.sync_font_gen(font_gen);
        let slot = match role {
            InlineRole::SansMedium => &self.ellipsis_sans_med,
            InlineRole::SansRegular => &self.ellipsis_sans_reg,
            InlineRole::MonoRegular => &self.ellipsis_mono_reg,
        };
        if let Some(hit) = slot {
            return Some(Arc::clone(hit));
        }
        let arc = Arc::new(shape_canonical(rt, "...", role)?);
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
}

#[expect(clippy::cast_possible_truncation, reason = "glyph metrics f32")]
fn shape_canonical(
    rt: &std::sync::Mutex<crate::layout_cache::LayoutRuntime>,
    text: &str,
    role: InlineRole,
) -> Option<CachedInlineLine> {
    let (voice, weight) = role.voice_and_weight();
    let (width, shaped, blobs, needed_scripts) =
        rt.lock()
            .ok()?
            .shaper
            .shape_inline_label(text, voice, weight, UNIT_SHAPE_PX)?;
    let inv_unit = 1.0 / UNIT_SHAPE_PX as f32;
    let glyphs = shaped
        .into_iter()
        .map(|g| CanonicalGlyph {
            blob_id: g.blob_id,
            font_index: g.font_index,
            normalized_coords: g.normalized_coords.to_vec(),
            glyph_id: g.glyph_id,
            x_per_px: g.x as f32 * inv_unit,
            y_offset_per_px: g.y as f32 * inv_unit,
            font_size_per_px: g.font_size * inv_unit,
            advance_per_px: g.advance * inv_unit,
        })
        .collect();
    Some(CachedInlineLine {
        width_per_px: width / UNIT_SHAPE_PX,
        glyphs,
        blobs,
        needed_scripts,
        last_used: 0,
    })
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
