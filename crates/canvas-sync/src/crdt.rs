use std::collections::BTreeMap;

/// UTF-16 splice emitted by native `UITextView` (iPad) or DOM editors (Web).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Utf16Splice {
    pub utf16_start: usize,
    pub utf16_delete_len: usize,
    pub insert_text: String,
}

/// Thin abstraction over per-board text CRDTs (backed by `Loro` in Slice 2).
pub trait TextCrdt {
    fn get_text(&self, key: &str) -> String;
    fn apply_utf16_splice(&mut self, key: &str, splice: &Utf16Splice);
}

/// In-memory deterministic implementation used by Slice 0/1 walking skeleton and unit tests.
#[derive(Debug, Default, Clone)]
pub struct PlainTextCrdt {
    docs: BTreeMap<String, String>,
}

impl TextCrdt for PlainTextCrdt {
    fn get_text(&self, key: &str) -> String {
        self.docs.get(key).cloned().unwrap_or_default()
    }

    fn apply_utf16_splice(&mut self, key: &str, splice: &Utf16Splice) {
        let current = self.docs.entry(key.to_owned()).or_default();
        let mut units: Vec<u16> = current.encode_utf16().collect();
        let start = splice.utf16_start.min(units.len());
        let end = start
            .saturating_add(splice.utf16_delete_len)
            .min(units.len());
        let replacement: Vec<u16> = splice.insert_text.encode_utf16().collect();
        units.splice(start..end, replacement);
        *current = String::from_utf16_lossy(&units);
    }
}
