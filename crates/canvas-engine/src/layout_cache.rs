//! Bounded layout cache (`CardLayoutCache`) & per-frame `TextCrdt` memoization (`PerFrameTextMemo`).
//!
//! Eliminates redundant Markdown parsing, `parley` text shaping, `RaTeX` math layout, and `Loro`
//! CRDT traversals across pan/zoom frames and multi-caller bounds queries (`scene.rs`, `editing.rs`,
//! `semantic.rs`, `inspect.rs`) so `prepare_frame` stays within the `<= 2.0ms` budget.

use canvas_layout::{
    CardLayout, MathLayouter, ParleyShaper, RatexMathLayouter, layout_card_styled_with_context,
};
use canvas_schema::{CardChrome, CardStyle, TextAlign, TextFont, TextSizing};
use canvas_sync::{TextCrdt, Utf16Splice};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

/// Default maximum number of cached card layouts retained in [`CardLayoutCache`].
pub const DEFAULT_LAYOUT_CACHE_CAPACITY: usize = 1024;

/// Cache key for [`CardLayoutCache`]: `(text_hash, style_hash, width_bits, font_generation)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct LayoutCacheKey {
    pub text_hash: u64,
    pub style_hash: u64,
    pub width_bits: u64,
    pub font_generation: u64,
}

#[derive(Debug, Clone)]
struct CacheEntry {
    text: String,
    style: CardStyle,
    layout: Arc<CardLayout>,
    last_used: u64,
}

/// Bounded LRU cache of shaped `CardLayout`s keyed by `(text_hash, style_hash, width_bits, font_generation)`
/// with exact `(text, style)` verification and automatic invalidation on `font_generation` bumps.
#[derive(Debug)]
pub struct CardLayoutCache {
    entries: HashMap<LayoutCacheKey, CacheEntry>,
    capacity: usize,
    font_generation: u64,
    access_clock: u64,
    hits: u64,
    misses: u64,
}

impl Default for CardLayoutCache {
    fn default() -> Self {
        Self::new(DEFAULT_LAYOUT_CACHE_CAPACITY)
    }
}

impl CardLayoutCache {
    #[must_use]
    pub fn new(capacity: usize) -> Self {
        Self {
            entries: HashMap::with_capacity(capacity.min(256)),
            capacity: capacity.max(1),
            font_generation: 0,
            access_clock: 0,
            hits: 0,
            misses: 0,
        }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[must_use]
    pub const fn font_generation(&self) -> u64 {
        self.font_generation
    }

    #[must_use]
    pub const fn hits(&self) -> u64 {
        self.hits
    }

    #[must_use]
    pub const fn misses(&self) -> u64 {
        self.misses
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Look up a cached layout matching `(text, style, width, font_generation)` with exact verification.
    pub fn get(
        &mut self,
        text: &str,
        style: &CardStyle,
        width: f64,
        font_generation: u64,
    ) -> Option<Arc<CardLayout>> {
        if self.font_generation != font_generation {
            self.entries.clear();
            self.font_generation = font_generation;
            return None;
        }
        let key = make_cache_key(text, style, width, font_generation);
        let clock = self.next_clock();
        if let Some(entry) = self.entries.get_mut(&key)
            && entry.text == text
            && entry.style == *style
        {
            entry.last_used = clock;
            self.hits = self.hits.saturating_add(1);
            return Some(Arc::clone(&entry.layout));
        }
        None
    }

    /// Insert or replace a cached layout for `(text, style, width, font_generation)`.
    pub fn insert(
        &mut self,
        key: LayoutCacheKey,
        text: &str,
        style: &CardStyle,
        layout: Arc<CardLayout>,
    ) {
        if self.font_generation != key.font_generation {
            self.entries.clear();
            self.font_generation = key.font_generation;
        }
        if !self.entries.contains_key(&key) && self.entries.len() >= self.capacity {
            self.evict_lru();
        }
        let clock = self.next_clock();
        self.entries.insert(
            key,
            CacheEntry {
                text: text.to_owned(),
                style: *style,
                layout,
                last_used: clock,
            },
        );
    }

    /// Return the cached [`CardLayout`] or compute via `shaper` + `math` and cache it.
    pub fn get_or_layout(
        &mut self,
        text: &str,
        style: &CardStyle,
        width_and_gen: (f64, u64),
        runtime: (&mut ParleyShaper, &dyn MathLayouter),
    ) -> Arc<CardLayout> {
        let (width, font_generation) = width_and_gen;
        if let Some(hit) = self.get(text, style, width, font_generation) {
            return hit;
        }
        self.misses = self.misses.saturating_add(1);
        let (shaper, math) = runtime;
        let computed = Arc::new(layout_card_styled_with_context(
            text,
            width,
            style,
            Some(shaper),
            math,
        ));
        let key = make_cache_key(text, style, width, font_generation);
        self.insert(key, text, style, Arc::clone(&computed));
        computed
    }

    fn next_clock(&mut self) -> u64 {
        self.access_clock = self.access_clock.saturating_add(1);
        self.access_clock
    }

    fn evict_lru(&mut self) {
        let oldest = self
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(k, _)| *k);
        if let Some(k) = oldest {
            self.entries.remove(&k);
        }
    }
}

/// Combined layout runtime owned by `CanvasEngine` (`ParleyShaper` + `RatexMathLayouter` + `CardLayoutCache`).
#[derive(Debug, Default)]
pub struct LayoutRuntime {
    pub shaper: ParleyShaper,
    pub math: RatexMathLayouter,
    pub cache: CardLayoutCache,
    pub(crate) widget_meta: crate::pack_media::WidgetMetaCache,
}

impl LayoutRuntime {
    pub fn layout_card(
        &mut self,
        text: &str,
        width: f64,
        style: &CardStyle,
        font_generation: u64,
    ) -> Arc<CardLayout> {
        self.cache.get_or_layout(
            text,
            style,
            (width, font_generation),
            (&mut self.shaper, &self.math),
        )
    }
}

/// Per-frame memoizing wrapper around any [`TextCrdt`] so `get_text` is traversed at most once
/// per `text_key` during `prepare_frame` (reusing the backing `HashMap` capacity across frames).
#[derive(Debug)]
pub struct PerFrameTextMemo<'a, T: TextCrdt> {
    inner: &'a T,
    memo: RefCell<HashMap<String, String>>,
}

