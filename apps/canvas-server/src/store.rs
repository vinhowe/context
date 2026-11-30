use canvas_engine::project_semantic_tree;
use canvas_schema::{
    BoardId, FolderId, MediaSource, Node, NodeKind, SemanticRole, SemanticTree, ToolPreferences,
};
use canvas_sync::{CommittedOp, SyncServerState};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use std::collections::BTreeSet;
use std::fmt;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_PERSISTED_OPS_PER_BOARD: i64 = 2_048;
const MAX_TITLE_LEN: usize = 128;
const MAX_TAGS: usize = 32;
const MAX_FTS_TOKENS: usize = 16;
const MAX_SEARCH_LIMIT: usize = 100;
const MAX_FOLDER_DEPTH: usize = 64;

/// Typed error returned by `BoardStore` CRUD operations for clean HTTP status mapping.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    NotFound(String),
    Conflict(String),
    Invalid(String),
    Internal(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(msg)
            | Self::Conflict(msg)
            | Self::Invalid(msg)
            | Self::Internal(msg) => f.write_str(msg),
        }
    }
}

/// Summary of a persisted board for `/api/boards` and MCP discovery.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BoardSummary {
    pub id: String,
    pub title: String,
    pub parent_folder_id: Option<FolderId>,
    pub tags: Vec<String>,
    pub archived: bool,
    pub server_seq: u64,
    pub node_count: usize,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

/// Summary of a persisted folder for `/api/folders`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FolderSummary {
    pub id: FolderId,
    pub name: String,
    pub parent_folder_id: Option<FolderId>,
    pub sort_order: i64,
    pub board_count: usize,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

/// Ranked `FTS5` search hit returned by `BoardStore::search_boards` and `GET /api/search`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BoardSearchHit {
    pub board_id: String,
    pub board_title: String,
    pub parent_folder_id: Option<FolderId>,
    pub tags: Vec<String>,
    pub archived: bool,
    pub snippet: String,
    pub rank: f64,
}

/// Parameters for creating a new board in `BoardStore`.
#[derive(Debug, Clone)]
pub struct CreateBoardInput {
    pub board_id: BoardId,
    pub title: String,
    pub parent_folder_id: Option<FolderId>,
    pub tags: Vec<String>,
}

/// Three-state patch for a nullable `FolderId` field.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum FolderRefPatch {
    #[default]
    Unchanged,
    Clear,
    Set(FolderId),
}

/// Partial update patch for board metadata.
#[derive(Debug, Clone, Default)]
pub struct BoardMetaPatch {
    pub title: Option<String>,
    pub parent_folder_id: FolderRefPatch,
    pub tags: Option<Vec<String>>,
    pub archived: Option<bool>,
}

/// Parameters for creating a new folder in `BoardStore`.
#[derive(Debug, Clone)]
pub struct CreateFolderInput {
    pub folder_id: FolderId,
    pub name: String,
    pub parent_folder_id: Option<FolderId>,
    pub sort_order: i64,
}

/// Partial update patch for folder metadata.
#[derive(Debug, Clone, Default)]
pub struct FolderMetaPatch {
    pub name: Option<String>,
    pub parent_folder_id: FolderRefPatch,
    pub sort_order: Option<i64>,
}

/// Folder filter for listing or searching boards.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum FolderFilter {
    #[default]
    All,
    RootOnly,
    InFolder(FolderId),
}

/// Filter options for listing persisted boards.
#[derive(Debug, Clone, Default)]
pub struct BoardListFilter {
    pub folder_id: FolderFilter,
    pub tag: Option<String>,
    pub include_archived: bool,
}

/// Persisted metadata for an issued `Ed25519` guest share link (the token itself is never stored).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShareLinkRecord {
    pub jti: String,
    pub board_id: String,
    pub role: String,
    pub nickname: Option<String>,
    pub iat: u64,
    pub exp: u64,
    pub revoked_at: Option<u64>,
}

/// Metadata for a content-addressed `sha256` media blob stored on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BlobRecord {
    pub sha256: String,
    pub mime: String,
    pub byte_len: u64,
    pub created_at_ms: u64,
    pub unreferenced_since_ms: Option<u64>,
}

