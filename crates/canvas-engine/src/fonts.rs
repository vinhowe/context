//! Shared font asset registry (`register_font`) populated at boot by Web, iPad, or Rust server/tests.
//!
//! Keeps font bytes out of the WASM binary (HTTP-cached on Web, `Bundle.main` on iPad) while giving
//! `canvas-layout` (`parley` / `skrifa` / `RaTeX`) deterministic identical font bytes everywhere.

use canvas_layout::{is_math_font_key, strip_ttf_suffix};
use parley::fontique::Blob;
use ratex_font::FontId;
use std::collections::BTreeMap;
use std::path::Path;

/// Outcome of registering a font into [`FontRegistry`].
#[derive(Debug)]
pub(crate) struct RegisterFontOutcome {
    pub changed: bool,
    pub replaced_existing: bool,
    pub is_math_font: bool,
    pub canonical_key: String,
    pub blob: Option<Blob<u8>>,
}

/// Logical font key registered into [`FontRegistry`] (e.g., `"dm-sans-latin-wght-normal"`,
/// `"KaTeX_Main-Regular"`, `"Main-Regular"`).
#[derive(Debug, Default)]
pub struct FontRegistry {
    fonts: BTreeMap<String, Blob<u8>>,
    math_fonts: BTreeMap<&'static str, Blob<u8>>,
    by_blob_id: BTreeMap<u64, Blob<u8>>,
    generation: u64,
}

impl FontRegistry {
    /// Normalize a font key across `KaTeX_<name>`, `<name>`, and optional `.ttf` suffixes.
    #[must_use]
    pub fn normalize_key(key: &str) -> String {
        let stripped = strip_ttf_suffix(key);
        if let Some(fid) = parse_math_font_id(stripped) {
            return format!("KaTeX_{}", fid.as_str());
        }
        stripped.to_owned()
    }

    /// Register or replace raw TrueType/OpenType font bytes for `key`.
    /// Returns `true` if the bytes changed (bumping `generation`).
    #[expect(
        clippy::needless_pass_by_value,
        reason = "public API takes owned font key"
    )]
    pub fn register(&mut self, key: String, bytes: Vec<u8>) -> bool {
        self.register_detailed(&key, bytes).changed
    }

    pub(crate) fn register_detailed(&mut self, key: &str, bytes: Vec<u8>) -> RegisterFontOutcome {
        if key.is_empty() || bytes.is_empty() {
            return RegisterFontOutcome {
                changed: false,
                replaced_existing: false,
                is_math_font: false,
                canonical_key: String::new(),
                blob: None,
            };
        }
        let canonical_key = Self::normalize_key(key);
        let is_math_font = is_math_font_key(&canonical_key);

        if let Some(prev) = self.fonts.get(&canonical_key)
            && prev.data() == bytes.as_slice()
        {
            return RegisterFontOutcome {
                changed: false,
                replaced_existing: false,
                is_math_font,
                canonical_key,
                blob: None,
            };
        }

        let replaced_existing = if let Some(prev) = self.fonts.get(&canonical_key) {
            self.by_blob_id.remove(&prev.id());
            true
        } else {
            false
        };

        let blob = Blob::from(bytes);
        self.by_blob_id.insert(blob.id(), blob.clone());
        if is_math_font && let Some(fid) = parse_math_font_id(&canonical_key) {
            self.math_fonts.insert(fid.as_str(), blob.clone());
        }
        self.fonts.insert(canonical_key.clone(), blob.clone());
        self.generation = self.generation.saturating_add(1);

        RegisterFontOutcome {
            changed: true,
            replaced_existing,
            is_math_font,
            canonical_key,
            blob: Some(blob),
        }
    }

    /// Load all `.ttf` font files from `dir` in deterministic sorted filename order.
    ///
    /// Returns the number of `.ttf` files loaded from disk.
    ///
    /// # Errors
    /// Returns an `std::io::Error` if `dir` cannot be read or any `.ttf` file read fails.
    pub fn load_from_dir(&mut self, dir: &Path) -> std::io::Result<usize> {
        for_each_ttf_in_dir(dir, |stem, bytes| {
            let _ = self.register(stem.to_owned(), bytes);
        })
    }

    #[must_use]
    pub fn get(&self, key: &str) -> Option<&[u8]> {
        self.get_blob(key).map(Blob::data)
    }

    #[must_use]
    pub fn get_blob(&self, key: &str) -> Option<&Blob<u8>> {
        let norm = Self::normalize_key(key);
        if let Some(blob) = self.fonts.get(&norm) {
            return Some(blob);
        }
        let stripped = strip_ttf_suffix(key);
        if let Some(blob) = self.fonts.get(stripped) {
            return Some(blob);
        }
        if let Some(short) = stripped.strip_prefix("KaTeX_")
            && let Some(blob) = self.fonts.get(short)
        {
            return Some(blob);
        }
        if !stripped.starts_with("KaTeX_") {
            let katex_key = format!("KaTeX_{stripped}");
            if let Some(blob) = self.fonts.get(&katex_key) {
                return Some(blob);
            }
        }
        None
    }

    #[must_use]
    pub fn math_font(&self, id: FontId) -> Option<&Blob<u8>> {
        self.math_fonts.get(id.as_str())
    }

    #[must_use]
    pub fn blob_by_id(&self, blob_id: u64) -> Option<&Blob<u8>> {
        self.by_blob_id.get(&blob_id)
    }

    #[must_use]
    pub fn count(&self) -> usize {
        self.fonts.len()
    }

    #[must_use]
    pub fn math_font_count(&self) -> usize {
        self.math_fonts.len()
    }

    #[must_use]
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &[u8])> {
        self.fonts.iter().map(|(k, v)| (k.as_str(), v.data()))
    }

    pub fn iter_voice_blobs(&self) -> impl Iterator<Item = (&str, Blob<u8>)> {
        self.fonts
            .iter()
            .filter(|(k, _)| !is_math_font_key(k))
            .map(|(k, v)| (k.as_str(), v.clone()))
    }
}

pub(crate) fn for_each_ttf_in_dir(
    dir: &Path,
    mut on_font: impl FnMut(&str, Vec<u8>),
) -> std::io::Result<usize> {
    let mut paths = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("ttf"))
        {
            paths.push(path);
        }
    }
    paths.sort();
    let mut loaded = 0_usize;
    for path in paths {
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        on_font(stem, std::fs::read(&path)?);
        loaded = loaded.saturating_add(1);
    }
    Ok(loaded)
}

fn parse_math_font_id(stem: &str) -> Option<FontId> {
    let candidate = stem.strip_prefix("KaTeX_").unwrap_or(stem);
    let fid = FontId::parse(candidate)?;
    if matches!(
        fid,
        FontId::CjkRegular | FontId::CjkFallback | FontId::EmojiFallback
    ) {
        None
    } else {
        Some(fid)
    }
}
