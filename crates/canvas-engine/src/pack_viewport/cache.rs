//! Shared fast hashers (`FxHasher`, `Fnv1aHasher`), doc-revision cache, and bounded LRU map.

use canvas_schema::BoardId;
use canvas_sync::BoardDoc;
use core::hash::{BuildHasherDefault, Hash, Hasher};
use std::collections::{HashMap, HashSet};

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;
const MAX_JS_SAFE_HASH: u64 = 0x001f_ffff_ffff_ffff;

/// Fast non-cryptographic Fx-style hasher for internal engine maps and fingerprints.
#[derive(Debug, Default)]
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

pub(crate) type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FxHasher>>;
pub(crate) type FastSet<K> = HashSet<K, BuildHasherDefault<FxHasher>>;

/// Deterministic 64-bit FNV-1a hasher implementing [`Hasher`].
#[derive(Debug, Clone, Copy)]
pub(crate) struct Fnv1aHasher(u64);

impl Fnv1aHasher {
    pub(crate) const fn new() -> Self {
        Self(FNV_OFFSET_BASIS)
    }

    pub(crate) fn write_f64(&mut self, value: f64) {
        self.write_u64(if value == 0.0 { 0 } else { value.to_bits() });
    }
}

impl Hasher for Fnv1aHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0 ^ u64::from(b)).wrapping_mul(FNV_PRIME);
        }
    }

    fn write_u8(&mut self, i: u8) {
        self.0 = (self.0 ^ u64::from(i)).wrapping_mul(FNV_PRIME);
    }

    fn write_u16(&mut self, i: u16) {
        self.0 = (self.0 ^ u64::from(i)).wrapping_mul(FNV_PRIME);
    }

    fn write_u32(&mut self, i: u32) {
        self.0 = (self.0 ^ u64::from(i)).wrapping_mul(FNV_PRIME);
    }

    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0 ^ i).wrapping_mul(FNV_PRIME);
    }

    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64);
    }
}

pub(crate) fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut h = Fnv1aHasher::new();
    h.write(bytes);
    h.finish()
}

pub(crate) fn fnv1a_i16s(vals: &[i16]) -> u64 {
    let mut h = Fnv1aHasher::new();
    for &v in vals {
        h.write_u16(v.cast_unsigned());
    }
    h.finish()
}

/// Non-zero 53-bit-safe FNV-1a hash: lossless in both Rust/Swift `u64` and JavaScript `number`.
pub(crate) fn fnv1a_str_js53(s: &str) -> u64 {
    let mut h = Fnv1aHasher::new();
    h.write(&(s.len() as u64).to_le_bytes());
    h.write(s.as_bytes());
    let raw = h.finish();
    let folded = (raw ^ (raw >> 53)) & MAX_JS_SAFE_HASH;
    if folded == 0 { 1 } else { folded }
}

/// Doc-revision-scoped cache cleared whenever `BoardDoc` switches board, revision, or node count.
#[derive(Debug)]
pub(crate) struct DocRevCache<V> {
    synced_board: Option<BoardId>,
    synced_rev: u64,
    synced_len: usize,
    entries: FastMap<String, V>,
}

impl<V> Default for DocRevCache<V> {
    fn default() -> Self {
        Self {
            synced_board: None,
            synced_rev: 0,
            synced_len: 0,
            entries: FastMap::default(),
        }
    }
}

impl<V> DocRevCache<V> {
    pub(crate) fn sync_doc(&mut self, doc: &BoardDoc) {
        if self.synced_board.as_ref() == Some(&doc.id)
            && self.synced_rev == doc.revision
            && self.synced_len == doc.nodes.len()
        {
            return;
        }
        self.entries.clear();
        self.synced_board = Some(doc.id.clone());
        self.synced_rev = doc.revision;
        self.synced_len = doc.nodes.len();
    }

    pub(crate) fn get_or_insert_with(&mut self, key: &str, f: impl FnOnce() -> V) -> V
    where
        V: Clone,
    {
        if let Some(cached) = self.entries.get(key) {
            return cached.clone();
        }
        let val = f();
        self.entries.insert(key.to_owned(), val.clone());
        val
    }
}

/// Bounded LRU map keyed by `K` with monotonic access clock and exact-match predicate lookup.
#[derive(Debug)]
pub(crate) struct BoundedLru<K, V> {
    entries: FastMap<K, (V, u64)>,
    capacity: usize,
    clock: u64,
}

impl<K: Eq + Hash + Clone, V> BoundedLru<K, V> {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            entries: FastMap::with_capacity_and_hasher(
                capacity.min(256),
                BuildHasherDefault::default(),
            ),
            capacity: capacity.max(1),
            clock: 0,
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    pub(crate) fn peek_if(&self, key: &K, pred: impl FnOnce(&V) -> bool) -> Option<&V> {
        self.entries
            .get(key)
            .filter(|(v, _)| pred(v))
            .map(|(v, _)| v)
    }

    pub(crate) fn get_if(&mut self, key: &K, pred: impl FnOnce(&V) -> bool) -> Option<&V> {
        self.clock = self.clock.saturating_add(1);
        let tick = self.clock;
        let (v, last_used) = self.entries.get_mut(key)?;
        if !pred(v) {
            return None;
        }
        *last_used = tick;
        Some(v)
    }

    pub(crate) fn insert(&mut self, key: K, value: V) {
        if !self.entries.contains_key(&key)
            && self.entries.len() >= self.capacity
            && let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, ts))| *ts)
                .map(|(k, _)| k.clone())
        {
            self.entries.remove(&oldest);
        }
        self.clock = self.clock.saturating_add(1);
        self.entries.insert(key, (value, self.clock));
    }
}
