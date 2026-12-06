use super::cache::{BoundedLru, fnv1a_bytes};
use crate::geometry::LayoutHook;
use canvas_layout::FontBlobMap;
use canvas_schema::TextFont;
use std::fmt;
use std::sync::Arc;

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

/// Canonical-size inline label LRU cache delegating cold shapes to the engine's `ParleyShaper`.
pub(crate) struct InlineTextCache {
    last_font_gen: u64,
    entries: BoundedLru<InlineKey, (String, Arc<CachedInlineLine>)>,
    ellipsis: [Option<Arc<CachedInlineLine>>; 3],
}

impl Default for InlineTextCache {
    fn default() -> Self {
        Self {
            last_font_gen: u64::MAX,
            entries: BoundedLru::new(INLINE_CACHE_CAPACITY),
            ellipsis: [None, None, None],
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
        self.ellipsis = [None, None, None];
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
