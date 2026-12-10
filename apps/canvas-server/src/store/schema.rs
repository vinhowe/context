use super::blobs::extract_board_blob_hashes;
use canvas_schema::Node;
use rusqlite::{Connection, params};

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
    node_count INTEGER NOT NULL DEFAULT 0,
    snapshot_seq INTEGER,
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
    mcp INTEGER NOT NULL DEFAULT 0,
    nickname TEXT,
    iat INTEGER NOT NULL,
    exp INTEGER NOT NULL,
    revoked_at INTEGER,
    token_hash TEXT,
    share_url TEXT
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
    WHERE unreferenced_since_ms IS NOT NULL;
CREATE TABLE IF NOT EXISTS host_favicons (
    host TEXT PRIMARY KEY,
    sha256 TEXT,
    mime TEXT,
    updated_at_ms INTEGER NOT NULL
);";

fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, rusqlite::Error> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
    rows.collect()
}

pub(super) fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    let cols = table_columns(conn, "boards")?;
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
    migrate_boards_columns(conn)?;
    migrate_share_links_columns(conn)?;
    backfill_board_blobs(conn)?;
    Ok(())
}

fn migrate_boards_columns(conn: &Connection) -> Result<(), rusqlite::Error> {
    let cols = table_columns(conn, "boards")?;
    let added_node_count = !cols.iter().any(|c| c == "node_count");
    if added_node_count {
        conn.execute(
            "ALTER TABLE boards ADD COLUMN node_count INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !cols.iter().any(|c| c == "snapshot_seq") {
        conn.execute("ALTER TABLE boards ADD COLUMN snapshot_seq INTEGER", [])?;
    }
    if added_node_count {
        let board_rows: Vec<(String, String)> = {
            let mut stmt = conn.prepare("SELECT board_id, nodes_json FROM boards")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for (board_id, nodes_json) in board_rows {
            let nodes: Vec<Node> = serde_json::from_str(&nodes_json).unwrap_or_default();
            let count = i64::try_from(nodes.len()).unwrap_or(i64::MAX);
            conn.execute(
                "UPDATE boards SET node_count = ?1 WHERE board_id = ?2",
                params![count, &board_id],
            )?;
        }
    }
    Ok(())
}

fn migrate_share_links_columns(conn: &Connection) -> Result<(), rusqlite::Error> {
    let cols = table_columns(conn, "share_links")?;
    for (name, sql) in [
        (
            "mcp",
            "ALTER TABLE share_links ADD COLUMN mcp INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "token_hash",
            "ALTER TABLE share_links ADD COLUMN token_hash TEXT",
        ),
        (
            "share_url",
            "ALTER TABLE share_links ADD COLUMN share_url TEXT",
        ),
    ] {
        if !cols.iter().any(|c| c == name) {
            conn.execute(sql, [])?;
        }
    }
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
