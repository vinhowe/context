#[path = "api_snapshot.rs"]
mod snapshot;

use crate::AppState;
use crate::store::{
    BoardListFilter, BoardMetaPatch, BoardSearchHit, BoardSummary, CreateBoardInput,
    CreateFolderInput, FolderFilter, FolderMetaPatch, FolderRefPatch, FolderSummary, StoreError,
    is_valid_resource_id, now_unix_ms,
};
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use canvas_schema::{BoardId, FolderId};
use serde::{Deserialize, Deserializer, Serialize};
pub use snapshot::{get_guest_snapshot_handler, get_owner_snapshot_handler};
use std::sync::Arc;

const DEFAULT_BOARD_TITLE: &str = "Untitled Board";
const DEFAULT_SEARCH_LIMIT: usize = 20;
const MAX_SEARCH_LIMIT: usize = 100;

/// Standard JSON error payload matching `ShareErrorBody`.
#[derive(Debug, Serialize)]
pub struct ApiErrorBody {
    pub error: String,
}

pub(crate) type ApiError = (StatusCode, Json<ApiErrorBody>);

/// Three-state nullable string field for JSON `PATCH` bodies (`omitted`, `null`, or `"id"`).
#[derive(Debug, Clone, Default)]
pub enum NullableStringPatch {
    #[default]
    Omitted,
    Null,
    Value(String),
}

#[derive(Debug, Deserialize)]
pub struct ListBoardsQuery {
    pub folder_id: Option<String>,
    pub tag: Option<String>,
    #[serde(default)]
    pub include_archived: bool,
}

#[derive(Debug, Serialize)]
pub struct BoardsResponse {
    pub boards: Vec<BoardSummary>,
}

#[derive(Debug, Serialize)]
pub struct BoardResponse {
    pub board: BoardSummary,
}

