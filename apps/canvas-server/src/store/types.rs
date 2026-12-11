use canvas_schema::{BoardId, FolderId};
use serde::Serialize;
use std::fmt;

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

impl FolderFilter {
    /// Encode filter into `(mode, folder_id)` SQL bind parameters (`0 = all`, `1 = root`, `2 = folder`).
    #[must_use]
    pub(super) fn sql_params(&self) -> (i64, Option<&str>) {
        match self {
            Self::All => (0, None),
            Self::RootOnly => (1, None),
            Self::InFolder(fid) => (2, Some(fid.0.as_str())),
        }
    }
}

/// Filter options for listing persisted boards.
#[derive(Debug, Clone, Default)]
pub struct BoardListFilter {
    pub folder_id: FolderFilter,
    pub tag: Option<String>,
    pub include_archived: bool,
}

/// Persisted metadata for an issued guest share link in the owner-only `SQLite` database.
/// `url` is cleared on revocation and never stored in Cloudflare KV.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ShareLinkRecord {
    pub jti: String,
    pub board_id: String,
    pub role: String,
    pub mcp: bool,
    pub nickname: Option<String>,
    pub iat: u64,
    pub exp: u64,
    pub revoked_at: Option<u64>,
    #[serde(skip_serializing)]
    pub token_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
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