impl<'a, T: TextCrdt> PerFrameTextMemo<'a, T> {
    #[must_use]
    pub fn with_backing(inner: &'a T, mut backing: HashMap<String, String>) -> Self {
        backing.clear();
        Self {
            inner,
            memo: RefCell::new(backing),
        }
    }

    #[must_use]
    pub fn into_backing(self) -> HashMap<String, String> {
        let mut map = self.memo.into_inner();
        map.clear();
        map
    }
}

impl<T: TextCrdt> TextCrdt for PerFrameTextMemo<'_, T> {
    fn get_text(&self, key: &str) -> String {
        if let Ok(guard) = self.memo.try_borrow()
            && let Some(cached) = guard.get(key)
        {
            return cached.clone();
        }
        let val = self.inner.get_text(key);
        if let Ok(mut guard) = self.memo.try_borrow_mut() {
            guard.insert(key.to_owned(), val.clone());
        }
        val
    }

    fn apply_utf16_splice(&mut self, _key: &str, _splice: &Utf16Splice) {}
}

#[must_use]
pub fn make_cache_key(
    text: &str,
    style: &CardStyle,
    width: f64,
    font_generation: u64,
) -> LayoutCacheKey {
    LayoutCacheKey {
        text_hash: hash_bytes_fnv1a(text.as_bytes()),
        style_hash: hash_card_style(style),
        width_bits: canonical_width_bits(width),
        font_generation,
    }
}

fn canonical_width_bits(width: f64) -> u64 {
    if !width.is_finite() || width == 0.0 {
        0.0_f64.to_bits()
    } else {
        width.to_bits()
    }
}

fn hash_bytes_fnv1a(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn hash_card_style(style: &CardStyle) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mix = |h: &mut u64, v: u64| {
        *h ^= v;
        *h = h.wrapping_mul(0x0100_0000_01b3);
    };
    let chrome_tag = match style.chrome {
        CardChrome::Card => 1,
        CardChrome::Loose => 2,
    };
    let sizing_tag = match style.sizing {
        TextSizing::AutoHeight => 1,
        TextSizing::AutoWidth => 2,
        TextSizing::Fixed => 3,
    };
    let align_tag = match style.align {
        TextAlign::Left => 1,
        TextAlign::Center => 2,
        TextAlign::Right => 3,
    };
    let font_tag = match style.font {
        TextFont::Serif => 1,
        TextFont::Sans => 2,
        TextFont::Mono => 3,
        TextFont::Sketch => 4,
        TextFont::Rounded => 5,
    };
    mix(&mut hash, chrome_tag);
    mix(&mut hash, sizing_tag);
    mix(&mut hash, align_tag);
    mix(&mut hash, font_tag);
    mix(&mut hash, style.base_font_size.to_bits());
    if let Some(c) = style.text_color {
        mix(&mut hash, 1);
        mix(&mut hash, u64::from(c.l.to_bits()));
        mix(&mut hash, u64::from(c.c.to_bits()));
        mix(&mut hash, u64::from(c.h.to_bits()));
        mix(&mut hash, u64::from(c.a.to_bits()));
    } else {
        mix(&mut hash, 0);
    }
    hash
}