const SCHEMA_SQL: &str = "CREATE TABLE IF NOT EXISTS folders (
    folder_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_folder_id TEXT REFERENCES folders(folder_id) ON DELETE SET NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS boards (
    board_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    parent_folder_id TEXT REFERENCES folders(folder_id) ON DELETE SET NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    server_seq INTEGER NOT NULL DEFAULT 0,
    nodes_json TEXT NOT NULL DEFAULT '[]',
    text_snapshot BLOB
);
CREATE INDEX IF NOT EXISTS idx_boards_folder_archived
    ON boards(parent_folder_id, archived, updated_at_ms DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS board_fts USING fts5(
    board_id UNINDEXED,
    title,
    tags,
    content,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS board_ops (
    board_id TEXT NOT NULL,
    server_seq INTEGER NOT NULL,
    op_json TEXT NOT NULL,
    PRIMARY KEY (board_id, server_seq)
);
CREATE TABLE IF NOT EXISTS user_prefs (
    user_id TEXT PRIMARY KEY,
    prefs_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS share_links (
    jti TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    role TEXT NOT NULL,
    nickname TEXT,
    iat INTEGER NOT NULL,
    exp INTEGER NOT NULL,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_share_links_board
    ON share_links(board_id, revoked_at, exp);
CREATE TABLE IF NOT EXISTS deleted_boards (
    board_id TEXT PRIMARY KEY,
    deleted_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS blobs (
    sha256 TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    byte_len INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    unreferenced_since_ms INTEGER
);
CREATE TABLE IF NOT EXISTS board_blobs (
    board_id TEXT NOT NULL REFERENCES boards(board_id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    PRIMARY KEY (board_id, sha256)
);
CREATE INDEX IF NOT EXISTS idx_board_blobs_sha256
    ON board_blobs(sha256);
CREATE INDEX IF NOT EXISTS idx_blobs_unreferenced
    ON blobs(unreferenced_since_ms)
    WHERE unreferenced_since_ms IS NOT NULL;";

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
pub fn extract_board_blob_hashes<'a>(
    nodes: impl IntoIterator<Item = &'a Node>,
) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for node in nodes {
        if let NodeKind::Media { source, .. } = &node.kind {
            let raw = match source {
                MediaSource::Image { blob, .. } | MediaSource::PdfPage { blob, .. } => &blob.0,
            };
            if let Some(norm) = normalize_sha256(raw) {
                out.insert(norm);
            }
        }
    }
    out
}

/// Return current wall-clock time in Unix milliseconds.
#[must_use]
pub fn now_unix_ms() -> u64 {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    u64::try_from(millis).unwrap_or(u64::MAX)
}

/// Validate a resource identifier (`BoardId` or `FolderId`): 1..=64 ASCII `[A-Za-z0-9_-]`.
#[must_use]
pub fn is_valid_resource_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// WAL-mode `SQLite` persistence store for boards, folders, `FTS5` search, ops, prefs, and shares.
#[derive(Debug)]
pub struct BoardStore {
    conn: Mutex<Connection>,
}

impl BoardStore {
    /// Open or create the board database at `db_path` with WAL journaling and foreign keys enabled.
    ///
    /// # Errors
    /// Returns a `rusqlite::Error` if the database cannot be opened or initialized.
    pub fn open(db_path: &Path) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(db_path)?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Open an isolated in-memory `SQLite` database with foreign keys enabled (for tests).
    ///
    /// # Errors
    /// Returns a `rusqlite::Error` if initialization fails.
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, rusqlite::Error> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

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
            "UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?1) WHERE board_id = ?2",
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

    /// Create a folder in the workspace index.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid`, `StoreError::NotFound`, `StoreError::Conflict`, or `StoreError::Internal`.
    pub fn create_folder(
        &self,
        input: &CreateFolderInput,
        now_ms: u64,
    ) -> Result<FolderSummary, StoreError> {
        if !is_valid_resource_id(&input.folder_id.0) {
            return Err(StoreError::Invalid("invalid folder_id".to_owned()));
        }
        let name = normalize_title(&input.name)?;
        if input.parent_folder_id.as_ref() == Some(&input.folder_id) {
            return Err(StoreError::Invalid(
                "folder cannot be its own parent".to_owned(),
            ));
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;
        ensure_folder_exists_if_some(&tx, input.parent_folder_id.as_ref())?;
        if folder_exists_tx(&tx, &input.folder_id.0)? {
            return Err(StoreError::Conflict(format!(
                "folder already exists: {}",
                input.folder_id.0
            )));
        }
        let parent_str = input.parent_folder_id.as_ref().map(|f| f.0.as_str());
        let now_i64 = to_i64_ms(now_ms);
        tx.execute(
            "INSERT INTO folders (folder_id, name, parent_folder_id, sort_order, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![&input.folder_id.0, &name, parent_str, input.sort_order, now_i64],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite insert folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(FolderSummary {
            id: input.folder_id.clone(),
            name,
            parent_folder_id: input.parent_folder_id.clone(),
            sort_order: input.sort_order,
            board_count: 0,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        })
    }

    /// List all folders ordered by `sort_order`, `name`, `folder_id` with non-archived board counts.
    #[must_use]
    pub fn list_folders(&self) -> Vec<FolderSummary> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT f.folder_id, f.name, f.parent_folder_id, f.sort_order,
                    COUNT(b.board_id) AS board_count,
                    f.created_at_ms, f.updated_at_ms
             FROM folders f
             LEFT JOIN boards b
               ON b.parent_folder_id = f.folder_id AND b.archived = 0
             GROUP BY f.folder_id
             ORDER BY f.sort_order ASC, f.name ASC, f.folder_id ASC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map([], parse_folder_summary_row) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Update folder metadata (`name`, `parent_folder_id`, `sort_order`), rejecting parent cycles.
    ///
    /// # Errors
    /// Returns `StoreError::Invalid` on bad name or folder cycle, `StoreError::NotFound` if the
    /// target parent folder is missing, or `StoreError::Internal` on `SQLite` errors.
    pub fn update_folder_meta(
        &self,
        folder_id: &FolderId,
        patch: &FolderMetaPatch,
        now_ms: u64,
    ) -> Result<Option<FolderSummary>, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        let Some(mut current) = get_folder_summary_tx(&tx, &folder_id.0)? else {
            return Ok(None);
        };
        apply_folder_patch_fields(&tx, folder_id, &mut current, patch)?;
        current.updated_at_ms = now_ms;

        let parent_str = current.parent_folder_id.as_ref().map(|f| f.0.as_str());
        tx.execute(
            "UPDATE folders
             SET name = ?1, parent_folder_id = ?2, sort_order = ?3, updated_at_ms = ?4
             WHERE folder_id = ?5",
            params![
                &current.name,
                parent_str,
                current.sort_order,
                to_i64_ms(now_ms),
                &folder_id.0,
            ],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite update folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;

        Ok(Some(current))
    }

    /// Delete a folder and atomically reparent its child boards and subfolders to its parent (or `NULL`).
    ///
    /// # Errors
    /// Returns `StoreError::Internal` if the `SQLite` transaction fails.
    pub fn delete_folder(&self, folder_id: &FolderId, now_ms: u64) -> Result<bool, StoreError> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| StoreError::Internal("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| StoreError::Internal(format!("sqlite tx begin: {e}")))?;

        let parent: Option<Option<String>> = tx
            .query_row(
                "SELECT parent_folder_id FROM folders WHERE folder_id = ?1",
                params![&folder_id.0],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| StoreError::Internal(format!("sqlite lookup folder: {e}")))?;
        let Some(grandparent) = parent else {
            return Ok(false);
        };
        let now_i64 = to_i64_ms(now_ms);
        tx.execute(
            "UPDATE boards SET parent_folder_id = ?1, updated_at_ms = ?2 WHERE parent_folder_id = ?3",
            params![grandparent.as_deref(), now_i64, &folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite reparent boards: {e}")))?;
        tx.execute(
            "UPDATE folders SET parent_folder_id = ?1, updated_at_ms = ?2 WHERE parent_folder_id = ?3",
            params![grandparent.as_deref(), now_i64, &folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite reparent folders: {e}")))?;
        tx.execute(
            "DELETE FROM folders WHERE folder_id = ?1",
            params![&folder_id.0],
        )
        .map_err(|e| StoreError::Internal(format!("sqlite delete folder: {e}")))?;
        tx.commit()
            .map_err(|e| StoreError::Internal(format!("sqlite tx commit: {e}")))?;
        Ok(true)
    }

    /// Re-project `state`'s canonical `SemanticTree` and upsert its `board_fts` row atomically.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` update fails.
    pub fn reindex_board_fts(&self, state: &SyncServerState) -> Result<(), String> {
        let tree = project_semantic_tree(&state.doc, &state.text, None);
        let content = extract_searchable_content(&tree);
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        let meta: Option<(String, String)> = tx
            .query_row(
                "SELECT title, tags_json FROM boards WHERE board_id = ?1",
                params![&state.doc.id.0],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("sqlite read board meta for fts: {e}"))?;
        if let Some((title, tags_json)) = meta {
            let tags_text = parse_tags_json(&tags_json).join(" ");
            upsert_board_fts_tx(&tx, &state.doc.id.0, &title, &tags_text, &content)?;
        }
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }

    /// Search boards using sanitized `FTS5` prefix matching and `bm25` column weights.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn search_boards(
        &self,
        query: &str,
        include_archived: bool,
        folder_filter: &FolderFilter,
        limit: usize,
    ) -> Result<Vec<BoardSearchHit>, String> {
        let Some(fts_query) = sanitize_fts_query(query) else {
            return Ok(Vec::new());
        };
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped_limit = i64::try_from(limit.min(MAX_SEARCH_LIMIT)).unwrap_or(20);
        let (folder_mode, folder_val) = match folder_filter {
            FolderFilter::All => (0_i64, None),
            FolderFilter::RootOnly => (1_i64, None),
            FolderFilter::InFolder(fid) => (2_i64, Some(fid.0.as_str())),
        };
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let mut stmt = conn
            .prepare(
                "SELECT b.board_id, b.title, b.parent_folder_id, b.tags_json, b.archived,
                        snippet(board_fts, -1, '', '', '...', 16) AS snippet,
                        bm25(board_fts, 0.0, 10.0, 5.0, 1.0) AS rank
                 FROM board_fts
                 JOIN boards b ON b.board_id = board_fts.board_id
                 WHERE board_fts MATCH ?1
                   AND (?2 = 1 OR b.archived = 0)
                   AND (?3 = 0
                        OR (?3 = 1 AND b.parent_folder_id IS NULL)
                        OR (?3 = 2 AND b.parent_folder_id = ?4))
                 ORDER BY rank ASC, b.updated_at_ms DESC
                 LIMIT ?5",
            )
            .map_err(|e| format!("sqlite prepare search: {e}"))?;
        let rows = stmt
            .query_map(
                params![
                    fts_query,
                    i64::from(include_archived),
                    folder_mode,
                    folder_val,
                    capped_limit
                ],
                parse_search_hit_row,
            )
            .map_err(|e| format!("sqlite query search: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("sqlite read search row: {e}"))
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

    /// Load synced per-user `ToolPreferences` (falls back to clean defaults if unseen).
    #[must_use]
    pub fn load_user_prefs(&self, user_id: &str) -> ToolPreferences {
        let Ok(conn) = self.conn.lock() else {
            return ToolPreferences::default();
        };
        let raw: Option<String> = conn
            .query_row(
                "SELECT prefs_json FROM user_prefs WHERE user_id = ?1",
                params![user_id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        raw.and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default()
    }

    /// Persist synced per-user `ToolPreferences` in `SQLite` WAL.
    ///
    /// # Errors
    /// Returns an error message string if serialization or `SQLite` write fails.
    pub fn save_user_prefs(&self, user_id: &str, prefs: &ToolPreferences) -> Result<(), String> {
        let prefs_json =
            serde_json::to_string(prefs).map_err(|e| format!("serialize prefs: {e}"))?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "INSERT INTO user_prefs (user_id, prefs_json) VALUES (?1, ?2)
             ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json",
            params![user_id, prefs_json],
        )
        .map(|_| ())
        .map_err(|e| format!("sqlite save prefs: {e}"))
    }

    /// Record metadata for a newly minted share link.
    ///
    /// # Errors
    /// Returns an error string if `SQLite` write fails.
    pub fn insert_share_link(&self, record: &ShareLinkRecord) -> Result<(), String> {
        let iat = i64::try_from(record.iat).unwrap_or(i64::MAX);
        let exp = i64::try_from(record.exp).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "INSERT INTO share_links (jti, board_id, role, nickname, iat, exp, revoked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
            params![
                &record.jti,
                &record.board_id,
                &record.role,
                &record.nickname,
                iat,
                exp
            ],
        )
        .map(|_| ())
        .map_err(|e| format!("sqlite insert share link: {e}"))
    }

    /// List active (unrevoked, unexpired) share links for a board, newest first.
    #[must_use]
    pub fn list_active_share_links(&self, board_id: &str, now_secs: u64) -> Vec<ShareLinkRecord> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT jti, board_id, role, nickname, iat, exp, revoked_at
             FROM share_links
             WHERE board_id = ?1 AND revoked_at IS NULL AND exp > ?2
             ORDER BY iat DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![board_id, now_i64], parse_share_row) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    /// Mark a single share link as revoked, returning its metadata if it existed.
    ///
    /// # Errors
    /// Returns an error string if the database update fails.
    pub fn revoke_share_link(
        &self,
        jti: &str,
        now_secs: u64,
    ) -> Result<Option<ShareLinkRecord>, String> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let existing = conn
            .query_row(
                "SELECT jti, board_id, role, nickname, iat, exp, revoked_at
                 FROM share_links WHERE jti = ?1",
                params![jti],
                parse_share_row,
            )
            .optional()
            .map_err(|e| format!("sqlite query share link: {e}"))?;
        if existing.is_some() {
            conn.execute(
                "UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?1) WHERE jti = ?2",
                params![now_i64, jti],
            )
            .map_err(|e| format!("sqlite revoke share link: {e}"))?;
        }
        Ok(existing)
    }

    /// Mark all active share links for `board_id` as revoked, returning how many were updated.
    ///
    /// # Errors
    /// Returns an error string if the database update fails.
    pub fn revoke_all_board_share_links(
        &self,
        board_id: &str,
        now_secs: u64,
    ) -> Result<usize, String> {
        let now_i64 = i64::try_from(now_secs).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "UPDATE share_links SET revoked_at = ?1 WHERE board_id = ?2 AND revoked_at IS NULL",
            params![now_i64, board_id],
        )
        .map_err(|e| format!("sqlite revoke board share links: {e}"))
    }

    /// Defense-in-depth check: true if `jti` is locally marked revoked in `SQLite`.
    #[must_use]
    pub fn is_share_revoked(&self, jti: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return true;
        };
        let revoked: Option<Option<i64>> = conn
            .query_row(
                "SELECT revoked_at FROM share_links WHERE jti = ?1",
                params![jti],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        matches!(revoked, Some(Some(_)))
    }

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
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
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
    }

    /// Look up persisted metadata for `sha256`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn get_blob(&self, sha256: &str) -> Result<Option<BlobRecord>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.query_row(
            "SELECT sha256, mime, byte_len, created_at_ms, unreferenced_since_ms
             FROM blobs WHERE sha256 = ?1",
            params![sha256],
            parse_blob_record_row,
        )
        .optional()
        .map_err(|e| format!("sqlite get blob: {e}"))
    }

    /// Return `true` if `board_id` actively references `sha256` via `board_blobs`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn board_references_blob(&self, board_id: &str, sha256: &str) -> Result<bool, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.query_row(
            "SELECT 1 FROM board_blobs WHERE board_id = ?1 AND sha256 = ?2",
            params![board_id, sha256],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map(|opt| opt.is_some())
        .map_err(|e| format!("sqlite check board_blobs: {e}"))
    }

    /// List `sha256` digests eligible for delayed GC (`unreferenced_since_ms <= cutoff_ms` and zero refs).
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` query fails.
    pub fn list_expired_unreferenced_blobs(&self, cutoff_ms: u64) -> Result<Vec<String>, String> {
        let cutoff_i64 = to_i64_ms(cutoff_ms);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let mut stmt = conn
            .prepare(
                "SELECT sha256 FROM blobs
                 WHERE unreferenced_since_ms IS NOT NULL
                   AND unreferenced_since_ms <= ?1
                   AND NOT EXISTS (SELECT 1 FROM board_blobs WHERE board_blobs.sha256 = blobs.sha256)",
            )
            .map_err(|e| format!("sqlite prepare expired blobs: {e}"))?;
        let rows = stmt
            .query_map(params![cutoff_i64], |r| r.get::<_, String>(0))
            .map_err(|e| format!("sqlite query expired blobs: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("sqlite read expired blob row: {e}"))
    }

    /// Atomically delete a `blobs` row only if it is still unreferenced and expired at `cutoff_ms`.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` delete fails.
    pub fn delete_blob_if_expired(&self, sha256: &str, cutoff_ms: u64) -> Result<bool, String> {
        let cutoff_i64 = to_i64_ms(cutoff_ms);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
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
    }
}

/// Extract searchable plain text from a canonical `SemanticTree`, skipping synthetic placeholders.
#[must_use]
pub fn extract_searchable_content(tree: &SemanticTree) -> String {
    let mut parts: Vec<String> = Vec::new();
    for node in &tree.reading_order {
        collect_node_searchable_parts(node, &mut parts);
    }
    parts.join("\n")
}

fn collect_node_searchable_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    match node.role {
        SemanticRole::Card | SemanticRole::Equation => collect_card_parts(node, parts),
        SemanticRole::Section => collect_section_parts(node, parts),
        SemanticRole::InkStroke => collect_ink_parts(node, parts),
        SemanticRole::Connector => collect_connector_parts(node, parts),
        SemanticRole::Widget => collect_widget_parts(node, parts),
        SemanticRole::Media => collect_non_placeholder_label(node, "Media", parts),
        SemanticRole::Group => {
            let trimmed = node.label.trim();
            if !trimmed.is_empty() && trimmed != "Group" && !trimmed.starts_with("Group (") {
                parts.push(trimmed.to_owned());
            }
            push_trimmed_opt(node.markdown_source.as_deref(), parts);
        }
        SemanticRole::Canvas => push_trimmed_opt(node.markdown_source.as_deref(), parts),
    }
}

fn collect_card_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    let md = node
        .markdown_source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(m) = md {
        parts.push(m.to_owned());
    }
    let spoken = node
        .spoken_math
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Some(*s) != md);
    if let Some(s) = spoken {
        parts.push(s.to_owned());
    }
    let label = node.label.trim();
    if !label.is_empty() && label != "Empty card" && Some(label) != md && Some(label) != spoken {
        parts.push(label.to_owned());
    }
}

