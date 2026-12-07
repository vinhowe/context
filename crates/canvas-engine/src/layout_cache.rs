//! Bounded layout cache (`CardLayoutCache`) & per-frame `TextCrdt` memoization (`PerFrameTextMemo`).
//!
//! Eliminates redundant Markdown parsing, `parley` text shaping, `RaTeX` math layout, and `Loro`
//! CRDT traversals across pan/zoom frames and multi-caller bounds queries (`scene.rs`, `editing.rs`,
//! `semantic.rs`, `inspect.rs`) so `prepare_frame` stays within the `<= 2.0ms` budget.

use crate::pack_viewport::cache::{BoundedLru, Fnv1aHasher, fnv1a_bytes};
use canvas_layout::{
    CardLayout, MathLayout, MathLayouter, ParleyShaper, RatexMathLayouter,
    layout_card_styled_with_context,
};
use canvas_schema::{BoardId, CardStyle};
use canvas_sync::{TextCrdt, Utf16Splice};
use core::hash::{Hash, Hasher};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Default maximum number of cached card layouts retained in [`CardLayoutCache`].
pub const DEFAULT_LAYOUT_CACHE_CAPACITY: usize = 1024;
const DEFAULT_MATH_CACHE_CAPACITY: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct MathCacheKey {
    latex_hash: u64,
    display_mode: bool,
    body_size_bits: u64,
}

/// Bounded LRU wrapper around [`RatexMathLayouter`] so card resize and prose typing skip
/// re-parsing and re-laying out unchanged LaTeX equations.
#[derive(Debug)]
pub(crate) struct CachedMathLayouter {
    inner: RatexMathLayouter,
    entries: Mutex<BoundedLru<MathCacheKey, (String, MathLayout)>>,
}

impl Default for CachedMathLayouter {
    fn default() -> Self {
        Self {
            inner: RatexMathLayouter,
            entries: Mutex::new(BoundedLru::new(DEFAULT_MATH_CACHE_CAPACITY)),
        }
    }
}

impl MathLayouter for CachedMathLayouter {
    fn layout_math(&self, latex: &str, display_mode: bool) -> MathLayout {
        self.layout_math_sized(latex, display_mode, 14.0)
    }

    fn layout_math_sized(
        &self,
        latex: &str,
        display_mode: bool,
        body_font_size: f64,
    ) -> MathLayout {
        let key = MathCacheKey {
            latex_hash: fnv1a_bytes(latex.as_bytes()),
            display_mode,
            body_size_bits: canonical_width_bits(body_font_size),
        };
        if let Ok(mut guard) = self.entries.lock()
            && let Some((_, cached)) = guard.get_if(&key, |(s, _)| s == latex)
        {
            return cached.clone();
        }
        let computed = self
            .inner
            .layout_math_sized(latex, display_mode, body_font_size);
        if let Ok(mut guard) = self.entries.lock() {
            guard.insert(key, (latex.to_owned(), computed.clone()));
        }
        computed
    }
}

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
}

/// Bounded LRU cache of shaped `CardLayout`s keyed by `(text_hash, style_hash, width_bits, font_generation)`
/// with exact `(text, style)` verification and automatic invalidation on `font_generation` bumps.
#[derive(Debug)]
pub struct CardLayoutCache {
    entries: BoundedLru<LayoutCacheKey, CacheEntry>,
    font_generation: u64,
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
            entries: BoundedLru::new(capacity),
            font_generation: 0,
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
        let entry = self
            .entries
            .get_if(&key, |e| e.text == text && e.style == *style)?;
        self.hits = self.hits.saturating_add(1);
        Some(Arc::clone(&entry.layout))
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
        self.entries.insert(
            key,
            CacheEntry {
                text: text.to_owned(),
                style: *style,
                layout,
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
}

/// Combined layout runtime owned by `CanvasEngine` (`ParleyShaper` + `RatexMathLayouter` + `CardLayoutCache`).
#[derive(Debug, Default)]
pub struct LayoutRuntime {
    pub shaper: ParleyShaper,
    pub math: RatexMathLayouter,
    pub(crate) math_cache: CachedMathLayouter,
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
            (&mut self.shaper, &self.math_cache),
        )
    }
}

/// Per-frame memoizing wrapper around any [`TextCrdt`] so `get_text` is traversed at most once
/// per `text_key` during `prepare_frame` (reusing the backing `HashMap` capacity across frames).
const MAX_TEXT_MEMO_ENTRIES: usize = 4_096;

/// Revision-keyed backing store for [`PerFrameTextMemo`] that retains `Arc<str>` snapshots across
/// frames and tile bakes while `(board_id, text_revision)` is unchanged.
#[derive(Debug, Default)]
pub struct TextMemoBacking {
    board_id: Option<BoardId>,
    synced_rev: u64,
    map: HashMap<String, Arc<str>>,
}

#[derive(Debug)]
pub struct PerFrameTextMemo<'a, T: TextCrdt> {
    inner: &'a T,
    board_id: Option<BoardId>,
    synced_rev: u64,
    memo: RefCell<HashMap<String, Arc<str>>>,
}

impl<'a, T: TextCrdt> PerFrameTextMemo<'a, T> {
    #[must_use]
    pub fn with_backing(inner: &'a T, board_id: &BoardId, mut backing: TextMemoBacking) -> Self {
        let rev = inner.text_revision();
        let same_board = backing.board_id.as_ref() == Some(board_id);
        if !same_board || backing.synced_rev != rev || backing.map.len() > MAX_TEXT_MEMO_ENTRIES {
            backing.map.clear();
            backing.board_id = Some(board_id.clone());
            backing.synced_rev = rev;
        }
        Self {
            inner,
            board_id: backing.board_id,
            synced_rev: backing.synced_rev,
            memo: RefCell::new(backing.map),
        }
    }

    #[must_use]
    pub fn into_backing(self) -> TextMemoBacking {
        TextMemoBacking {
            board_id: self.board_id,
            synced_rev: self.synced_rev,
            map: self.memo.into_inner(),
        }
    }
}

impl<T: TextCrdt> TextCrdt for PerFrameTextMemo<'_, T> {
    fn get_text(&self, key: &str) -> String {
        self.get_text_arc(key).as_ref().to_owned()
    }

    fn get_text_arc(&self, key: &str) -> Arc<str> {
        if let Ok(guard) = self.memo.try_borrow()
            && let Some(cached) = guard.get(key)
        {
            return Arc::clone(cached);
        }
        let val = self.inner.get_text_arc(key);
        if let Ok(mut guard) = self.memo.try_borrow_mut() {
            guard.insert(key.to_owned(), Arc::clone(&val));
        }
        val
    }

    fn text_revision(&self) -> u64 {
        self.inner.text_revision()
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
        text_hash: fnv1a_bytes(text.as_bytes()),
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

fn hash_card_style(style: &CardStyle) -> u64 {
    let mut h = Fnv1aHasher::new();
    (
        style.chrome,
        style.sizing,
        style.align,
        style.vertical_align,
        style.font,
        style.shape,
        style.base_font_size.to_bits(),
        style
            .text_color
            .map(|c| (c.l.to_bits(), c.c.to_bits(), c.h.to_bits(), c.a.to_bits())),
    )
        .hash(&mut h);
    h.finish()
}
