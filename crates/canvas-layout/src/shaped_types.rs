//! Core shaped glyph and font-blob value types emitted by `ParleyShaper`.

use crate::markdown::RunKind;
use parley::fontique::Blob;
use std::collections::BTreeMap;
use std::fmt;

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

/// Inline-first variable-font normalized axis coordinates (zero heap allocation for ≤ 4 axes).
#[derive(Debug, Clone)]
pub enum NormalizedCoords {
    Inline { data: [i16; 4], len: u8 },
    Heap(std::sync::Arc<[i16]>),
}

impl NormalizedCoords {
    #[must_use]
    pub const fn is_inline(&self) -> bool {
        matches!(self, Self::Inline { .. })
    }

    pub(crate) fn from_bits_iter(iter: impl ExactSizeIterator<Item = i16>) -> Self {
        let len = iter.len();
        if len > 4 {
            return Self::Heap(iter.collect());
        }
        let mut data = [0_i16; 4];
        for (dst, bits) in data.iter_mut().zip(iter) {
            *dst = bits;
        }
        #[expect(clippy::cast_possible_truncation, reason = "len <= 4 fits u8")]
        Self::Inline {
            data,
            len: len as u8,
        }
    }
}

impl core::ops::Deref for NormalizedCoords {
    type Target = [i16];

    fn deref(&self) -> &[i16] {
        match self {
            Self::Inline { data, len } => data.get(..usize::from(*len)).unwrap_or(&[]),
            Self::Heap(arc) => arc,
        }
    }
}

impl PartialEq for NormalizedCoords {
    fn eq(&self, other: &Self) -> bool {
        **self == **other
    }
}

/// Single shaped glyph emitted by `parley` in card-local coordinates.
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedGlyph {
    pub blob_id: u64,
    pub font_index: u32,
    pub normalized_coords: NormalizedCoords,
    pub glyph_id: u32,
    /// Card-local baseline-origin X (px).
    pub x: f64,
    /// Card-local baseline-origin Y (px, y-down).
    pub y: f64,
    pub font_size: f32,
    pub advance: f32,
    pub kind: RunKind,
}
