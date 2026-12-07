use super::blobs::{extract_board_blob_hashes, sync_board_blobs_tx};
use super::search::{extract_searchable_content_from_doc, sync_fts_for_existing_board_tx};
use super::{BoardStore, default_title_for_id, is_board_deleted_tx, now_unix_ms, to_i64_ms};
use canvas_schema::{BoardId, Node, NodeKind, NodeOp};
use canvas_sync::{BoardDoc, CommittedOp, SyncServerState};
use rusqlite::{Connection, OptionalExtension, Transaction, params};

const MAX_PERSISTED_OPS_PER_BOARD: i64 = 2_048;
const SNAPSHOT_CHECKPOINT_INTERVAL: u64 = 256;
type PersistedBoardRow = (i64, Option<i64>, String, Option<Vec<u8>>);

fn ops_affect_fts(ops: &[NodeOp]) -> bool {
    ops.iter().any(|op| match op {
        NodeOp::Remove(_) => true,
        NodeOp::Upsert(node) => match &node.kind {
            NodeKind::Ink(stroke) => stroke
                .ocr_text
                .as_deref()
                .is_some_and(|t| !t.trim().is_empty()),
            NodeKind::Group => false,
            _ => true,
        },
    })
}

fn ops_affect_blobs(ops: &[NodeOp]) -> bool {
    ops.iter().any(|op| match op {
        NodeOp::Remove(_) => true,
        NodeOp::Upsert(node) => matches!(node.kind, NodeKind::Media { .. }),
    })
}

