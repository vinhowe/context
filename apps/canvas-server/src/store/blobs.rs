use super::{BlobRecord, BoardStore, row_exists, to_i64_ms, to_u64_ms};
use canvas_schema::{MediaSource, Node, NodeKind};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::BTreeSet;

/// Cached per-host favicon lookup record (`sha256 == None` represents a negative cache entry).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostFaviconRecord {
    pub sha256: Option<String>,
    pub mime: Option<String>,
    pub updated_at_ms: u64,
}

/// Normalize a 64-character hexadecimal `sha256` digest to lowercase ASCII.
#[must_use]
pub fn normalize_sha256(raw: &str) -> Option<String> {
    if raw.len() == 64 && raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(raw.to_ascii_lowercase())
    } else {
        None
    }
}

/// Extract normalized `sha256` blob hashes referenced by `NodeKind::Media` nodes.
#[must_use]
pub(super) fn extract_board_blob_hashes<'a>(
    nodes: impl IntoIterator<Item = &'a Node>,
) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for node in nodes {
        match &node.kind {
            NodeKind::Media { source, .. } => {
                let raw = match source {
                    MediaSource::Image { blob, .. } | MediaSource::PdfPage { blob, .. } => &blob.0,
                };
                if let Some(norm) = normalize_sha256(raw) {
                    out.insert(norm);
                }
            }
            NodeKind::LinkUnfurl {
                favicon_blob,
                thumbnail_blob,
                ..
            } => {
                for b in [favicon_blob.as_ref(), thumbnail_blob.as_ref()]
                    .into_iter()
                    .flatten()
                {
                    if let Some(norm) = normalize_sha256(&b.0) {
                        out.insert(norm);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

impl BoardStore {
    /// Upsert metadata for a content-addressed `sha256` blob.
    ///
    /// Sets `unreferenced_since_ms = NULL` if any board currently references `sha256`,
    /// otherwise initializes/refreshes `unreferenced_since_ms = now_ms` for delayed orphan GC.
    ///
    /// # Errors
    /// Returns an error string if `SQLite` write fails.
    pub fn upsert_blob(
        &self,
        sha256: &str,
        mime: &str,
        byte_len: u64,
        now_ms: u64,
    ) -> Result<(), String> {
        let len_i64 = i64::try_from(byte_len).unwrap_or(i64::MAX);
        let now_i64 = to_i64_ms(now_ms);
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO blobs (sha256, mime, byte_len, created_at_ms, unreferenced_since_ms)
                 VALUES (
                     ?1,
                     ?2,
                     ?3,
                     ?4,
                     CASE WHEN EXISTS (SELECT 1 FROM board_blobs WHERE sha256 = ?1) THEN NULL ELSE ?4 END
                 )
                 ON CONFLICT(sha256) DO UPDATE SET
                     mime = excluded.mime,
                     byte_len = excluded.byte_len,
                     unreferenced_since_ms = CASE
                         WHEN EXISTS (SELECT 1 FROM board_blobs WHERE sha256 = excluded.sha256) THEN NULL
                         ELSE ?4
                     END",
                params![sha256, mime, len_i64, now_i64],
            )
            .map(|_| ())
            .map_err(|e| format!("sqlite upsert blob: {e}"))
        })
    }

    /// Look up cached favicon metadata for `host`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn get_host_favicon(&self, host: &str) -> Result<Option<HostFaviconRecord>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT sha256, mime, updated_at_ms FROM host_favicons WHERE host = ?1",
                params![host],
                |r| {
                    let updated: i64 = r.get(2)?;
                    Ok(HostFaviconRecord {
                        sha256: r.get(0)?,
                        mime: r.get(1)?,
                        updated_at_ms: to_u64_ms(updated),
                    })
                },
            )
            .optional()
            .map_err(|e| format!("sqlite get host_favicon: {e}"))
        })
    }

    /// Persist a positive or negative cached favicon entry for `host`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` write fails.
    pub fn upsert_host_favicon(
        &self,
        host: &str,
        sha256: Option<&str>,
        mime: Option<&str>,
        now_ms: u64,
    ) -> Result<(), String> {
        let now_i64 = to_i64_ms(now_ms);
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO host_favicons (host, sha256, mime, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(host) DO UPDATE SET
                     sha256 = excluded.sha256,
                     mime = excluded.mime,
                     updated_at_ms = excluded.updated_at_ms",
                params![host, sha256, mime, now_i64],
            )
            .map(|_| ())
            .map_err(|e| format!("sqlite upsert host_favicon: {e}"))
        })
    }

    /// Look up persisted metadata for `sha256`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn get_blob(&self, sha256: &str) -> Result<Option<BlobRecord>, String> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT sha256, mime, byte_len, created_at_ms, unreferenced_since_ms
                 FROM blobs WHERE sha256 = ?1",
                params![sha256],
                parse_blob_record_row,
            )
            .optional()
            .map_err(|e| format!("sqlite get blob: {e}"))
        })
    }

    /// Return `true` if `board_id` actively references `sha256` via `board_blobs`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn board_references_blob(&self, board_id: &str, sha256: &str) -> Result<bool, String> {
        self.with_conn(|conn| {
            row_exists(
                conn,
                "SELECT 1 FROM board_blobs WHERE board_id = ?1 AND sha256 = ?2",
                params![board_id, sha256],
            )
            .map_err(|e| format!("sqlite check board_blobs: {e}"))
        })
    }

    /// List `sha256` digests eligible for delayed GC (`unreferenced_since_ms <= cutoff_ms` and zero refs).
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn list_expired_unreferenced_blobs(&self, cutoff_ms: u64) -> Result<Vec<String>, String> {
        let cutoff_i64 = to_i64_ms(cutoff_ms);
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT sha256 FROM blobs
                     WHERE unreferenced_since_ms IS NOT NULL
                       AND unreferenced_since_ms <= ?1
                       AND NOT EXISTS (SELECT 1 FROM board_blobs WHERE board_blobs.sha256 = blobs.sha256)
                       AND NOT EXISTS (SELECT 1 FROM host_favicons WHERE host_favicons.sha256 = blobs.sha256)",
                )
                .map_err(|e| format!("sqlite prepare expired blobs: {e}"))?;
            let rows = stmt
                .query_map(params![cutoff_i64], |r| r.get::<_, String>(0))
                .map_err(|e| format!("sqlite query expired blobs: {e}"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("sqlite read expired blob row: {e}"))
        })
    }

    /// Atomically delete a `blobs` row only if it is still unreferenced and expired at `cutoff_ms`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` delete fails.
    pub fn delete_blob_if_expired(&self, sha256: &str, cutoff_ms: u64) -> Result<bool, String> {
        let cutoff_i64 = to_i64_ms(cutoff_ms);
        self.with_conn(|conn| {
            let changed = conn
                .execute(
                    "DELETE FROM blobs
                     WHERE sha256 = ?1
                       AND unreferenced_since_ms IS NOT NULL
                       AND unreferenced_since_ms <= ?2
                       AND NOT EXISTS (SELECT 1 FROM board_blobs WHERE sha256 = ?1)",
                    params![sha256, cutoff_i64],
                )
                .map_err(|e| format!("sqlite delete expired blob: {e}"))?;
            Ok(changed > 0)
        })
    }
}