fn collect_section_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    let label = node.label.trim();
    if !label.is_empty() && label != "Untitled section" {
        let stripped = label.strip_prefix("Section: ").unwrap_or(label).trim();
        if !stripped.is_empty() {
            parts.push(stripped.to_owned());
        }
    }
    push_trimmed_opt(node.markdown_source.as_deref(), parts);
}

fn collect_ink_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    collect_non_placeholder_label(node, "Ink stroke", parts);
}

fn collect_connector_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    let label = node.label.trim();
    if !label.is_empty()
        && label != "Connector"
        && !label.starts_with("Connector from ")
        && !label.starts_with("Connector to ")
    {
        let stripped = label.strip_prefix("Connector: ").unwrap_or(label).trim();
        if !stripped.is_empty() {
            parts.push(stripped.to_owned());
        }
    }
    push_trimmed_opt(node.markdown_source.as_deref(), parts);
}

fn collect_widget_parts(node: &canvas_schema::SemanticNode, parts: &mut Vec<String>) {
    collect_non_placeholder_label(node, "Widget", parts);
}

fn collect_non_placeholder_label(
    node: &canvas_schema::SemanticNode,
    placeholder: &str,
    parts: &mut Vec<String>,
) {
    let label = node.label.trim();
    if !label.is_empty() && label != placeholder {
        parts.push(label.to_owned());
    }
    push_trimmed_opt(node.markdown_source.as_deref(), parts);
}

