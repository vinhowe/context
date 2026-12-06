use super::cache::{BoundedLru, fnv1a_bytes};
use crate::geometry::LayoutHook;
use canvas_layout::FontBlobMap;
use canvas_schema::TextFont;
use std::fmt;
use std::sync::Arc;

pub(super) const UNIT_SHAPE_PX: f64 = 16.0;
const INLINE_CACHE_CAPACITY: usize = 256;
const WRAP_CACHE_CAPACITY: usize = 128;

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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum InlineRole {
    SansMedium = 0,
    SansRegular = 1,
    MonoRegular = 2,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct InlineKey {
    text_hash: u64,
    role: InlineRole,
    font_gen: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct WrapKey {
    text_hash: u64,
    role: InlineRole,
    max_em_centi: u32,
    max_lines: u8,
    font_gen: u64,
}

/// Canonical-size inline label LRU cache delegating cold shapes to the engine's `ParleyShaper`.
pub(crate) struct InlineTextCache {
    last_font_gen: u64,
    entries: BoundedLru<InlineKey, (String, Arc<CachedInlineLine>)>,
    wrapped: BoundedLru<WrapKey, (String, Arc<Vec<String>>)>,
    ellipsis: [Option<Arc<CachedInlineLine>>; 3],
    space_em: [Option<f64>; 3],
}

impl Default for InlineTextCache {
    fn default() -> Self {
        Self {
            last_font_gen: u64::MAX,
            entries: BoundedLru::new(INLINE_CACHE_CAPACITY),
            wrapped: BoundedLru::new(WRAP_CACHE_CAPACITY),
            ellipsis: [None, None, None],
            space_em: [None, None, None],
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
            .peek_if(&key, |(cached, _)| cached == text)
            .map(|(_, line)| line.width_per_px)
    }

    fn sync_font_gen(&mut self, font_gen: u64) {
        if self.last_font_gen == font_gen {
            return;
        }
        self.last_font_gen = font_gen;
        self.entries.clear();
        self.wrapped.clear();
        self.ellipsis = [None, None, None];
        self.space_em = [None, None, None];
    }

    pub(super) fn measure_word_em(
        &mut self,
        word: &str,
        role: InlineRole,
        layout: Option<LayoutHook<'_>>,
    ) -> f64 {
        #[expect(clippy::cast_precision_loss, reason = "fallback char count to f64")]
        let fallback = || word.chars().count() as f64 * 0.55;
        let Some((rt, font_gen)) = layout else {
            return fallback();
        };
        self.sync_font_gen(font_gen);
        let (voice, weight) = role.voice_and_weight();
        rt.lock()
            .ok()
            .and_then(|mut g| {
                g.shaper
                    .shape_inline_label(word, voice, weight, UNIT_SHAPE_PX)
            })
            .map_or_else(fallback, |(width, _, _, _)| width / UNIT_SHAPE_PX)
    }

    pub(super) fn space_width_em(
        &mut self,
        role: InlineRole,
        layout: Option<LayoutHook<'_>>,
    ) -> f64 {
        let Some((rt, font_gen)) = layout else {
            return 0.28;
        };
        self.sync_font_gen(font_gen);
        if let Some(Some(w)) = self.space_em.get(role as usize) {
            return *w;
        }
        let (voice, weight) = role.voice_and_weight();
        let w = rt
            .lock()
            .ok()
            .and_then(|mut g| {
                g.shaper
                    .shape_inline_label(" ", voice, weight, UNIT_SHAPE_PX)
            })
            .map_or(0.28, |(width, _, _, _)| (width / UNIT_SHAPE_PX).max(0.18));
        if let Some(slot) = self.space_em.get_mut(role as usize) {
            *slot = Some(w);
        }
        w
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive em width quantized to centi-em"
    )]
    pub(super) fn get_or_wrap(
        &mut self,
        trimmed: &str,
        limits: (f64, usize),
        style: (InlineRole, Option<LayoutHook<'_>>),
        compute: impl FnOnce(&mut Self) -> Vec<String>,
    ) -> Arc<Vec<String>> {
        let (max_em, max_lines) = limits;
        let (role, layout) = style;
        let font_gen = layout.map_or(0, |(_, g)| g);
        if layout.is_some() {
            self.sync_font_gen(font_gen);
        }
        let key = WrapKey {
            text_hash: fnv1a_bytes(trimmed.as_bytes()),
            role,
            max_em_centi: (max_em.clamp(0.0, 40_000.0) * 100.0).round() as u32,
            max_lines: u8::try_from(max_lines).unwrap_or(u8::MAX),
            font_gen,
        };
        if let Some((_, lines)) = self.wrapped.get_if(&key, |(s, _)| s == trimmed) {
            return Arc::clone(lines);
        }
        let arc = Arc::new(compute(self));
        self.wrapped
            .insert(key, (trimmed.to_owned(), Arc::clone(&arc)));
        arc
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
        if let Some((_, line)) = self.entries.get_if(&key, |(cached, _)| cached == text) {
            return Some(Arc::clone(line));
        }
        let arc = Arc::new(shape_canonical(rt, text, role)?);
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
        if let Some(Some(hit)) = self.ellipsis.get(role as usize) {
            return Some(Arc::clone(hit));
        }
        let arc = Arc::new(shape_canonical(rt, "...", role)?);
        if let Some(slot) = self.ellipsis.get_mut(role as usize) {
            *slot = Some(Arc::clone(&arc));
        }
        Some(arc)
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
    })
}