#[derive(Debug, Deserialize)]
pub struct CreateBoardRequest {
    pub id: Option<String>,
    pub title: Option<String>,
    pub parent_folder_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateBoardRequest {
    pub title: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable_string_patch")]
    pub parent_folder_id: NullableStringPatch,
    pub tags: Option<Vec<String>>,
    pub archived: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct DeleteResponse {
    pub ok: bool,
    pub deleted_id: String,
}

#[derive(Debug, Serialize)]
pub struct FoldersResponse {
    pub folders: Vec<FolderSummary>,
}

#[derive(Debug, Serialize)]
pub struct FolderResponse {
    pub folder: FolderSummary,
}

#[derive(Debug, Deserialize)]
pub struct CreateFolderRequest {
    pub id: Option<String>,
    pub name: String,
    pub parent_folder_id: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateFolderRequest {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable_string_patch")]
    pub parent_folder_id: NullableStringPatch,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
    pub limit: Option<usize>,
    #[serde(default)]
    pub include_archived: bool,
    pub folder_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchResponse {
    pub query: String,
    pub results: Vec<BoardSearchHit>,
}

fn deserialize_nullable_string_patch<'de, D>(
    deserializer: D,
) -> Result<NullableStringPatch, D::Error>
where
    D: Deserializer<'de>,
{
    match Option::<String>::deserialize(deserializer)? {
        None => Ok(NullableStringPatch::Null),
        Some(val) => Ok(NullableStringPatch::Value(val)),
    }
}

pub(crate) fn api_err(status: StatusCode, msg: impl Into<String>) -> ApiError {
    (status, Json(ApiErrorBody { error: msg.into() }))
}

fn map_store_error(err: StoreError) -> ApiError {
    match err {
        StoreError::NotFound(msg) => api_err(StatusCode::NOT_FOUND, msg),
        StoreError::Conflict(msg) => api_err(StatusCode::CONFLICT, msg),
        StoreError::Invalid(msg) => api_err(StatusCode::BAD_REQUEST, msg),
        StoreError::Internal(msg) => api_err(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

fn require_valid_id(id: &str, label: &str) -> Result<(), ApiError> {
    if !is_valid_resource_id(id) {
        return Err(api_err(StatusCode::BAD_REQUEST, format!("invalid {label}")));
    }
    Ok(())
}

fn generate_resource_id(prefix: &str) -> Result<String, ApiError> {
    let mut bytes = [0_u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("rng failed: {e}"),
        )
    })?;
    Ok(format!("{prefix}_{}", crate::encode_hex_lower(&bytes)))
}

fn parse_optional_id_or_generate(
    raw: Option<String>,
    prefix: &str,
    label: &str,
) -> Result<String, ApiError> {
    match raw {
        Some(val) => {
            let trimmed = val.trim();
            require_valid_id(trimmed, label)?;
            Ok(trimmed.to_owned())
        }
        None => generate_resource_id(prefix),
    }
}

fn parse_optional_parent_folder(raw: Option<&str>) -> Result<Option<FolderId>, ApiError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    require_valid_id(trimmed, "parent_folder_id")?;
    Ok(Some(FolderId(trimmed.to_owned())))
}

fn parse_patch_parent_folder(raw: NullableStringPatch) -> Result<FolderRefPatch, ApiError> {
    match raw {
        NullableStringPatch::Omitted => Ok(FolderRefPatch::Unchanged),
        NullableStringPatch::Null => Ok(FolderRefPatch::Clear),
        NullableStringPatch::Value(val) => {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                return Ok(FolderRefPatch::Clear);
            }
            require_valid_id(trimmed, "parent_folder_id")?;
            Ok(FolderRefPatch::Set(FolderId(trimmed.to_owned())))
        }
    }
}

fn parse_folder_filter(raw: Option<&str>) -> Result<FolderFilter, ApiError> {
    let Some(val) = raw else {
        return Ok(FolderFilter::All);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() || trimmed == "__root__" {
        return Ok(FolderFilter::RootOnly);
    }
    require_valid_id(trimmed, "folder_id")?;
    Ok(FolderFilter::InFolder(FolderId(trimmed.to_owned())))
}

/// `GET /api/boards?folder_id=&tag=&include_archived=false`
///
/// # Errors
/// Returns `400` if `folder_id` filter is invalid.
pub async fn list_boards_handler(
    Query(query): Query<ListBoardsQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<BoardsResponse>, ApiError> {
    let folder_id = parse_folder_filter(query.folder_id.as_deref())?;
    let filter = BoardListFilter {
        folder_id,
        tag: query.tag,
        include_archived: query.include_archived,
    };
    let boards = state.hub.list_boards(&filter).await;
    Ok(Json(BoardsResponse { boards }))
}

impl CreateBoardRequest {
    pub(crate) fn into_input(
        self,
        default_empty_title: bool,
    ) -> Result<CreateBoardInput, ApiError> {
        let id = parse_optional_id_or_generate(self.id, "brd", "board id")?;
        let title = if default_empty_title {
            self.title
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DEFAULT_BOARD_TITLE.to_owned())
        } else {
            self.title.unwrap_or_else(|| DEFAULT_BOARD_TITLE.to_owned())
        };
        let parent_folder_id = parse_optional_parent_folder(self.parent_folder_id.as_deref())?;
        Ok(CreateBoardInput {
            board_id: BoardId(id),
            title,
            parent_folder_id,
            tags: self.tags,
        })
    }
}

/// `POST /api/boards`
///
/// # Errors
/// Returns `400` on invalid input, `404` on missing parent folder, or `409` on duplicate ID.
pub async fn create_board_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateBoardRequest>,
) -> Result<(StatusCode, Json<BoardResponse>), ApiError> {
    let input = req.into_input(false)?;
    let board = state
        .hub
        .create_board(&input)
        .await
        .map_err(map_store_error)?;
    Ok((StatusCode::CREATED, Json(BoardResponse { board })))
}

/// `GET /api/boards/{id}`
///
/// # Errors
/// Returns `400` on invalid board ID or `404` if not found.
pub async fn get_board_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<BoardResponse>, ApiError> {
    require_valid_id(&id, "board id")?;
    let board = state
        .hub
        .get_board(&BoardId(id))
        .await
        .map_err(map_store_error)?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "board not found"))?;
    Ok(Json(BoardResponse { board }))
}

/// `PATCH /api/boards/{id}`
///
/// # Errors
/// Returns `400` on invalid input or `404` if the board or parent folder is missing.
pub async fn update_board_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpdateBoardRequest>,
) -> Result<Json<BoardResponse>, ApiError> {
    require_valid_id(&id, "board id")?;
    let patch = BoardMetaPatch {
        title: req.title,
        parent_folder_id: parse_patch_parent_folder(req.parent_folder_id)?,
        tags: req.tags,
        archived: req.archived,
    };
    let board = state
        .hub
        .update_board(&BoardId(id), &patch)
        .await
        .map_err(map_store_error)?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "board not found"))?;
    Ok(Json(BoardResponse { board }))
}

/// `DELETE /api/boards/{id}`
///
/// # Errors
/// Returns `400` on invalid board ID, `404` if missing, or `500` on storage failure.
pub async fn delete_board_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<DeleteResponse>, ApiError> {
    require_valid_id(&id, "board id")?;
    let hashes = state.store.list_active_board_token_hashes(&id);
    let deleted = state
        .hub
        .delete_board(&BoardId(id.clone()))
        .await
        .map_err(map_store_error)?;
    if !deleted {
        return Err(api_err(StatusCode::NOT_FOUND, "board not found"));
    }
    crate::share_kv::sync_deleted_board_kv(&state.http_client, &state.config.share, &id, &hashes)
        .await;
    Ok(Json(DeleteResponse {
        ok: true,
        deleted_id: id,
    }))
}

