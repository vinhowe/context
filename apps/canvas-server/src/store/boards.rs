use super::blobs::{mark_blob_unreferenced_if_unused_tx, read_board_blob_hashes_tx};
use super::folders::ensure_folder_exists_if_some;
use super::search::{read_fts_content_tx, upsert_board_fts_tx};
use super::{
    BoardListFilter, BoardMetaPatch, BoardStore, BoardSummary, CreateBoardInput, FolderFilter,
    FolderRefPatch, StoreError, board_exists_tx, default_title_for_id, is_board_deleted_tx,
    is_valid_resource_id, normalize_tags, normalize_title, now_unix_ms, parse_tags_json, to_i64_ms,
    to_u64_ms,
};
use canvas_schema::{BoardId, FolderId, Node};
use rusqlite::{OptionalExtension, Transaction, params};

impl BoardStore {
    /// Seed the default board (`"home"`) only when the `boards` table is completely empty.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` transaction fails.
    pub fn ensure_default_board(
        &self,
        board_id: &BoardId,
        title: &str,
        now_ms: u64,
    ) -> Result<(), String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        let count: i64 = tx
            .query_row("SELECT COUNT(*) FROM boards", [], |r| r.get(0))
            .map_err(|e| format!("sqlite count boards: {e}"))?;
        let deleted = is_board_deleted_tx(&tx, &board_id.0)
            .map_err(|e| format!("sqlite check tombstone: {e}"))?;
        if count == 0 && !deleted {
            let now_i64 = to_i64_ms(now_ms);
            tx.execute(
                "INSERT INTO boards (
                    board_id, title, parent_folder_id, tags_json, archived,
                    created_at_ms, updated_at_ms, server_seq, nodes_json, text_snapshot
                 ) VALUES (?1, ?2, NULL, '[]', 0, ?3, ?3, 0, '[]', NULL)",
                params![&board_id.0, title, now_i64],
            )
            .map_err(|e| format!("sqlite seed default board: {e}"))?;
            upsert_board_fts_tx(&tx, &board_id.0, title, "", "")?;
        }
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }

    /// Ensure an unseen valid board has a backing row in `boards` and `board_fts`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` transaction fails.
    pub fn ensure_board_row(&self, board_id: &BoardId, now_ms: u64) -> Result<(), String> {
        let title = default_title_for_id(&board_id.0);
        let now_i64 = to_i64_ms(now_ms);
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        if is_board_deleted_tx(&tx, &board_id.0)
            .map_err(|e| format!("sqlite check tombstone: {e}"))?
        {
            return Ok(());
        }
        let inserted = tx
            .execute(
                "INSERT OR IGNORE INTO boards (
                    board_id, title, parent_folder_id, tags_json, archived,
                    created_at_ms, updated_at_ms, server_seq, nodes_json, text_snapshot
                 ) VALUES (?1, ?2, NULL, '[]', 0, ?3, ?3, 0, '[]', NULL)",
                params![&board_id.0, title, now_i64],
            )
            .map_err(|e| format!("sqlite ensure board row: {e}"))?;
        if inserted > 0 {
            upsert_board_fts_tx(&tx, &board_id.0, title, "", "")?;
        }
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }

    /// Return `true` if `board_id` has a persisted deletion tombstone in `deleted_boards`.
    #[must_use]
    pub fn is_board_deleted(&self, board_id: &BoardId) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM deleted_boards WHERE board_id = ?1",
            params![&board_id.0],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .is_some()
    }

    /// Return `true` if `board_id` exists in `boards`.
    #[must_use]
    pub fn board_exists(&self, board_id: &BoardId) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM boards WHERE board_id = ?1",
            params![&board_id.0],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .is_some()
    }

    /// Create a new board with metadata and initial `FTS5` entry.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid` for bad inputs, `StoreError::NotFound` if `parent_folder_id`
    /// is missing, `StoreError::Conflict` if `board_id` already exists, or `StoreError::Internal`.
    pub fn create_board(
        &self,
        input: &CreateBoardInput,
        now_ms: u64,
    ) -> Result<BoardSummary, StoreError> {
        if !is_valid_resource_id(&input.board_id.0) {
            return Err(StoreError::Invalid("invalid board_id".to_owned()));
        }
        let title = normalize_title(&input.title)?;
        let tags = normalize_tags(&input.tags);
        let tags_json = serde_json::to_string(&tags)
            .map_err(|e| StoreError::Internal(format!("serialize tags: {e}")))?;
        let now_i64 = to_i64_ms(now_ms);

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        ensure_folder_exists_if_some(&tx, input.parent_folder_id.as_ref())?;
        if board_exists_tx(&tx, &input.board_id.0)? {
            return Err(StoreError::Conflict(format!(
                "board already exists: {}",
                input.board_id.0
            )));
        }
        tx.execute(
            "DELETE FROM deleted_boards WHERE board_id = ?1",
            params![&input.board_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite clear deleted board: {e}")))?;

        let parent_str = input.parent_folder_id.as_ref().map(|f| f.0.as_str());
        tx.execute(
            "INSERT INTO boards (
                board_id, title, parent_folder_id, tags_json, archived,
                created_at_ms, updated_at_ms, server_seq, nodes_json, text_snapshot
             ) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5, 0, '[]', NULL)",
            params![&input.board_id.0, &title, parent_str, &tags_json, now_i64],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite insert board: {e}")))?;

        let tags_text = tags.join(" ");
        upsert_board_fts_tx(&tx, &input.board_id.0, &title, &tags_text, "")
            .map_err(StoreError::Internal)?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(BoardSummary {
            id: input.board_id.0.clone(),
            title,
            parent_folder_id: input.parent_folder_id.clone(),
            tags,
            archived: false,
            server_seq: 0,
            node_count: 0,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        })
    }

    /// Fetch only a board's display title from `SQLite` without deserializing nodes.
    #[must_use]
    pub fn get_board_title(&self, board_id: &BoardId) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT title FROM boards WHERE board_id = ?1",
                params![&board_id.0],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten();
        raw.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
    }

    /// Fetch a single board's metadata summary from `SQLite`.
    ///
    /// # Errors
    /// Returns `StoreError::Internal` if the `SQLite` query fails.
    pub fn get_board_summary(
        &self,
        board_id: &BoardId,
    ) -> Result<Option<BoardSummary>, StoreError> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        conn.query_row(
            "SELECT board_id, title, parent_folder_id, tags_json, archived,
                    server_seq, nodes_json, created_at_ms, updated_at_ms
             FROM boards WHERE board_id = ?1",
            params![&board_id.0],
            parse_board_summary_row,
        )
        .optional()
        .map_err(|e| StoreError::Internal(format!("sqlite get board: {e}")))
    }

    /// Update a board's metadata (`title`, `parent_folder_id`, `tags`, `archived`) and sync `FTS5`.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid` on bad title/folder ID, `StoreError::NotFound` if the target
    /// folder is missing, or `StoreError::Internal` on `SQLite` errors.
    pub fn update_board_meta(
        &self,
        board_id: &BoardId,
        patch: &BoardMetaPatch,
        now_ms: u64,
    ) -> Result<Option<BoardSummary>, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        let Some(mut current) = get_board_summary_tx(&tx, &board_id.0)? else {
            return Ok(None);
        };
        apply_board_patch_fields(&tx, &mut current, patch)?;
        current.updated_at_ms = now_ms;

        let tags_json = serde_json::to_string(&current.tags)
            .map_err(|e| StoreError::Internal(format!("serialize tags: {e}")))?;
        let parent_str = current.parent_folder_id.as_ref().map(|f| f.0.as_str());
        tx.execute(
            "UPDATE boards
             SET title = ?1, parent_folder_id = ?2, tags_json = ?3, archived = ?4, updated_at_ms = ?5
             WHERE board_id = ?6",
            params![
                &current.title,
                parent_str,
                &tags_json,
                i64::from(current.archived),
                to_i64_ms(now_ms),
                &board_id.0,
            ],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite update board: {e}")))?;

        let existing_content =
            read_fts_content_tx(&tx, &board_id.0).map_err(StoreError::Internal)?;
        let tags_text = current.tags.join(" ");
        upsert_board_fts_tx(
            &tx,
            &board_id.0,
            &current.title,
            &tags_text,
            &existing_content,
        )
        .map_err(StoreError::Internal)?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(Some(current))
    }

    /// Delete a board and all its ops, `FTS5` rows, and share links atomically.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` transaction fails.
    pub fn delete_board(&self, board_id: &BoardId) -> Result<bool, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        let prev_blobs = read_board_blob_hashes_tx(&tx, &board_id.0)?;
        tx.execute(
            "DELETE FROM board_blobs WHERE board_id = ?1",
            params![&board_id.0],
        )
        .map_err(|e| format!("sqlite delete board blobs: {e}"))?;
        let removed = tx
            .execute(
                "DELETE FROM boards WHERE board_id = ?1",
                params![&board_id.0],
            )
            .map_err(|e| format!("sqlite delete board: {e}"))?;
        tx.execute(
            "DELETE FROM board_ops WHERE board_id = ?1",
            params![&board_id.0],
        )
        .map_err(|e| format!("sqlite delete board ops: {e}"))?;
        tx.execute(
            "DELETE FROM board_fts WHERE board_id = ?1",
            params![&board_id.0],
        )
        .map_err(|e| format!("sqlite delete board fts: {e}"))?;
        let now_ms = now_unix_ms();
        let now_secs = i64::try_from(now_ms / 1000).unwrap_or(i64::MAX);
        tx.execute(
            "UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?1), share_url = NULL WHERE board_id = ?2",
            params![now_secs, &board_id.0],
        )
        .map_err(|e| format!("sqlite revoke board shares on delete: {e}"))?;
        for sha in &prev_blobs {
            mark_blob_unreferenced_if_unused_tx(&tx, sha, now_ms)?;
        }
        if removed > 0 {
            tx.execute(
                "INSERT INTO deleted_boards (board_id, deleted_at_ms) VALUES (?1, ?2)
                 ON CONFLICT(board_id) DO UPDATE SET deleted_at_ms = excluded.deleted_at_ms",
                params![&board_id.0, to_i64_ms(now_ms)],
            )
            .map_err(|e| format!("sqlite record deleted board: {e}"))?;
        }
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))?;
        Ok(removed > 0)
    }

    /// List persisted boards matching `filter`, ordered by archive state and recency.
    #[must_use]
    pub fn list_persisted_boards(&self, filter: &BoardListFilter) -> Vec<BoardSummary> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let (folder_mode, folder_val) = match &filter.folder_id {
            FolderFilter::All => (0_i64, None),
            FolderFilter::RootOnly => (1_i64, None),
            FolderFilter::InFolder(fid) => (2_i64, Some(fid.0.as_str())),
        };
        let include_archived = i64::from(filter.include_archived);
        let Ok(mut stmt) = conn.prepare(
            "SELECT board_id, title, parent_folder_id, tags_json, archived,
                    server_seq, nodes_json, created_at_ms, updated_at_ms
             FROM boards
             WHERE (?1 = 1 OR archived = 0)
               AND (?2 = 0
                    OR (?2 = 1 AND parent_folder_id IS NULL)
                    OR (?2 = 2 AND parent_folder_id = ?3))
             ORDER BY archived ASC, updated_at_ms DESC, board_id ASC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(
            params![include_archived, folder_mode, folder_val],
            parse_board_summary_row,
        ) else {
            return Vec::new();
        };
        let tag_filter = filter
            .tag
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty());
        rows.flatten()
            .filter(|b| tag_filter.is_none_or(|t| b.tags.iter().any(|bt| bt == t)))
            .collect()
    }
}