impl BoardStore {
    /// Load a board's persisted state, replaying any delta `board_ops` newer than `snapshot_seq`.
    #[must_use]
    pub fn load_board(&self, board_id: &BoardId) -> SyncServerState {
        let Ok(conn) = self.conn.lock() else {
            return SyncServerState::new(board_id.clone());
        };
        let row: Option<PersistedBoardRow> = conn
            .query_row(
                "SELECT server_seq, snapshot_seq, nodes_json, text_snapshot FROM boards WHERE board_id = ?1",
                params![&board_id.0],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .ok()
            .flatten();

        let Some((seq_i64, snap_seq_opt, nodes_json, text_snapshot)) = row else {
            return SyncServerState::new(board_id.clone());
        };
        let server_seq = u64::try_from(seq_i64).unwrap_or(0);
        let snap_seq = snap_seq_opt
            .and_then(|s| u64::try_from(s).ok())
            .unwrap_or(server_seq);
        let mut nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
        let op_log = load_op_log(&conn, &board_id.0);
        if snap_seq < server_seq {
            let mut doc = BoardDoc::new(board_id.clone());
            for n in nodes {
                doc.nodes.insert(n.id.clone(), n);
            }
            for entry in &op_log {
                if entry.server_seq > snap_seq {
                    doc.apply_ops_sanitized(&entry.ops);
                }
            }
            nodes = doc.nodes.into_values().collect();
        }
        SyncServerState::from_persisted(
            board_id.clone(),
            server_seq,
            nodes,
            op_log,
            text_snapshot.as_deref(),
        )
    }

    /// Persist an accepted commit incrementally (with periodic `nodes_json` checkpointing).
    ///
    /// # Errors
    /// Returns an error message string if serialization or `SQLite` commit fails.
    pub fn persist_commit(
        &self,
        state: &SyncServerState,
        entry: &CommittedOp,
    ) -> Result<(), String> {
        self.persist_board_state(state, Some(entry))
    }

    /// Persist the updated `Loro` text snapshot and update `FTS5` content atomically.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` upsert fails.
    pub fn persist_text_snapshot(&self, state: &SyncServerState) -> Result<(), String> {
        self.persist_board_state(state, None)
    }

    /// Persist a board's text snapshot or committed op delta atomically.
    ///
    /// # Errors
    /// Returns an error string if serialization or `SQLite` commit fails.
    pub fn persist_board_state(
        &self,
        state: &SyncServerState,
        op: Option<&CommittedOp>,
    ) -> Result<(), String> {
        let board_id = &state.doc.id.0;
        let now_ms = now_unix_ms();
        match op {
            Some(entry) => self.persist_commit_inner(state, entry, now_ms),
            None => self.persist_text_inner(state, board_id, now_ms),
        }
    }

    fn persist_commit_inner(
        &self,
        state: &SyncServerState,
        entry: &CommittedOp,
        now_ms: u64,
    ) -> Result<(), String> {
        let board_id = &state.doc.id.0;
        let op_json = serde_json::to_string(entry).map_err(|e| format!("serialize op: {e}"))?;
        let entry_seq_i64 = i64::try_from(entry.server_seq).unwrap_or(i64::MAX);
        let server_seq_i64 = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
        let node_count_i64 = i64::try_from(state.doc.nodes.len()).unwrap_or(i64::MAX);
        let needs_fts = ops_affect_fts(&entry.ops);
        let needs_blobs = ops_affect_blobs(&entry.ops);
        let fts_content =
            needs_fts.then(|| extract_searchable_content_from_doc(&state.doc, &state.text));
        let desired_blobs =
            needs_blobs.then(|| extract_board_blob_hashes(state.doc.nodes.values()));
        let force_checkpoint = state.server_seq % SNAPSHOT_CHECKPOINT_INTERVAL == 0;

        self.with_tx(|tx| {
            if is_board_deleted_tx(tx, board_id)
                .map_err(|e| format!("sqlite check tombstone: {e}"))?
            {
                return Ok(());
            }
            let delta_updated = if force_checkpoint {
                0
            } else {
                tx.execute(
                    "UPDATE boards
                     SET updated_at_ms = ?1, server_seq = ?2, node_count = ?3
                     WHERE board_id = ?4 AND snapshot_seq IS NOT NULL AND (?2 - snapshot_seq) < ?5",
                    params![
                        to_i64_ms(now_ms),
                        server_seq_i64,
                        node_count_i64,
                        board_id,
                        i64::try_from(SNAPSHOT_CHECKPOINT_INTERVAL).unwrap_or(256),
                    ],
                )
                .map_err(|e| format!("sqlite delta update board: {e}"))?
            };

            let checkpointed_seq = if delta_updated == 0 {
                let nodes_json = serialize_nodes(state)?;
                let text_snap = state.text.export_snapshot();
                upsert_board_full_tx(tx, state, &nodes_json, Some(&text_snap), now_ms)?;
                Some(server_seq_i64)
            } else {
                None
            };

            persist_op_entry_tx(tx, board_id, entry_seq_i64, &op_json, checkpointed_seq)?;
            if let Some(content) = fts_content.as_deref() {
                sync_fts_for_existing_board_tx(tx, board_id, content)?;
            } else if delta_updated == 0 {
                let content = extract_searchable_content_from_doc(&state.doc, &state.text);
                sync_fts_for_existing_board_tx(tx, board_id, &content)?;
            }
            if let Some(blobs) = desired_blobs.as_ref() {
                sync_board_blobs_tx(tx, board_id, blobs, now_ms)?;
            } else if delta_updated == 0 {
                let blobs = extract_board_blob_hashes(state.doc.nodes.values());
                sync_board_blobs_tx(tx, board_id, &blobs, now_ms)?;
            }
            Ok(())
        })
    }

    fn persist_text_inner(
        &self,
        state: &SyncServerState,
        board_id: &str,
        now_ms: u64,
    ) -> Result<(), String> {
        let text_snap = state.text.export_snapshot();
        let content = extract_searchable_content_from_doc(&state.doc, &state.text);
        self.with_tx(|tx| {
            if is_board_deleted_tx(tx, board_id)
                .map_err(|e| format!("sqlite check tombstone: {e}"))?
            {
                return Ok(());
            }
            let updated = tx
                .execute(
                    "UPDATE boards SET updated_at_ms = ?1, text_snapshot = ?2 WHERE board_id = ?3",
                    params![to_i64_ms(now_ms), &text_snap, board_id],
                )
                .map_err(|e| format!("sqlite persist text snapshot: {e}"))?;
            if updated == 0 {
                let nodes_json = serialize_nodes(state)?;
                let desired_blobs = extract_board_blob_hashes(state.doc.nodes.values());
                upsert_board_full_tx(tx, state, &nodes_json, Some(&text_snap), now_ms)?;
                sync_board_blobs_tx(tx, board_id, &desired_blobs, now_ms)?;
            }
            sync_fts_for_existing_board_tx(tx, board_id, &content)?;
            Ok(())
        })
    }
}

fn serialize_nodes(state: &SyncServerState) -> Result<String, String> {
    let nodes: Vec<&Node> = state.doc.nodes.values().collect();
    serde_json::to_string(&nodes).map_err(|e| format!("serialize nodes: {e}"))
}

fn upsert_board_full_tx(
    tx: &Transaction<'_>,
    state: &SyncServerState,
    nodes_json: &str,
    text_snap: Option<&[u8]>,
    now_ms: u64,
) -> Result<(), String> {
    let board_id = &state.doc.id.0;
    let seq = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
    let node_count = i64::try_from(state.doc.nodes.len()).unwrap_or(i64::MAX);
    tx.execute(
        "INSERT INTO boards (
            board_id, title, parent_folder_id, tags_json, archived,
            created_at_ms, updated_at_ms, server_seq, node_count, snapshot_seq, nodes_json, text_snapshot
         ) VALUES (?1, ?2, NULL, '[]', 0, ?3, ?3, ?4, ?5, ?4, ?6, ?7)
         ON CONFLICT(board_id) DO UPDATE SET
           updated_at_ms = excluded.updated_at_ms,
           server_seq = excluded.server_seq,
           node_count = excluded.node_count,
           snapshot_seq = excluded.snapshot_seq,
           nodes_json = excluded.nodes_json,
           text_snapshot = COALESCE(excluded.text_snapshot, boards.text_snapshot)",
        params![
            board_id,
            default_title_for_id(board_id),
            to_i64_ms(now_ms),
            seq,
            node_count,
            nodes_json,
            text_snap,
        ],
    )
    .map(|_| ())
    .map_err(|e| format!("sqlite upsert board: {e}"))
}