pub(super) fn read_board_blob_hashes_tx(
    tx: &Transaction<'_>,
    board_id: &str,
) -> Result<BTreeSet<String>, String> {
    let mut stmt = tx
        .prepare("SELECT sha256 FROM board_blobs WHERE board_id = ?1")
        .map_err(|e| format!("sqlite prepare read board_blobs: {e}"))?;
    let rows = stmt
        .query_map(params![board_id], |r| r.get::<_, String>(0))
        .map_err(|e| format!("sqlite query board_blobs: {e}"))?;
    rows.collect::<Result<BTreeSet<_>, _>>()
        .map_err(|e| format!("sqlite read board_blobs row: {e}"))
}

pub(super) fn mark_blob_unreferenced_if_unused_tx(
    tx: &Transaction<'_>,
    sha256: &str,
    now_ms: u64,
) -> Result<(), String> {
    tx.execute(
        "UPDATE blobs
         SET unreferenced_since_ms = COALESCE(unreferenced_since_ms, ?2)
         WHERE sha256 = ?1
           AND NOT EXISTS (SELECT 1 FROM board_blobs WHERE sha256 = ?1)",
        params![sha256, to_i64_ms(now_ms)],
    )
    .map(|_| ())
    .map_err(|e| format!("sqlite stamp unreferenced blob: {e}"))
}

pub(super) fn sync_board_blobs_tx(
    tx: &Transaction<'_>,
    board_id: &str,
    desired: &BTreeSet<String>,
    now_ms: u64,
) -> Result<(), String> {
    let existing = read_board_blob_hashes_tx(tx, board_id)?;
    for sha in desired.difference(&existing) {
        tx.execute(
            "INSERT OR IGNORE INTO board_blobs (board_id, sha256) VALUES (?1, ?2)",
            params![board_id, sha],
        )
        .map_err(|e| format!("sqlite insert board_blob: {e}"))?;
        tx.execute(
            "UPDATE blobs SET unreferenced_since_ms = NULL WHERE sha256 = ?1",
            params![sha],
        )
        .map_err(|e| format!("sqlite clear blob unreferenced: {e}"))?;
    }
    for sha in existing.difference(desired) {
        tx.execute(
            "DELETE FROM board_blobs WHERE board_id = ?1 AND sha256 = ?2",
            params![board_id, sha],
        )
        .map_err(|e| format!("sqlite delete board_blob: {e}"))?;
        mark_blob_unreferenced_if_unused_tx(tx, sha, now_ms)?;
    }
    Ok(())
}

fn parse_blob_record_row(r: &rusqlite::Row<'_>) -> Result<BlobRecord, rusqlite::Error> {
    let byte_len: i64 = r.get(2)?;
    let created_ms: i64 = r.get(3)?;
    let unref_ms: Option<i64> = r.get(4)?;
    Ok(BlobRecord {
        sha256: r.get(0)?,
        mime: r.get(1)?,
        byte_len: u64::try_from(byte_len).unwrap_or(0),
        created_at_ms: to_u64_ms(created_ms),
        unreferenced_since_ms: unref_ms.map(to_u64_ms),
    })
}