#[derive(Debug, Deserialize)]
pub struct UndoAgentTurnRequest {
    pub agent_turn: String,
}

#[derive(Debug, Serialize)]
pub struct UndoAgentTurnResponse {
    pub board_id: String,
    pub agent_turn: String,
    pub server_seq: u64,
}

/// `POST /api/boards/{id}/undo-agent-turn` (owner-only 1-click undo of an AI agent turn).
///
/// # Errors
/// Returns `400` on invalid input, `404` if the board or turn is missing.
pub async fn undo_agent_turn_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<UndoAgentTurnRequest>,
) -> Result<Json<UndoAgentTurnResponse>, ApiError> {
    require_valid_id(&id, "board id")?;
    let turn_raw = req.agent_turn.trim();
    if turn_raw.is_empty() || turn_raw.len() > 160 {
        return Err(api_err(StatusCode::BAD_REQUEST, "invalid agent_turn"));
    }
    let board_id = BoardId(id.clone());
    if !state.store.board_exists(&board_id) {
        return Err(api_err(StatusCode::NOT_FOUND, "board not found"));
    }
    let turn = canvas_schema::AgentTurnId(turn_raw.to_owned());
    let server_seq = state
        .hub
        .undo_agent_turn(&board_id, &turn)
        .await
        .map_err(|msg| api_err(StatusCode::NOT_FOUND, msg))?;
    Ok(Json(UndoAgentTurnResponse {
        board_id: id,
        agent_turn: turn_raw.to_owned(),
        server_seq,
    }))
}

/// `GET /api/folders`
pub async fn list_folders_handler(State(state): State<Arc<AppState>>) -> Json<FoldersResponse> {
    let folders = state.store.list_folders();
    Json(FoldersResponse { folders })
}

/// `POST /api/folders`
///
/// # Errors
/// Returns `400` on invalid input, `404` on missing parent folder, or `409` on duplicate ID.
pub async fn create_folder_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateFolderRequest>,
) -> Result<(StatusCode, Json<FolderResponse>), ApiError> {
    let id = parse_optional_id_or_generate(req.id, "fld", "folder id")?;
    let parent_folder_id = parse_optional_parent_folder(req.parent_folder_id.as_deref())?;
    let input = CreateFolderInput {
        folder_id: FolderId(id),
        name: req.name,
        parent_folder_id,
        sort_order: req.sort_order,
    };
    let folder = state
        .store
        .create_folder(&input, now_unix_ms())
        .map_err(map_store_error)?;
    Ok((StatusCode::CREATED, Json(FolderResponse { folder })))
}

/// `PATCH /api/folders/{id}`
///
/// # Errors
/// Returns `400` on invalid input or folder cycle, or `404` if missing.
pub async fn update_folder_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpdateFolderRequest>,
) -> Result<Json<FolderResponse>, ApiError> {
    require_valid_id(&id, "folder id")?;
    let patch = FolderMetaPatch {
        name: req.name,
        parent_folder_id: parse_patch_parent_folder(req.parent_folder_id)?,
        sort_order: req.sort_order,
    };
    let folder = state
        .store
        .update_folder_meta(&FolderId(id), &patch, now_unix_ms())
        .map_err(map_store_error)?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "folder not found"))?;
    Ok(Json(FolderResponse { folder }))
}

/// `DELETE /api/folders/{id}`
///
/// # Errors
/// Returns `400` on invalid folder ID or `404` if missing.
pub async fn delete_folder_handler(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<DeleteResponse>, ApiError> {
    require_valid_id(&id, "folder id")?;
    let deleted = state
        .store
        .delete_folder(&FolderId(id.clone()), now_unix_ms())
        .map_err(map_store_error)?;
    if !deleted {
        return Err(api_err(StatusCode::NOT_FOUND, "folder not found"));
    }
    Ok(Json(DeleteResponse {
        ok: true,
        deleted_id: id,
    }))
}

/// `GET /api/search?q=...&limit=...&include_archived=...&folder_id=...`
///
/// # Errors
/// Returns `400` on invalid `folder_id` or `500` on `SQLite` `FTS5` error.
pub async fn search_handler(
    Query(query): Query<SearchQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<SearchResponse>, ApiError> {
    let folder_filter = parse_folder_filter(query.folder_id.as_deref())?;
    let limit = query
        .limit
        .unwrap_or(DEFAULT_SEARCH_LIMIT)
        .clamp(1, MAX_SEARCH_LIMIT);
    let results = state
        .store
        .search_boards(&query.q, query.include_archived, &folder_filter, limit)
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(SearchResponse {
        query: query.q,
        results,
    }))
}
