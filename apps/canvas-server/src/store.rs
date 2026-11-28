use canvas_schema::{BoardId, Node, ToolPreferences};
use canvas_sync::{CommittedOp, SyncServerState};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::path::Path;
use std::sync::Mutex;

const MAX_PERSISTED_OPS_PER_BOARD: i64 = 2_048;

/// Lightweight summary of a persisted board for `/api/boards` and MCP discovery.
#[derive(Debug, Clone, Serialize)]
pub struct BoardSummary {
    pub id: String,
    pub server_seq: u64,
    pub node_count: usize,
}

/// WAL-mode `SQLite` persistence store for authoritative board snapshots and recent op logs.
#[derive(Debug)]
pub struct BoardStore {
    conn: Mutex<Connection>,
}

impl BoardStore {
    /// Open or create the board database at `db_path` with WAL journaling enabled.
    ///
    /// # Errors
    /// Returns a `rusqlite::Error` if the database cannot be opened or initialized.
    pub fn open(db_path: &Path) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(db_path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS boards (
                board_id TEXT PRIMARY KEY,
                server_seq INTEGER NOT NULL,
                nodes_json TEXT NOT NULL,
                text_snapshot BLOB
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
            );",
        )?;
        let _ = conn.execute("ALTER TABLE boards ADD COLUMN text_snapshot BLOB", []);
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Open an isolated in-memory `SQLite` database (for deterministic tests).
    ///
    /// # Errors
    /// Returns a `rusqlite::Error` if initialization fails.
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, rusqlite::Error> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS boards (
                board_id TEXT PRIMARY KEY,
                server_seq INTEGER NOT NULL,
                nodes_json TEXT NOT NULL,
                text_snapshot BLOB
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
            );",
        )?;
        let _ = conn.execute("ALTER TABLE boards ADD COLUMN text_snapshot BLOB", []);
        Ok(Self {
            conn: Mutex::new(conn),
        })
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

    /// Persist an accepted commit and updated board snapshot atomically.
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
        let seq_i64 = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
        let entry_seq_i64 = i64::try_from(entry.server_seq).unwrap_or(i64::MAX);

        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("sqlite tx begin: {e}"))?;
        tx.execute(
            "INSERT INTO boards (board_id, server_seq, nodes_json, text_snapshot)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(board_id) DO UPDATE SET
               server_seq = excluded.server_seq,
               nodes_json = excluded.nodes_json,
               text_snapshot = excluded.text_snapshot",
            params![&state.doc.id.0, seq_i64, nodes_json, text_snap],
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
        tx.commit().map_err(|e| format!("sqlite tx commit: {e}"))
    }

    /// Persist only the updated `Loro` text snapshot for a board.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` upsert fails.
    pub fn persist_text_snapshot(&self, state: &SyncServerState) -> Result<(), String> {
        let nodes: Vec<&Node> = state.doc.nodes.values().collect();
        let nodes_json =
            serde_json::to_string(&nodes).map_err(|e| format!("serialize nodes: {e}"))?;
        let text_snap = state.text.export_snapshot();
        let seq_i64 = i64::try_from(state.server_seq).unwrap_or(i64::MAX);
        let conn = self
            .conn
            .lock()
            .map_err(|_| "sqlite mutex poisoned".to_owned())?;
        conn.execute(
            "INSERT INTO boards (board_id, server_seq, nodes_json, text_snapshot)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(board_id) DO UPDATE SET text_snapshot = excluded.text_snapshot",
            params![&state.doc.id.0, seq_i64, nodes_json, text_snap],
        )
        .map(|_| ())
        .map_err(|e| format!("sqlite persist text snapshot: {e}"))
    }

    /// List all persisted boards with their revision and node counts.
    #[must_use]
    pub fn list_persisted_boards(&self) -> Vec<BoardSummary> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) =
            conn.prepare("SELECT board_id, server_seq, nodes_json FROM boards ORDER BY board_id")
        else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            let seq: i64 = r.get(1)?;
            let nodes_json: String = r.get(2)?;
            Ok((id, seq, nodes_json))
        }) else {
            return Vec::new();
        };
        rows.flatten()
            .map(|(id, seq, nodes_json)| {
                let nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
                BoardSummary {
                    id,
                    server_seq: u64::try_from(seq).unwrap_or(0),
                    node_count: nodes.len(),
                }
            })
            .collect()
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
