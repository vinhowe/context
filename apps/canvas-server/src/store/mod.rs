mod blobs;
mod boards;
mod folders;
mod ops;
#[cfg(test)]
mod perf_bench_tests;
mod schema;
mod search;
mod shares;
#[cfg(test)]
mod tests;
mod types;

pub use blobs::normalize_sha256;
pub use types::{
    BlobRecord, BoardListFilter, BoardMetaPatch, BoardSearchHit, BoardSummary, CreateBoardInput,
    CreateFolderInput, FolderFilter, FolderMetaPatch, FolderRefPatch, FolderSummary,
    ShareLinkRecord, StoreError,
};

use canvas_schema::ToolPreferences;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use schema::init_schema;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_TITLE_LEN: usize = 128;
const MAX_TAGS: usize = 32;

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
    pub(super) conn: Mutex<Connection>,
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
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO user_prefs (user_id, prefs_json) VALUES (?1, ?2)
                 ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json",
                params![user_id, prefs_json],
            )
            .map(|_| ())
            .map_err(|e| format!("sqlite save prefs: {e}"))
        })
    }

    pub(super) fn with_conn<T, E: SqliteErr>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, E>,
    ) -> Result<T, E> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| E::sqlite_err("sqlite mutex poisoned".to_owned()))?;
        f(&conn)
    }

    pub(super) fn with_tx<T, E: SqliteErr>(
        &self,
        f: impl FnOnce(&Transaction<'_>) -> Result<T, E>,
    ) -> Result<T, E> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| E::sqlite_err("sqlite mutex poisoned".to_owned()))?;
        let tx = conn
            .transaction()
            .map_err(|e| E::sqlite_err(format!("sqlite tx begin: {e}")))?;
        let out = f(&tx)?;
        tx.commit()
            .map_err(|e| E::sqlite_err(format!("sqlite tx commit: {e}")))?;
        Ok(out)
    }

    pub(super) fn query_vec<T, P: rusqlite::Params>(
        &self,
        sql: &str,
        params: P,
        map: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    ) -> Vec<T> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(sql) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params, map) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    pub(super) fn has_row<P: rusqlite::Params>(&self, sql: &str, params: P) -> bool {
        self.conn
            .lock()
            .ok()
            .is_some_and(|conn| row_exists(&conn, sql, params).unwrap_or(false))
    }
}

pub(super) trait SqliteErr {
    fn sqlite_err(msg: String) -> Self;
}

impl SqliteErr for String {
    fn sqlite_err(msg: String) -> Self {
        msg
    }
}

impl SqliteErr for StoreError {
    fn sqlite_err(msg: String) -> Self {
        Self::Internal(msg)
    }
}

pub(super) fn row_exists<P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    params: P,
) -> Result<bool, rusqlite::Error> {
    conn.query_row(sql, params, |r| r.get::<_, i64>(0))
        .optional()
        .map(|opt| opt.is_some())
}

pub(super) fn default_title_for_id(board_id: &str) -> &str {
    if board_id == "home" { "Home" } else { board_id }
}

pub(super) fn to_i64_ms(ms: u64) -> i64 {
    i64::try_from(ms).unwrap_or(i64::MAX)
}

pub(super) fn to_u64_ms(ms: i64) -> u64 {
    u64::try_from(ms).unwrap_or(0)
}

pub(super) fn normalize_title(raw: &str) -> Result<String, StoreError> {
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

pub(super) fn normalize_tags(raw: &[String]) -> Vec<String> {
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

pub(super) fn parse_tags_json(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

pub(super) fn board_exists_tx(tx: &Transaction<'_>, board_id: &str) -> Result<bool, StoreError> {
    row_exists(
        tx,
        "SELECT 1 FROM boards WHERE board_id = ?1",
        params![board_id],
    )
    .map_err(|e| StoreError::Internal(format!("sqlite check board: {e}")))
}

pub(super) fn is_board_deleted_tx(
    tx: &Transaction<'_>,
    board_id: &str,
) -> Result<bool, StoreError> {
    row_exists(
        tx,
        "SELECT 1 FROM deleted_boards WHERE board_id = ?1",
        params![board_id],
    )
    .map_err(|e| StoreError::Internal(format!("sqlite check deleted board: {e}")))
}