fn push_trimmed_opt(raw: Option<&str>, parts: &mut Vec<String>) {
    if let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(s.to_owned());
    }
}

/// Sanitize a user search string into safe quoted `FTS5` prefix terms (`"tok"*`).
///
/// Returns `None` when the input has no alphanumeric tokens (empty or punctuation-only).
#[must_use]
pub fn sanitize_fts_query(raw: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut current = String::new();
    for ch in raw.chars() {
        if ch.is_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            terms.push(format!("\"{current}\"*"));
            current.clear();
            if terms.len() >= MAX_FTS_TOKENS {
                break;
            }
        }
    }
    if !current.is_empty() && terms.len() < MAX_FTS_TOKENS {
        terms.push(format!("\"{current}\"*"));
    }
    (!terms.is_empty()).then(|| terms.join(" "))
}

fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut cols: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(boards)")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
        for name in rows {
            cols.push(name?);
        }
    }
    if !cols.is_empty()
        && (!cols.iter().any(|c| c == "title") || !cols.iter().any(|c| c == "tags_json"))
    {
        conn.execute_batch(
            "DROP TABLE IF EXISTS board_blobs;
             DROP TABLE IF EXISTS blobs;
             DROP TABLE IF EXISTS board_fts;
             DROP TABLE IF EXISTS board_ops;
             DROP TABLE IF EXISTS boards;
             DROP TABLE IF EXISTS folders;
             DROP TABLE IF EXISTS deleted_boards;",
        )?;
    }
    conn.execute_batch(SCHEMA_SQL)?;
    backfill_board_blobs(conn)?;
    Ok(())
}

