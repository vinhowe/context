//! Canonical `BoardSwitcher` filtering, folder grouping, tag parsing, and fallback-board selection
//! shared by both `canvas-wasm` (Web) and `canvas-ffi` (iPad).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SwitcherBoard {
    pub id: String,
    pub title: String,
    pub parent_folder_id: Option<String>,
    pub tags: Vec<String>,
    pub archived: bool,
    #[serde(default)]
    pub server_seq: i64,
    #[serde(default)]
    pub node_count: i64,
    #[serde(default)]
    pub created_at_ms: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SwitcherFolder {
    pub id: String,
    pub name: String,
    pub parent_folder_id: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub board_count: i64,
    #[serde(default)]
    pub created_at_ms: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SwitcherFolderFilter {
    All,
    Unfiled,
    Folder {
        #[serde(rename = "folderId")]
        folder_id: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSwitcherQueryRequest {
    pub boards: Vec<SwitcherBoard>,
    pub folders: Vec<SwitcherFolder>,
    pub query: String,
    pub folder_filter: SwitcherFolderFilter,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SwitcherSection {
    Folder {
        folder: SwitcherFolder,
        boards: Vec<SwitcherBoard>,
    },
    Unfiled {
        boards: Vec<SwitcherBoard>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSwitcherQueryResult {
    pub filtered: Vec<SwitcherBoard>,
    pub sections: Vec<SwitcherSection>,
    pub archived_boards: Vec<SwitcherBoard>,
    pub next_folder_filter: SwitcherFolderFilter,
}

/// Parse a comma-separated tag string into unique trimmed tags preserving first-seen order.
#[must_use]
pub fn parse_tags_input(raw: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for part in raw.split(',') {
        let tag = part.trim();
        if !tag.is_empty() && seen.insert(tag.to_owned()) {
            out.push(tag.to_owned());
        }
    }
    out
}

/// Parse comma-separated tags and serialize as JSON string array.
#[must_use]
pub fn parse_tags_input_json(raw: &str) -> String {
    serde_json::to_string(&parse_tags_input(raw)).unwrap_or_else(|_| "[]".to_owned())
}

fn matches_folder_filter(
    board: &SwitcherBoard,
    filter: &SwitcherFolderFilter,
    known_ids: &BTreeSet<&str>,
) -> bool {
    match filter {
        SwitcherFolderFilter::All => true,
        SwitcherFolderFilter::Unfiled => board
            .parent_folder_id
            .as_deref()
            .is_none_or(|fid| !known_ids.contains(fid)),
        SwitcherFolderFilter::Folder { folder_id } => {
            board.parent_folder_id.as_deref() == Some(folder_id.as_str())
        }
    }
}

fn matches_board_query(board: &SwitcherBoard, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    board.title.to_lowercase().contains(needle)
        || board.id.to_lowercase().contains(needle)
        || board.tags.iter().any(|t| t.to_lowercase().contains(needle))
}

fn partition_matching_boards(
    req: &BoardSwitcherQueryRequest,
    known_ids: &BTreeSet<&str>,
) -> (Vec<SwitcherBoard>, Vec<SwitcherBoard>) {
    let needle = req.query.trim().to_lowercase();
    let mut filtered = Vec::new();
    let mut archived_boards = Vec::new();
    for board in &req.boards {
        if !matches_folder_filter(board, &req.folder_filter, known_ids)
            || !matches_board_query(board, &needle)
        {
            continue;
        }
        if board.archived {
            archived_boards.push(board.clone());
        } else {
            filtered.push(board.clone());
        }
    }
    (filtered, archived_boards)
}

fn group_active_sections(
    filtered: &[SwitcherBoard],
    req: &BoardSwitcherQueryRequest,
    known_ids: &BTreeSet<&str>,
) -> Vec<SwitcherSection> {
    let mut by_folder: BTreeMap<&str, Vec<SwitcherBoard>> = BTreeMap::new();
    let mut unfiled = Vec::new();
    for board in filtered {
        if let Some(fid) = board.parent_folder_id.as_deref()
            && known_ids.contains(fid)
        {
            by_folder.entry(fid).or_default().push(board.clone());
        } else {
            unfiled.push(board.clone());
        }
    }

    let mut sections = Vec::new();
    for folder in &req.folders {
        let include = match &req.folder_filter {
            SwitcherFolderFilter::Unfiled => false,
            SwitcherFolderFilter::All => true,
            SwitcherFolderFilter::Folder { folder_id } => folder_id == &folder.id,
        };
        if !include {
            continue;
        }
        let list = by_folder.remove(folder.id.as_str()).unwrap_or_default();
        if !list.is_empty() || matches!(req.folder_filter, SwitcherFolderFilter::Folder { .. }) {
            sections.push(SwitcherSection::Folder {
                folder: folder.clone(),
                boards: list,
            });
        }
    }
    if !unfiled.is_empty() && !matches!(req.folder_filter, SwitcherFolderFilter::Folder { .. }) {
        sections.push(SwitcherSection::Unfiled { boards: unfiled });
    }
    sections
}

/// Filter, partition active/archived, group active by folder, and resolve stale folder filter.
#[must_use]
pub fn query_board_switcher(req: &BoardSwitcherQueryRequest) -> BoardSwitcherQueryResult {
    let known_ids: BTreeSet<&str> = req.folders.iter().map(|f| f.id.as_str()).collect();
    let next_folder_filter = match &req.folder_filter {
        SwitcherFolderFilter::Folder { folder_id } if !known_ids.contains(folder_id.as_str()) => {
            SwitcherFolderFilter::All
        }
        other => other.clone(),
    };
    let (filtered, archived_boards) = partition_matching_boards(req, &known_ids);
    let sections = group_active_sections(&filtered, req, &known_ids);

    BoardSwitcherQueryResult {
        filtered,
        sections,
        archived_boards,
        next_folder_filter,
    }
}

/// JSON FFI/WASM entrypoint for `query_board_switcher`.
#[must_use]
pub fn query_board_switcher_json(request_json: &str) -> String {
    const EMPTY: &str =
        r#"{"filtered":[],"sections":[],"archivedBoards":[],"nextFolderFilter":{"kind":"all"}}"#;
    let Ok(req) = serde_json::from_str::<BoardSwitcherQueryRequest>(request_json) else {
        return EMPTY.to_owned();
    };
    serde_json::to_string(&query_board_switcher(&req)).unwrap_or_else(|_| EMPTY.to_owned())
}

/// Pick the first non-archived, non-deleted fallback board ID (or `"null"` if none remain).
#[must_use]
pub fn pick_fallback_board_json(boards_json: &str, deleted_id: &str) -> String {
    let Ok(boards) = serde_json::from_str::<Vec<SwitcherBoard>>(boards_json) else {
        return "null".to_owned();
    };
    let found = boards
        .into_iter()
        .find(|b| b.id != deleted_id && !b.archived);
    serde_json::to_string(&found).unwrap_or_else(|_| "null".to_owned())
}