fn get_board_summary_tx(
    tx: &Transaction<'_>,
    board_id: &str,
) -> Result<Option<BoardSummary>, StoreError> {
    tx.query_row(
        "SELECT board_id, title, parent_folder_id, tags_json, archived,
                server_seq, nodes_json, created_at_ms, updated_at_ms
         FROM boards WHERE board_id = ?1",
        params![board_id],
        parse_board_summary_row,
    )
    .optional()
    .map_err(|e| StoreError::Internal(format!("sqlite get board: {e}")))
}

fn apply_board_patch_fields(
    tx: &Transaction<'_>,
    current: &mut BoardSummary,
    patch: &BoardMetaPatch,
) -> Result<(), StoreError> {
    if let Some(title) = &patch.title {
        current.title = normalize_title(title)?;
    }
    match &patch.parent_folder_id {
        FolderRefPatch::Unchanged => {}
        FolderRefPatch::Clear => current.parent_folder_id = None,
        FolderRefPatch::Set(fid) => {
            ensure_folder_exists_if_some(tx, Some(fid))?;
            current.parent_folder_id = Some(fid.clone());
        }
    }
    if let Some(tags) = &patch.tags {
        current.tags = normalize_tags(tags);
    }
    if let Some(archived) = patch.archived {
        current.archived = archived;
    }
    Ok(())
}

fn parse_board_summary_row(r: &rusqlite::Row<'_>) -> Result<BoardSummary, rusqlite::Error> {
    let id: String = r.get(0)?;
    let title: String = r.get(1)?;
    let parent_folder_id: Option<String> = r.get(2)?;
    let tags_json: String = r.get(3)?;
    let archived: i64 = r.get(4)?;
    let seq: i64 = r.get(5)?;
    let nodes_json: String = r.get(6)?;
    let created_ms: i64 = r.get(7)?;
    let updated_ms: i64 = r.get(8)?;
    let nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
    Ok(BoardSummary {
        id,
        title,
        parent_folder_id: parent_folder_id.map(FolderId),
        tags: parse_tags_json(&tags_json),
        archived: archived != 0,
        server_seq: u64::try_from(seq).unwrap_or(0),
        node_count: nodes.len(),
        created_at_ms: to_u64_ms(created_ms),
        updated_at_ms: to_u64_ms(updated_ms),
    })
}
