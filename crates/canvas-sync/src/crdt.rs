use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use canvas_schema::ClientId;
use loro::{ExportMode, LoroDoc, LoroValue, ValueOrContainer};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

const TEXTS_ROOT: &str = "texts";

/// UTF-16 splice emitted by native `UITextView` (iPad) or DOM editors (Web).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Utf16Splice {
    pub utf16_start: usize,
    pub utf16_delete_len: usize,
    pub insert_text: String,
}

/// Thin abstraction over per-board text CRDTs.
pub trait TextCrdt {
    fn get_text(&self, key: &str) -> String;
    fn get_text_arc(&self, key: &str) -> Arc<str> {
        Arc::from(self.get_text(key))
    }
    fn text_revision(&self) -> u64 {
        0
    }
    fn apply_utf16_splice(&mut self, key: &str, splice: &Utf16Splice);
}

/// Deterministic in-memory fallback kept for lightweight unit tests.
#[derive(Debug, Default, Clone)]
pub struct PlainTextCrdt {
    docs: BTreeMap<String, String>,
    revision: u64,
}

impl TextCrdt for PlainTextCrdt {
    fn get_text(&self, key: &str) -> String {
        self.docs.get(key).cloned().unwrap_or_default()
    }

    fn text_revision(&self) -> u64 {
        self.revision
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
        self.revision = self.revision.saturating_add(1);
    }
}

/// Production per-board `Loro` text CRDT (`Map<NodeId, LoroText>`) with native UTF-16 splices,
/// deterministic peer IDs (for DST), and cursor-preserving remote merges.
pub struct LoroTextCrdt {
    doc: LoroDoc,
    peer_id: u64,
    cached_texts: HashMap<String, Arc<str>>,
    empty_text: Arc<str>,
    revision: u64,
}

impl core::fmt::Debug for LoroTextCrdt {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("LoroTextCrdt")
            .field("peer_id", &self.peer_id)
            .field("keys", &self.cached_texts.len())
            .finish_non_exhaustive()
    }
}

impl Clone for LoroTextCrdt {
    fn clone(&self) -> Self {
        let mut copy = Self::new(self.peer_id);
        if !self.doc.oplog_vv().is_empty() {
            let snap = self.export_snapshot();
            if !snap.is_empty() {
                let _ = copy.import_bytes(&snap);
            }
        }
        copy
    }
}

impl Default for LoroTextCrdt {
    fn default() -> Self {
        Self::new(1)
    }
}

impl LoroTextCrdt {
    #[must_use]
    pub fn new(peer_id: u64) -> Self {
        let doc = LoroDoc::new();
        let safe_peer = peer_id.max(1);
        let _ = doc.set_peer_id(safe_peer);
        Self {
            doc,
            peer_id: safe_peer,
            cached_texts: HashMap::new(),
            empty_text: Arc::from(""),
            revision: 0,
        }
    }

    fn rebuild_cache(&mut self) {
        self.cached_texts.clear();
        let map = self.doc.get_map(TEXTS_ROOT);
        let deep = map.get_deep_value();
        if let LoroValue::Map(entries) = deep {
            for (k, v) in entries.iter() {
                if let LoroValue::String(s) = v {
                    self.cached_texts.insert(k.clone(), Arc::from(s.as_str()));
                }
            }
        }
    }

    #[must_use]
    pub fn for_client(client_id: &ClientId) -> Self {
        Self::new(client_peer_id(client_id))
    }

    pub fn set_client_id(&mut self, client_id: &ClientId) {
        let peer_id = client_peer_id(client_id);
        self.peer_id = peer_id;
        let _ = self.doc.set_peer_id(peer_id);
    }

    /// Apply a UTF-16 splice and return the binary `Loro` delta update bytes for broadcast.
    pub fn apply_utf16_splice_delta(&mut self, key: &str, splice: &Utf16Splice) -> Vec<u8> {
        let before = self.doc.oplog_vv();
        let map = self.doc.get_map(TEXTS_ROOT);
        let Ok(text) = map.ensure_mergeable_text(key) else {
            return Vec::new();
        };
        let len_utf16 = text.len_utf16();
        let start = splice.utf16_start.min(len_utf16);
        let del = splice.utf16_delete_len.min(len_utf16.saturating_sub(start));
        let _ = text.splice_utf16(start, del, &splice.insert_text);
        self.doc.commit();
        let updated = text.to_string();
        self.cached_texts.insert(key.to_owned(), Arc::from(updated));
        self.revision = self.revision.saturating_add(1);
        self.doc
            .export(ExportMode::updates(&before))
            .unwrap_or_default()
    }

    /// Export a full `Loro` snapshot of all card texts on the board.
    #[must_use]
    pub fn export_snapshot(&self) -> Vec<u8> {
        self.doc.export(ExportMode::Snapshot).unwrap_or_default()
    }

    /// Export a base64-encoded full `Loro` snapshot (or `None` when empty).
    #[must_use]
    pub fn export_snapshot_b64(&self) -> Option<String> {
        if self.cached_texts.is_empty() && self.doc.get_map(TEXTS_ROOT).is_empty() {
            return None;
        }
        let bytes = self.export_snapshot();
        (!bytes.is_empty()).then(|| BASE64.encode(bytes))
    }

    /// Encode raw `Loro` update bytes as base64 for JSON WebSocket transport.
    #[must_use]
    pub fn encode_b64(bytes: &[u8]) -> String {
        BASE64.encode(bytes)
    }