fn backfill_board_blobs(conn: &Connection) -> Result<(), rusqlite::Error> {
    let existing_refs: i64 =
        conn.query_row("SELECT COUNT(*) FROM board_blobs", [], |r| r.get(0))?;
    if existing_refs > 0 {
        return Ok(());
    }
    let board_rows: Vec<(String, String)> = {
        let mut stmt = conn.prepare("SELECT board_id, nodes_json FROM boards")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for (board_id, nodes_json) in board_rows {
        let nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
        for sha in extract_board_blob_hashes(nodes.iter()) {
            conn.execute(
                "INSERT OR IGNORE INTO board_blobs (board_id, sha256) VALUES (?1, ?2)",
                params![&board_id, &sha],
            )?;
            conn.execute(
                "UPDATE blobs SET unreferenced_since_ms = NULL WHERE sha256 = ?1",
                params![&sha],
            )?;
        }
    }
    Ok(())
}

fn read_board_blob_hashes_tx(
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

fn mark_blob_unreferenced_if_unused_tx(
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

fn sync_board_blobs_tx(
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

fn default_title_for_id(board_id: &str) -> &str {
    if board_id == "home" { "Home" } else { board_id }
}

fn to_i64_ms(ms: u64) -> i64 {
    i64::try_from(ms).unwrap_or(i64::MAX)
}

fn to_u64_ms(ms: i64) -> u64 {
    u64::try_from(ms).unwrap_or(0)
}

fn normalize_title(raw: &str) -> Result<String, StoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(StoreError::Invalid(
            "name/title must not be empty".to_owned(),
        ));
    }
    if trimmed.chars().count() > MAX_TITLE_LEN {
        return Err(StoreError::Invalid(format!(
            "name/title exceeds {MAX_TITLE_LEN} characters"
        )));
    }
    Ok(trimmed.to_owned())
}

fn normalize_tags(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in raw {
        let trimmed = tag.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
            out.push(trimmed.to_owned());
            if out.len() >= MAX_TAGS {
                break;
            }
        }
    }
    out
}

fn parse_tags_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn ensure_folder_exists_if_some(
    tx: &Transaction<'_>,
    folder_id: Option<&FolderId>,
) -> Result<(), StoreError> {
    let Some(fid) = folder_id else {
        return Ok(());
    };
    if !is_valid_resource_id(&fid.0) {
        return Err(StoreError::Invalid("invalid parent_folder_id".to_owned()));
    }
    if !folder_exists_tx(tx, &fid.0)? {
        return Err(StoreError::NotFound(format!(
            "parent folder not found: {}",
            fid.0
        )));
    }
    Ok(())
}

fn folder_exists_tx(tx: &Transaction<'_>, folder_id: &str) -> Result<bool, StoreError> {
    tx.query_row(
        "SELECT 1 FROM folders WHERE folder_id = ?1",
        params![folder_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map(|opt| opt.is_some())
    .map_err(|e| StoreError::Internal(format!("sqlite check folder: {e}")))
}

fn board_exists_tx(tx: &Transaction<'_>, board_id: &str) -> Result<bool, StoreError> {
    tx.query_row(
        "SELECT 1 FROM boards WHERE board_id = ?1",
        params![board_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map(|opt| opt.is_some())
    .map_err(|e| StoreError::Internal(format!("sqlite check board: {e}")))
}

fn is_board_deleted_tx(tx: &Transaction<'_>, board_id: &str) -> Result<bool, StoreError> {
    tx.query_row(
        "SELECT 1 FROM deleted_boards WHERE board_id = ?1",
        params![board_id],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .map(|opt| opt.is_some())
    .map_err(|e| StoreError::Internal(format!("sqlite check deleted board: {e}")))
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

fn get_folder_summary_tx(
    tx: &Transaction<'_>,
    folder_id: &str,
) -> Result<Option<FolderSummary>, StoreError> {
    tx.query_row(
        "SELECT f.folder_id, f.name, f.parent_folder_id, f.sort_order,
                COUNT(b.board_id) AS board_count,
                f.created_at_ms, f.updated_at_ms
         FROM folders f
         LEFT JOIN boards b
           ON b.parent_folder_id = f.folder_id AND b.archived = 0
         WHERE f.folder_id = ?1
         GROUP BY f.folder_id",
        params![folder_id],
        parse_folder_summary_row,
    )
    .optional()
    .map_err(|e| StoreError::Internal(format!("sqlite get folder: {e}")))
}

fn apply_folder_patch_fields(
    tx: &Transaction<'_>,
    folder_id: &FolderId,
    current: &mut FolderSummary,
    patch: &FolderMetaPatch,
) -> Result<(), StoreError> {
    if let Some(name) = &patch.name {
        current.name = normalize_title(name)?;
    }
    match &patch.parent_folder_id {
        FolderRefPatch::Unchanged => {}
        FolderRefPatch::Clear => current.parent_folder_id = None,
        FolderRefPatch::Set(new_parent) => {
            ensure_folder_exists_if_some(tx, Some(new_parent))?;
            ensure_no_folder_cycle(tx, folder_id, new_parent)?;
            current.parent_folder_id = Some(new_parent.clone());
        }
    }
    if let Some(order) = patch.sort_order {
        current.sort_order = order;
    }
    Ok(())
}

fn ensure_no_folder_cycle(
    tx: &Transaction<'_>,
    folder_id: &FolderId,
    candidate_parent: &FolderId,
) -> Result<(), StoreError> {
    if candidate_parent == folder_id {
        return Err(StoreError::Invalid(
            "folder cannot be its own parent".to_owned(),
        ));
    }
    let mut cursor = Some(candidate_parent.0.clone());
    let mut seen = BTreeSet::new();
    for _ in 0..MAX_FOLDER_DEPTH {
        let Some(curr_id) = cursor else {
            return Ok(());
        };
        if curr_id == folder_id.0 {
            return Err(StoreError::Invalid("folder cycle detected".to_owned()));
        }
        if !seen.insert(curr_id.clone()) {
            return Err(StoreError::Invalid("folder cycle detected".to_owned()));
        }
        cursor = tx
            .query_row(
                "SELECT parent_folder_id FROM folders WHERE folder_id = ?1",
                params![curr_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| StoreError::Internal(format!("sqlite check folder cycle: {e}")))?
            .flatten();
    }
    Err(StoreError::Invalid(
        "folder hierarchy exceeds maximum depth".to_owned(),
    ))
}

fn read_fts_content_tx(tx: &Transaction<'_>, board_id: &str) -> Result<String, String> {
    tx.query_row(
        "SELECT content FROM board_fts WHERE board_id = ?1",
        params![board_id],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map(Option::unwrap_or_default)
    .map_err(|e| format!("sqlite read fts content: {e}"))
}

fn sync_fts_for_existing_board_tx(
    tx: &Transaction<'_>,
    board_id: &str,
    content: &str,
) -> Result<(), String> {
    let meta: Option<(String, String)> = tx
        .query_row(
            "SELECT title, tags_json FROM boards WHERE board_id = ?1",
            params![board_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("sqlite read board meta for fts: {e}"))?;
    if let Some((title, tags_json)) = meta {
        let tags_text = parse_tags_json(&tags_json).join(" ");
        upsert_board_fts_tx(tx, board_id, &title, &tags_text, content)?;
    }
    Ok(())
}

fn upsert_board_fts_tx(
    tx: &Transaction<'_>,
    board_id: &str,
    title: &str,
    tags: &str,
    content: &str,
) -> Result<(), String> {
    tx.execute(
        "DELETE FROM board_fts WHERE board_id = ?1",
        params![board_id],
    )
    .map_err(|e| format!("sqlite delete fts row: {e}"))?;
    tx.execute(
        "INSERT INTO board_fts (board_id, title, tags, content) VALUES (?1, ?2, ?3, ?4)",
        params![board_id, title, tags, content],
    )
    .map_err(|e| format!("sqlite insert fts row: {e}"))?;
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

fn parse_folder_summary_row(r: &rusqlite::Row<'_>) -> Result<FolderSummary, rusqlite::Error> {
    let id: String = r.get(0)?;
    let name: String = r.get(1)?;
    let parent_folder_id: Option<String> = r.get(2)?;
    let sort_order: i64 = r.get(3)?;
    let board_count: i64 = r.get(4)?;
    let created_ms: i64 = r.get(5)?;
    let updated_ms: i64 = r.get(6)?;
    Ok(FolderSummary {
        id: FolderId(id),
        name,
        parent_folder_id: parent_folder_id.map(FolderId),
        sort_order,
        board_count: usize::try_from(board_count).unwrap_or(0),
        created_at_ms: to_u64_ms(created_ms),
        updated_at_ms: to_u64_ms(updated_ms),
    })
}

fn parse_search_hit_row(r: &rusqlite::Row<'_>) -> Result<BoardSearchHit, rusqlite::Error> {
    let board_id: String = r.get(0)?;
    let board_title: String = r.get(1)?;
    let parent_folder_id: Option<String> = r.get(2)?;
    let tags_json: String = r.get(3)?;
    let archived: i64 = r.get(4)?;
    let snippet: String = r.get(5)?;
    let rank: f64 = r.get(6)?;
    Ok(BoardSearchHit {
        board_id,
        board_title,
        parent_folder_id: parent_folder_id.map(FolderId),
        tags: parse_tags_json(&tags_json),
        archived: archived != 0,
        snippet,
        rank,
    })
}

fn parse_share_row(r: &rusqlite::Row<'_>) -> Result<ShareLinkRecord, rusqlite::Error> {
    let iat: i64 = r.get(4)?;
    let exp: i64 = r.get(5)?;
    let revoked: Option<i64> = r.get(6)?;
    Ok(ShareLinkRecord {
        jti: r.get(0)?,
        board_id: r.get(1)?,
        role: r.get(2)?,
        nickname: r.get(3)?,
        iat: u64::try_from(iat).unwrap_or(0),
        exp: u64::try_from(exp).unwrap_or(0),
        revoked_at: revoked.and_then(|v| u64::try_from(v).ok()),
    })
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

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_math::{Oklch, Rect};
    use canvas_schema::{CardStyle, ClientId, Command, NodeId, NodeKind, OpId};
    use canvas_sync::Utf16Splice;

    fn make_card(id: &str, text_key: &str) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Card {
                text_key: text_key.to_owned(),
                fill: Oklch::new(0.95, 0.01, 0.0, 1.0),
                style: CardStyle::default(),
            },
            extra: std::collections::BTreeMap::new(),
        }
    }

    fn make_section(id: &str, title: &str) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 400.0, 400.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Section {
                title: title.to_owned(),
                fill: Oklch::new(0.9, 0.02, 200.0, 0.5),
            },
            extra: std::collections::BTreeMap::new(),
        }
    }

    #[test]
    fn stale_dev_schema_is_reset_cleanly_on_init() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE boards (
                board_id TEXT PRIMARY KEY,
                server_seq INTEGER NOT NULL,
                nodes_json TEXT NOT NULL,
                text_snapshot BLOB
            );
            INSERT INTO boards (board_id, server_seq, nodes_json) VALUES ('old', 1, '[]');",
        )
        .unwrap();

        init_schema(&conn).unwrap();
        let store = BoardStore {
            conn: Mutex::new(conn),
        };
        assert!(
            store
                .list_persisted_boards(&BoardListFilter::default())
                .is_empty()
        );
        store
            .ensure_default_board(&BoardId("home".to_owned()), "Home", 100)
            .unwrap();
        let boards = store.list_persisted_boards(&BoardListFilter::default());
        assert_eq!(boards.len(), 1);
        assert_eq!(boards[0].id, "home");
        assert_eq!(boards[0].title, "Home");
    }

    #[test]
    fn default_board_seeding_only_triggers_when_empty() {
        let store = BoardStore::open_in_memory().unwrap();
        store
            .ensure_default_board(&BoardId("home".to_owned()), "Home", 100)
            .unwrap();
        assert!(store.board_exists(&BoardId("home".to_owned())));

        store
            .create_board(
                &CreateBoardInput {
                    board_id: BoardId("second".to_owned()),
                    title: "Second".to_owned(),
                    parent_folder_id: None,
                    tags: vec![],
                },
                200,
            )
            .unwrap();
        assert!(store.delete_board(&BoardId("home".to_owned())).unwrap());
        store
            .ensure_default_board(&BoardId("home".to_owned()), "Home", 300)
            .unwrap();
        assert!(!store.board_exists(&BoardId("home".to_owned())));
    }

    fn seed_folder(
        store: &BoardStore,
        id: &str,
        name: &str,
        parent: Option<&str>,
    ) -> FolderSummary {
        store
            .create_folder(
                &CreateFolderInput {
                    folder_id: FolderId(id.to_owned()),
                    name: name.to_owned(),
                    parent_folder_id: parent.map(|p| FolderId(p.to_owned())),
                    sort_order: 0,
                },
                100,
            )
            .unwrap()
    }

    fn seed_board(
        store: &BoardStore,
        id: &str,
        title: &str,
        parent: Option<&str>,
        tags: Vec<&str>,
    ) {
        store
            .create_board(
                &CreateBoardInput {
                    board_id: BoardId(id.to_owned()),
                    title: title.to_owned(),
                    parent_folder_id: parent.map(|p| FolderId(p.to_owned())),
                    tags: tags.into_iter().map(str::to_owned).collect(),
                },
                100,
            )
            .unwrap();
    }

    #[test]
    fn folder_crud_cycle_rejection_and_delete_reparenting() {
        let store = BoardStore::open_in_memory().unwrap();
        let root_f = seed_folder(&store, "f_root", "Work", None);
        let child_f = seed_folder(&store, "f_child", "Q4", Some("f_root"));
        assert_eq!(
            child_f.parent_folder_id,
            Some(FolderId("f_root".to_owned()))
        );

        let self_cycle = store.update_folder_meta(
            &root_f.id,
            &FolderMetaPatch {
                parent_folder_id: FolderRefPatch::Set(root_f.id.clone()),
                ..Default::default()
            },
            120,
        );
        assert!(matches!(self_cycle, Err(StoreError::Invalid(_))));
        let deep_cycle = store.update_folder_meta(
            &root_f.id,
            &FolderMetaPatch {
                parent_folder_id: FolderRefPatch::Set(child_f.id.clone()),
                ..Default::default()
            },
            120,
        );
        assert!(matches!(deep_cycle, Err(StoreError::Invalid(_))));

        let grandchild_f = seed_folder(&store, "f_grand", "Nested", Some("f_child"));
        seed_board(&store, "b1", "Plan", Some("f_child"), vec![]);

        assert!(store.delete_folder(&child_f.id, 140).unwrap());
        let b1 = store
            .get_board_summary(&BoardId("b1".to_owned()))
            .unwrap()
            .unwrap();
        assert_eq!(b1.parent_folder_id, Some(FolderId("f_root".to_owned())));
        let folders = store.list_folders();
        let gf = folders.iter().find(|f| f.id == grandchild_f.id).unwrap();
        assert_eq!(gf.parent_folder_id, Some(FolderId("f_root".to_owned())));

        assert!(store.delete_folder(&root_f.id, 150).unwrap());
        let b1_root = store
            .get_board_summary(&BoardId("b1".to_owned()))
            .unwrap()
            .unwrap();
        assert_eq!(b1_root.parent_folder_id, None);
    }

    #[test]
    fn board_crud_move_tags_and_archive_filtering() {
        let store = BoardStore::open_in_memory().unwrap();
        seed_folder(&store, "f1", "Design", None);
        let created = store
            .create_board(
                &CreateBoardInput {
                    board_id: BoardId("b_one".to_owned()),
                    title: "Initial".to_owned(),
                    parent_folder_id: Some(FolderId("f1".to_owned())),
                    tags: vec!["ux".to_owned(), "ux".to_owned(), " specs ".to_owned()],
                },
                110,
            )
            .unwrap();
        assert_eq!(created.tags, vec!["ux", "specs"]);

        let updated = store
            .update_board_meta(
                &BoardId("b_one".to_owned()),
                &BoardMetaPatch {
                    title: Some("Renamed".to_owned()),
                    parent_folder_id: FolderRefPatch::Clear,
                    tags: Some(vec!["arch".to_owned()]),
                    archived: Some(true),
                },
                120,
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated.title, "Renamed");
        assert_eq!(updated.parent_folder_id, None);
        assert_eq!(updated.tags, vec!["arch"]);
        assert!(updated.archived);

        assert!(
            store
                .list_persisted_boards(&BoardListFilter::default())
                .is_empty()
        );
        let with_archived = store.list_persisted_boards(&BoardListFilter {
            include_archived: true,
            ..Default::default()
        });
        assert_eq!(with_archived.len(), 1);
    }

    #[test]
    fn fts5_commit_snapshot_reindex_ranking_and_sanitization() {
        let store = BoardStore::open_in_memory().unwrap();
        seed_board(&store, "b_title", "Quantum Mechanics", None, vec![]);
        seed_board(&store, "b_tag", "Notes", None, vec!["quantum"]);
        seed_board(&store, "b_body", "Scratchpad", None, vec!["misc"]);

        let mut state = SyncServerState::new(BoardId("b_body".to_owned()));
        let cmd = Command::CreateNode {
            node: make_card("c1", "k1"),
            agent_turn: None,
        };
        let patch = canvas_engine::resolve_command(&state.doc, &cmd).unwrap();
        let outcome = state.handle_push(
            OpId {
                client: ClientId("c".to_owned()),
                seq: 1,
            },
            patch,
        );
        assert!(matches!(outcome, canvas_sync::PushOutcome::Broadcast(_)));
        let last = state.op_log().last().unwrap().clone();
        store.persist_commit(&state, &last).unwrap();

        let _ = state.apply_agent_text_splice(
            "k1",
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Quantum tunneling derivation".to_owned(),
            },
            None,
        );
        store.persist_text_snapshot(&state).unwrap();

        let meta = store
            .get_board_summary(&BoardId("b_body".to_owned()))
            .unwrap()
            .unwrap();
        assert_eq!(meta.title, "Scratchpad");
        assert_eq!(meta.tags, vec!["misc"]);

        let hits = store
            .search_boards("quantum", false, &FolderFilter::All, 10)
            .unwrap();
        let ids: Vec<&str> = hits.iter().map(|h| h.board_id.as_str()).collect();
        assert_eq!(ids, vec!["b_title", "b_tag", "b_body"]);

        for q in ["C++", "\"unclosed", "AND OR NOT", "$E=mc^2$", "---", "   "] {
            assert!(
                store
                    .search_boards(q, false, &FolderFilter::All, 10)
                    .is_ok()
            );
        }
        assert!(
            store
                .search_boards("---", false, &FolderFilter::All, 10)
                .unwrap()
                .is_empty()
        );

        store
            .update_board_meta(
                &BoardId("b_body".to_owned()),
                &BoardMetaPatch {
                    archived: Some(true),
                    ..Default::default()
                },
                200,
            )
            .unwrap();
        assert!(
            store
                .search_boards("tunneling", false, &FolderFilter::All, 10)
                .unwrap()
                .is_empty()
        );
        let all_hits = store
            .search_boards("tunneling", true, &FolderFilter::All, 10)
            .unwrap();
        assert_eq!(all_hits.len(), 1);
        assert_eq!(all_hits[0].board_id, "b_body");
    }

    #[test]
    fn semantic_extraction_skips_placeholders_and_indexes_sections() {
        let store = BoardStore::open_in_memory().unwrap();
        seed_board(&store, "b_sec", "Architecture", None, vec![]);

        let mut state = SyncServerState::new(BoardId("b_sec".to_owned()));
        for (idx, node) in [
            make_card("empty-card", "unused"),
            make_section("empty-sec", "   "),
            make_section("real-sec", "Distributed Sync"),
        ]
        .into_iter()
        .enumerate()
        {
            let patch = canvas_engine::resolve_command(
                &state.doc,
                &Command::CreateNode {
                    node,
                    agent_turn: None,
                },
            )
            .unwrap();
            let _ = state.handle_push(
                OpId {
                    client: ClientId("c".to_owned()),
                    seq: u64::try_from(idx + 1).unwrap(),
                },
                patch,
            );
        }
        store.reindex_board_fts(&state).unwrap();

        assert!(
            store
                .search_boards("Empty card", false, &FolderFilter::All, 10)
                .unwrap()
                .is_empty()
        );
        assert!(
            store
                .search_boards("Untitled", false, &FolderFilter::All, 10)
                .unwrap()
                .is_empty()
        );
        let hits = store
            .search_boards("Distributed", false, &FolderFilter::All, 10)
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].board_id, "b_sec");
    }

    #[test]
    fn persist_commit_and_text_snapshot_never_resurrect_deleted_board() {
        let store = BoardStore::open_in_memory().unwrap();
        let board_id = BoardId("b_tombstone".to_owned());
        seed_board(&store, &board_id.0, "Ephemeral", None, vec![]);

        let mut state = SyncServerState::new(board_id.clone());
        let patch = canvas_engine::resolve_command(
            &state.doc,
            &Command::CreateNode {
                node: make_card("c1", "k1"),
                agent_turn: None,
            },
        )
        .unwrap();
        let _ = state.handle_push(
            OpId {
                client: ClientId("c".to_owned()),
                seq: 1,
            },
            patch,
        );
        let entry = state.op_log().last().unwrap().clone();
        let _ = state.apply_agent_text_splice(
            "k1",
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Secret deleted note".to_owned(),
            },
            None,
        );

        assert!(store.delete_board(&board_id).unwrap());
        assert!(store.is_board_deleted(&board_id));

        store.persist_commit(&state, &entry).unwrap();
        store.persist_text_snapshot(&state).unwrap();

        assert!(!store.board_exists(&board_id));
        assert!(
            store
                .list_persisted_boards(&BoardListFilter {
                    include_archived: true,
                    ..Default::default()
                })
                .is_empty()
        );
        assert!(
            store
                .search_boards("Secret", true, &FolderFilter::All, 10)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn schema_init_backfills_board_blobs_for_existing_media_nodes() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        init_schema(&conn).unwrap();

        let sha = "b".repeat(64);
        let media_node = Node {
            id: NodeId("media-1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 320.0, 240.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Media {
                source: MediaSource::PdfPage {
                    blob: canvas_schema::BlobHash(sha.clone()),
                    page_index: 0,
                },
                is_locked: false,
            },
            extra: std::collections::BTreeMap::new(),
        };
        let nodes_json = serde_json::to_string(&vec![media_node]).unwrap();
        conn.execute(
            "INSERT INTO boards (board_id, title, created_at_ms, updated_at_ms, server_seq, nodes_json)
             VALUES ('legacy-board', 'Legacy', 100, 100, 1, ?1)",
            params![nodes_json],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO blobs (sha256, mime, byte_len, created_at_ms, unreferenced_since_ms)
             VALUES (?1, 'application/pdf', 1024, 100, 100)",
            params![&sha],
        )
        .unwrap();

        init_schema(&conn).unwrap();
        let store = BoardStore {
            conn: Mutex::new(conn),
        };
        assert!(store.board_references_blob("legacy-board", &sha).unwrap());
        assert_eq!(
            store.get_blob(&sha).unwrap().unwrap().unreferenced_since_ms,
            None
        );
    }
}
