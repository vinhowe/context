//! HTTP board snapshot hydration (`GET /api/snapshot/{id}`) with `ETag`/`304` and `CANV1` binary negotiation.

use crate::AppState;
use crate::api::{ApiError, api_err};
use crate::share::now_unix_secs;
use crate::store::is_valid_resource_id;
use crate::ws::validate_guest_headers;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use canvas_schema::BoardId;
use canvas_sync::{SNAPSHOT_BIN_MIME, encode_snapshot_bin};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Deserialize, Default)]
pub struct SnapshotQuery {
    pub format: Option<String>,
}

fn wants_binary_snapshot(headers: &HeaderMap, query: &SnapshotQuery) -> bool {
    if let Some(fmt) = query.format.as_deref() {
        return fmt.eq_ignore_ascii_case("bin") || fmt.eq_ignore_ascii_case("canv1");
    }
    headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|accept| {
            accept.contains(SNAPSHOT_BIN_MIME) || accept.contains("application/octet-stream")
        })
}

fn etag_matches(headers: &HeaderMap, expected_etag: &str) -> bool {
    let Some(raw) = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    raw.split(',').any(|token| {
        let trimmed = token.trim();
        let unweak = trimmed.strip_prefix("W/").unwrap_or(trimmed).trim();
        unweak == expected_etag || unweak == "*"
    })
}

fn attach_snapshot_headers(
    resp: &mut Response,
    etag: &str,
    server_seq: u64,
    content_type: Option<&'static str>,
) {
    let hdrs = resp.headers_mut();
    if let Ok(val) = HeaderValue::from_str(etag) {
        hdrs.insert(header::ETAG, val);
    }
    if let Ok(val) = HeaderValue::from_str(&server_seq.to_string()) {
        hdrs.insert(header::HeaderName::from_static("x-canvas-server-seq"), val);
    }
    hdrs.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    hdrs.insert(header::VARY, HeaderValue::from_static("Accept"));
    if let Some(ct) = content_type {
        hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
    }
}

async fn serve_board_snapshot(
    state: &Arc<AppState>,
    board: &BoardId,
    headers: &HeaderMap,
    query: &SnapshotQuery,
) -> Result<Response, ApiError> {
    let room = state.hub.room(board).await;
    let (server_seq, snapshot_msg) = {
        let guard = room.state.lock().await;
        let seq = guard.server_seq;
        let etag = format!("\"seq-{seq}\"");
        if etag_matches(headers, &etag) {
            let mut resp = StatusCode::NOT_MODIFIED.into_response();
            attach_snapshot_headers(&mut resp, &etag, seq, None);
            return Ok(resp);
        }
        (seq, guard.snapshot_msg())
    };
    let etag = format!("\"seq-{server_seq}\"");
    if wants_binary_snapshot(headers, query) {
        let bin = encode_snapshot_bin(&snapshot_msg)
            .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let mut resp = (StatusCode::OK, bin).into_response();
        attach_snapshot_headers(&mut resp, &etag, server_seq, Some(SNAPSHOT_BIN_MIME));
        Ok(resp)
    } else {
        let json = serde_json::to_vec(&snapshot_msg)
            .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let mut resp = (StatusCode::OK, json).into_response();
        attach_snapshot_headers(&mut resp, &etag, server_seq, Some("application/json"));
        Ok(resp)
    }
}

/// `GET /api/snapshot/{id}` — owner HTTP snapshot hydration with `ETag`/`304` and `CANV1` binary negotiation.
///
/// # Errors
/// Returns `400` on invalid board id, `404` on deleted board, or `500` on encoding failure.
pub async fn get_owner_snapshot_handler(
    Path(board_id): Path<String>,
    Query(query): Query<SnapshotQuery>,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Result<Response, ApiError> {
    if !is_valid_resource_id(&board_id) {
        return Err(api_err(StatusCode::BAD_REQUEST, "invalid board_id"));
    }
    let board = BoardId(board_id);
    if state.hub.is_deleted(&board).await {
        return Err(api_err(StatusCode::NOT_FOUND, "board deleted"));
    }
    serve_board_snapshot(&state, &board, &headers, &query).await
}

/// `GET /api/snapshot/{id}` on the guest loopback port — strictly scoped to verified share claims.
///
/// # Errors
/// Returns `401`/`403` on missing or mismatched guest auth, `404` on missing/deleted board, or `500`.
pub async fn get_guest_snapshot_handler(
    Path(board_id): Path<String>,
    Query(query): Query<SnapshotQuery>,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Result<Response, ApiError> {
    validate_guest_headers(
        &headers,
        &board_id,
        state.config.origin_secret.as_deref(),
        now_unix_secs(),
        |jti| state.store.is_share_revoked(jti),
    )
    .map_err(|status| api_err(status, status.canonical_reason().unwrap_or("forbidden")))?;
    let board = BoardId(board_id);
    if state.hub.is_deleted(&board).await || !state.store.board_exists(&board) {
        return Err(api_err(StatusCode::NOT_FOUND, "board not found"));
    }
    serve_board_snapshot(&state, &board, &headers, &query).await
}