fn persist_op_entry_tx(
    tx: &Transaction<'_>,
    board_id: &str,
    entry_seq_i64: i64,
    op_json: &str,
    checkpointed_seq: Option<i64>,
) -> Result<(), String> {
    tx.execute(
        "INSERT OR REPLACE INTO board_ops (board_id, server_seq, op_json) VALUES (?1, ?2, ?3)",
        params![board_id, entry_seq_i64, op_json],
    )
    .map_err(|e| format!("sqlite insert op: {e}"))?;
    if let Some(snap_seq) = checkpointed_seq {
        let cutoff = entry_seq_i64
            .saturating_sub(MAX_PERSISTED_OPS_PER_BOARD)
            .min(snap_seq);
        if cutoff > 0 {
            let _ = tx.execute(
                "DELETE FROM board_ops WHERE board_id = ?1 AND server_seq <= ?2",
                params![board_id, cutoff],
            );
        }
    }
    Ok(())
}

fn load_op_log(conn: &Connection, board_id: &str) -> Vec<CommittedOp> {
    let Ok(mut stmt) =
        conn.prepare("SELECT op_json FROM board_ops WHERE board_id = ?1 ORDER BY server_seq ASC")
    else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map(params![board_id], |r| r.get::<_, String>(0)) else {
        return Vec::new();
    };
    rows.flatten()
        .filter_map(|raw| serde_json::from_str::<CommittedOp>(&raw).ok())
        .collect()
}