    /// Merge raw `Loro` snapshot or update bytes; returns `Ok(true)` if the document changed.
    ///
    /// # Errors
    /// Returns an error string if the binary payload is malformed.
    pub fn import_bytes(&mut self, bytes: &[u8]) -> Result<bool, String> {
        if bytes.is_empty() {
            return Ok(false);
        }
        let before = self.doc.oplog_vv();
        self.doc
            .import(bytes)
            .map_err(|e| format!("loro import error: {e}"))?;
        let changed = self.doc.oplog_vv() != before;
        if changed {
            self.rebuild_cache();
            self.revision = self.revision.saturating_add(1);
        }
        Ok(changed)
    }

    /// Decode and merge a base64-encoded `Loro` update or snapshot.
    ///
    /// # Errors
    /// Returns an error string if base64 decoding or `Loro` import fails.
    pub fn import_b64(&mut self, b64: &str) -> Result<bool, String> {
        let bytes = BASE64
            .decode(b64)
            .map_err(|e| format!("invalid base64 text update: {e}"))?;
        self.import_bytes(&bytes)
    }

    /// Merge a base64 `Loro` update while translating an active editor's UTF-16 caret cleanly
    /// through any remote insertions/deletions in `active_key`.
    ///
    /// # Errors
    /// Returns an error string if decoding or import fails.
    pub fn import_b64_preserving_caret(
        &mut self,
        b64: &str,
        active_key: &str,
        caret_utf16: usize,
    ) -> Result<(bool, usize), String> {
        let before_text = self.get_text(active_key);
        let unicode_pos = utf16_to_unicode_offset(&before_text, caret_utf16);
        let cursor = self
            .doc
            .get_map(TEXTS_ROOT)
            .get(active_key)
            .and_then(|val| match val {
                ValueOrContainer::Container(loro::Container::Text(text)) => {
                    text.get_cursor(unicode_pos, loro::cursor::Side::Right)
                }
                _ => None,
            });

        let changed = self.import_b64(b64)?;
        let after_text = self.get_text(active_key);
        let after_utf16_len: usize = after_text.chars().map(char::len_utf16).sum();
        let next_caret = cursor
            .and_then(|c| self.doc.get_cursor_pos(&c).ok())
            .map_or_else(
                || caret_utf16.min(after_utf16_len),
                |pos| unicode_to_utf16_offset(&after_text, pos.current.pos),
            );
        Ok((changed, next_caret))
    }

    /// Deterministic snapshot of all `(key, text)` entries (used for canonical hashing & DST).
    #[must_use]
    pub fn all_texts(&self) -> BTreeMap<String, String> {
        self.cached_texts
            .iter()
            .map(|(k, v)| (k.clone(), v.as_ref().to_owned()))
            .collect()
    }
}

impl TextCrdt for LoroTextCrdt {
    fn get_text(&self, key: &str) -> String {
        self.cached_texts
            .get(key)
            .map(|s| s.as_ref().to_owned())
            .unwrap_or_default()
    }

    fn get_text_arc(&self, key: &str) -> Arc<str> {
        self.cached_texts
            .get(key)
            .map_or_else(|| Arc::clone(&self.empty_text), Arc::clone)
    }

    fn text_revision(&self) -> u64 {
        self.revision
    }

    fn apply_utf16_splice(&mut self, key: &str, splice: &Utf16Splice) {
        let _ = self.apply_utf16_splice_delta(key, splice);
    }
}

fn client_peer_id(client_id: &ClientId) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in client_id.0.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash.max(1)
}

fn utf16_to_unicode_offset(text: &str, utf16_target: usize) -> usize {
    let mut utf16 = 0_usize;
    let mut chars = 0_usize;
    for ch in text.chars() {
        if utf16 >= utf16_target {
            break;
        }
        utf16 = utf16.saturating_add(ch.len_utf16());
        chars = chars.saturating_add(1);
    }
    chars
}

fn unicode_to_utf16_offset(text: &str, unicode_target: usize) -> usize {
    text.chars().take(unicode_target).map(char::len_utf16).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loro_merges_concurrent_utf16_splices_and_preserves_caret() {
        let mut a = LoroTextCrdt::for_client(&ClientId("peer-a".to_owned()));
        let mut b = LoroTextCrdt::for_client(&ClientId("peer-b".to_owned()));

        let init = a.apply_utf16_splice_delta(
            "card-1",
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Hello world".to_owned(),
            },
        );
        assert!(b.import_bytes(&init).unwrap());

        // Peer B inserts "Beautiful " at the beginning while Peer A's caret sits at index 6 ("world").
        let delta_b = b.apply_utf16_splice_delta(
            "card-1",
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Beautiful ".to_owned(),
            },
        );
        // Peer A simultaneously appends "!" at the end.
        let delta_a = a.apply_utf16_splice_delta(
            "card-1",
            &Utf16Splice {
                utf16_start: 11,
                utf16_delete_len: 0,
                insert_text: "!".to_owned(),
            },
        );

        let b64_b = LoroTextCrdt::encode_b64(&delta_b);
        let (changed, next_caret) = a.import_b64_preserving_caret(&b64_b, "card-1", 6).unwrap();
        assert!(changed);
        // Caret shifted forward by "Beautiful ".len() (10) -> 16!
        assert_eq!(next_caret, 16);

        assert!(b.import_bytes(&delta_a).unwrap());
        assert_eq!(a.get_text("card-1"), "Beautiful Hello world!");
        assert_eq!(b.get_text("card-1"), "Beautiful Hello world!");
    }
}
