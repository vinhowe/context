use super::{BoardSearchHit, BoardStore, FolderFilter, parse_tags_json};
use canvas_schema::{FolderId, MediaSource, NodeKind};
use canvas_sync::{BoardDoc, SyncServerState, TextCrdt};
use rusqlite::{OptionalExtension, Transaction, params};

const MAX_FTS_TOKENS: usize = 16;
const MAX_SEARCH_LIMIT: usize = 100;

impl BoardStore {
    /// Extract searchable text directly from `state` and upsert its `board_fts` row atomically.
    ///
    /// # Errors
    /// Returns an error string if the `SQLite` update fails.
    pub fn reindex_board_fts(&self, state: &SyncServerState) -> Result<(), String> {
        let content = extract_searchable_content_from_doc(&state.doc, &state.text);
        self.with_tx(|tx| sync_fts_for_existing_board_tx(tx, &state.doc.id.0, &content))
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
        self.with_conn(|conn| {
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
        })
    }
}

/// Extract searchable plain text directly from `BoardDoc` + `TextCrdt` without running Parley/RaTeX.
#[must_use]
pub(super) fn extract_searchable_content_from_doc(doc: &BoardDoc, text: &impl TextCrdt) -> String {
    let mut parts: Vec<String> = Vec::new();
    for node in doc.nodes.values() {
        match &node.kind {
            NodeKind::Card { text_key, .. } => {
                let raw = text.get_text_arc(text_key);
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed.to_owned());
                }
            }
            NodeKind::Section { title, .. } => {
                let trimmed = title.trim();
                if !trimmed.is_empty() && trimmed != "Untitled section" {
                    parts.push(trimmed.to_owned());
                }
            }
            NodeKind::Ink(stroke) => {
                if let Some(ocr) = stroke
                    .ocr_text
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    parts.push(format!("Handwriting: {ocr}"));
                }
            }
            NodeKind::Connector { label, .. } => {
                if let Some(lbl) = label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    parts.push(lbl.to_owned());
                }
            }
            NodeKind::Media {
                source, is_locked, ..
            } => {
                parts.push(describe_media_fts(source, *is_locked));
            }
            NodeKind::LinkUnfurl {
                url,
                title,
                description,
                provider,
                ..
            } => {
                for field in [
                    title.as_deref(),
                    description.as_deref(),
                    provider.as_deref(),
                    Some(url.as_str()),
                ]
                .into_iter()
                .flatten()
                {
                    let trimmed = field.trim();
                    if !trimmed.is_empty() {
                        parts.push(trimmed.to_owned());
                    }
                }
            }
            NodeKind::Widget {
                bundle_id,
                state_json,
                title,
                summary,
                error_message,
                ..
            } => {
                parts.push(describe_widget_fts(
                    bundle_id,
                    state_json,
                    title.as_deref(),
                    summary.as_deref(),
                    error_message.as_deref(),
                ));
            }
            NodeKind::Group => {}
        }
    }
    parts.join("\n")
}

fn describe_media_fts(source: &MediaSource, is_locked: bool) -> String {
    let base = match source {
        MediaSource::Image { mime, .. } => {
            let subtype = mime
                .split_once('/')
                .map(|(_, sub)| sub.trim())
                .filter(|s| !s.is_empty());
            match subtype {
                Some(sub) => format!("Image ({})", sub.to_ascii_uppercase()),
                None => "Image".to_owned(),
            }
        }
        MediaSource::PdfPage { page_index, .. } => {
            format!("PDF page {}", page_index.saturating_add(1))
        }
    };
    if is_locked {
        format!("{base} (Locked)")
    } else {
        base
    }
}

fn describe_widget_fts(
    bundle_id: &str,
    state_json: &str,
    title: Option<&str>,
    summary: Option<&str>,
    error_message: Option<&str>,
) -> String {
    let base = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| format!("Widget {bundle_id}"), str::to_owned);
    if let Some(err) = error_message.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base} (Error: {err})");
    }
    if let Some(sum) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base}: {sum}");
    }
    if let Some(preview) = concise_widget_state_preview(state_json) {
        return format!("{base}: {preview}");
    }
    base
}

fn concise_widget_state_preview(state_json: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(state_json).ok()?;
    let preview = match parsed {
        serde_json::Value::Object(map) if !map.is_empty() => map
            .iter()
            .take(3)
            .map(|(k, v)| match v {
                serde_json::Value::String(s) => format!("{k}={s}"),
                serde_json::Value::Number(n) => format!("{k}={n}"),
                serde_json::Value::Bool(b) => format!("{k}={b}"),
                _ => k.clone(),
            })
            .collect::<Vec<_>>()
            .join(", "),
        serde_json::Value::String(s) if !s.trim().is_empty() => s.trim().to_owned(),
        _ => return None,
    };
    let clipped: String = preview.chars().take(80).collect();
    (!clipped.is_empty()).then_some(clipped)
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
