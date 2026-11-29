//! Shared font asset registry (`register_font`) populated at boot by Web, iPad, or Rust server/tests.
//!
//! Keeps font bytes out of the WASM binary (HTTP-cached on Web, `Bundle.main` on iPad) while giving
//! `canvas-layout` (`parley` / `skrifa` / `RaTeX`) deterministic identical font bytes everywhere.

use std::collections::BTreeMap;

/// Logical font key registered into [`FontRegistry`] (e.g., `"sans-regular"`, `"katex-main"`).
#[derive(Debug, Default)]
pub struct FontRegistry {
    fonts: BTreeMap<String, Vec<u8>>,
    generation: u64,
}

impl FontRegistry {
    /// Register or replace raw TrueType/OpenType font bytes for `key`.
    /// Returns `true` if the bytes changed (bumping `generation`).
    pub fn register(&mut self, key: String, bytes: Vec<u8>) -> bool {
        if key.is_empty() || bytes.is_empty() {
            return false;
        }
        if self.fonts.get(&key).is_some_and(|prev| prev == &bytes) {
            return false;
        }
        self.fonts.insert(key, bytes);
        self.generation = self.generation.saturating_add(1);
        true
    }

    #[must_use]
    pub fn get(&self, key: &str) -> Option<&[u8]> {
        self.fonts.get(key).map(Vec::as_slice)
    }

    #[must_use]
    pub fn count(&self) -> usize {
        self.fonts.len()
    }

    #[must_use]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &[u8])> {
        self.fonts.iter().map(|(k, v)| (k.as_str(), v.as_slice()))
    }
}
