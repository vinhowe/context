use super::{BoardSearchHit, BoardStore, FolderFilter, parse_tags_json};
use canvas_engine::project_semantic_tree;
use canvas_schema::{FolderId, SemanticRole, SemanticTree};
use canvas_sync::SyncServerState;
use rusqlite::{OptionalExtension, Transaction, params};

const MAX_FTS_TOKENS: usize = 16;
const MAX_SEARCH_LIMIT: usize = 100;

impl BoardStore {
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
}

/// Extract searchable plain text from a canonical `SemanticTree`, skipping synthetic placeholders.
#[must_use]
pub(super) fn extract_searchable_content(tree: &SemanticTree) -> String {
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
fn sanitize_fts_query(raw: &str) -> Option<String> {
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

pub(super) fn read_fts_content_tx(tx: &Transaction<'_>, board_id: &str) -> Result<String, String> {
    tx.query_row(
        "SELECT content FROM board_fts WHERE board_id = ?1",
        params![board_id],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map(Option::unwrap_or_default)
    .map_err(|e| format!("sqlite read fts content: {e}"))
}

pub(super) fn sync_fts_for_existing_board_tx(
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

pub(super) fn upsert_board_fts_tx(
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
