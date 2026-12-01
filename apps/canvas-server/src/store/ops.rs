use super::blobs::{extract_board_blob_hashes, sync_board_blobs_tx};
use super::search::{extract_searchable_content, sync_fts_for_existing_board_tx};
use super::{BoardStore, default_title_for_id, is_board_deleted_tx, now_unix_ms, to_i64_ms};
use canvas_engine::project_semantic_tree;
use canvas_schema::{BoardId, Node};
use canvas_sync::{CommittedOp, SyncServerState};
use rusqlite::{Connection, OptionalExtension, params};

const MAX_PERSISTED_OPS_PER_BOARD: i64 = 2_048;

impl BoardStore {
    /// Load a board's persisted state, or initialize a clean empty board if unseen.
    #[must_use]
    pub fn load_board(&self, board_id: &BoardId) -> SyncServerState {
        let Ok(conn) = self.conn.lock() else {
            return SyncServerState::new(board_id.clone());
        };
        let row: Option<(i64, String, Option<Vec<u8>>)> = conn
            .query_row(
                "SELECT server_seq, nodes_json, text_snapshot FROM boards WHERE board_id = ?1",
                params![&board_id.0],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();

        let Some((seq_i64, nodes_json, text_snapshot)) = row else {
            return SyncServerState::new(board_id.clone());
        };
        let server_seq = u64::try_from(seq_i64).unwrap_or(0);
        let nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
        let op_log = load_op_log(&conn, &board_id.0);
        SyncServerState::from_persisted(
            board_id.clone(),
            server_seq,
            nodes,
            op_log,
            text_snapshot.as_deref(),
        )
    }

    /// Persist an accepted commit, updated board snapshot, and `FTS5` content atomically.
    ///
    /// # Errors
    /// Returns an error message string if serialization or `SQLite` commit fails.
    pub fn persist_commit(
        &self,
        state: &SyncServerState,
        entry: &CommittedOp,
    ) -> Result<(), String> {
        let nodes: Vec<&Node> = state.doc.nodes.values().collect();
        let nodes_json =
            serde_json::to_string(&nodes).map_err(|e| format!("serialize nodes: {e}"))?;
        let text_snap = state.text.export_snapshot();
        let op_json = serde_json::to_string(entry).map_err(|e| format!("serialize op: {e}"))?;
        let content =
            extract_searchable_content(&project_semantic_tree(&state.doc, &state.text, None));
        let seq_i64 = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
        let entry_seq_i64 = i64::try_from(entry.server_seq).unwrap_or(i64::MAX);
        let now_ms = now_unix_ms();
        let now_i64 = to_i64_ms(now_ms);
        let desired_blobs = extract_board_blob_hashes(state.doc.nodes.values());
        let default_title = default_title_for_id(&state.doc.id.0);

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        if is_board_deleted_tx(&tx, &state.doc.id.0)
            .map_err(|e| format!("sqlite check tombstone: {e}"))?
        {
            return Ok(());
        }
        tx.execute(
            "INSERT INTO boards (
                board_id, title, parent_folder_id, tags_json, archived,
                created_at_ms, updated_at_ms, server_seq, nodes_json, text_snapshot
             ) VALUES (?1, ?2, NULL, '[]', 0, ?3, ?3, ?4, ?5, ?6)
             ON CONFLICT(board_id) DO UPDATE SET
               updated_at_ms = excluded.updated_at_ms,
               server_seq = excluded.server_seq,
               nodes_json = excluded.nodes_json,
               text_snapshot = excluded.text_snapshot",
            params![
                &state.doc.id.0,
                default_title,
                now_i64,
                seq_i64,
                nodes_json,
                text_snap
            ],
        )
        .map_err(|e| format!("sqlite upsert board: {e}"))?;
        tx.execute(
            "INSERT OR REPLACE INTO board_ops (board_id, server_seq, op_json)
             VALUES (?1, ?2, ?3)",
            params![&state.doc.id.0, entry_seq_i64, op_json],
        )
        .map_err(|e| format!("sqlite insert op: {e}"))?;
        let cutoff = entry_seq_i64.saturating_sub(MAX_PERSISTED_OPS_PER_BOARD);
        if cutoff > 0 {
            let _ = tx.execute(
                "DELETE FROM board_ops WHERE board_id = ?1 AND server_seq <= ?2",
                params![&state.doc.id.0, cutoff],
            );
        }
        sync_fts_for_existing_board_tx(&tx, &state.doc.id.0, &content)?;
        sync_board_blobs_tx(&tx, &state.doc.id.0, &desired_blobs, now_ms)?;
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }

    /// Persist the updated `Loro` text snapshot and update `FTS5` content atomically.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` upsert fails.
    pub fn persist_text_snapshot(&self, state: &SyncServerState) -> Result<(), String> {
        let nodes: Vec<&Node> = state.doc.nodes.values().collect();
        let nodes_json =
            serde_json::to_string(&nodes).map_err(|e| format!("serialize nodes: {e}"))?;
        let text_snap = state.text.export_snapshot();
        let content =
            extract_searchable_content(&project_semantic_tree(&state.doc, &state.text, None));
        let seq_i64 = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
        let now_ms = now_unix_ms();
        let now_i64 = to_i64_ms(now_ms);
        let desired_blobs = extract_board_blob_hashes(state.doc.nodes.values());
        let default_title = default_title_for_id(&state.doc.id.0);

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        if is_board_deleted_tx(&tx, &state.doc.id.0)
            .map_err(|e| format!("sqlite check tombstone: {e}"))?
        {
            return Ok(());
        }
        tx.execute(
            "INSERT INTO boards (
                board_id, title, parent_folder_id, tags_json, archived,
                created_at_ms, updated_at_ms, server_seq, nodes_json, text_snapshot
             ) VALUES (?1, ?2, NULL, '[]', 0, ?3, ?3, ?4, ?5, ?6)
             ON CONFLICT(board_id) DO UPDATE SET
               updated_at_ms = excluded.updated_at_ms,
               text_snapshot = excluded.text_snapshot",
            params![
                &state.doc.id.0,
                default_title,
                now_i64,
                seq_i64,
                nodes_json,
                text_snap
            ],
        )
        .map_err(|e| format!("sqlite persist text snapshot: {e}"))?;
        sync_fts_for_existing_board_tx(&tx, &state.doc.id.0, &content)?;
        sync_board_blobs_tx(&tx, &state.doc.id.0, &desired_blobs, now_ms)?;
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }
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
