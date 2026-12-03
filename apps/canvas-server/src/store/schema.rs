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
    WHERE unreferenced_since_ms IS NOT NULL;";

pub(super) fn init_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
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
    migrate_share_links_columns(conn)?;
    backfill_board_blobs(conn)?;
    Ok(())
}

fn migrate_share_links_columns(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut cols: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(share_links)")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
        for name in rows {
            cols.push(name?);
        }
    }
    if !cols.iter().any(|c| c == "mcp") {
        conn.execute(
            "ALTER TABLE share_links ADD COLUMN mcp INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !cols.iter().any(|c| c == "token_hash") {
        conn.execute("ALTER TABLE share_links ADD COLUMN token_hash TEXT", [])?;
    }
    if !cols.iter().any(|c| c == "share_url") {
        conn.execute("ALTER TABLE share_links ADD COLUMN share_url TEXT", [])?;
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
