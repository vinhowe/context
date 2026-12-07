#[path = "blobs_guest.rs"]
mod guest;
#[path = "blobs_storage.rs"]
mod storage;

#[cfg(test)]
#[path = "blobs_gc_tests.rs"]
mod gc_tests;
#[cfg(test)]
#[path = "blobs_test_support.rs"]
mod test_support;
#[cfg(test)]
#[path = "blobs_tests.rs"]
mod tests;

use crate::AppState;
use crate::api::{ApiError, api_err};
use crate::share::now_unix_secs;
use crate::store::normalize_sha256;
use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::{Path, State};
use axum::http::header::{self, HeaderName};
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use canvas_schema::BoardId;
pub use guest::validate_guest_blob_headers;
use serde::Serialize;
use std::io::ErrorKind;
use std::sync::Arc;
use storage::{TempFileGuard, commit_blob_to_store, create_temp_blob_file, stream_and_hash_body};
pub use storage::{blob_disk_path, run_blob_gc_once};
use tokio::io::AsyncReadExt;

pub const MAX_BLOB_BYTES: usize = 25 * 1024 * 1024;
pub const DEFAULT_BLOB_GC_GRACE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const BLOB_CACHE_CONTROL_OWNER: &str = "public, max-age=31536000, immutable";
pub const BLOB_CACHE_CONTROL_GUEST: &str = "private, no-store";

const STREAM_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Debug, Serialize)]
pub struct UploadBlobResponse {
    pub sha256: String,
    pub mime: String,
    pub byte_len: usize,
}

struct FileStreamState {
    file: tokio::fs::File,
    buf: Vec<u8>,
}

fn check_content_length_cap(headers: &HeaderMap) -> Result<(), ApiError> {
    let Some(raw) = headers.get(header::CONTENT_LENGTH) else {
        return Ok(());
    };
    let Ok(text) = raw.to_str() else {
        return Err(api_err(StatusCode::BAD_REQUEST, "invalid content-length"));
    };
    let Ok(len) = text.trim().parse::<u64>() else {
        return Err(api_err(StatusCode::BAD_REQUEST, "invalid content-length"));
    };
    if len > u64::try_from(MAX_BLOB_BYTES).unwrap_or(u64::MAX) {
        return Err(api_err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "blob exceeds 25 MiB cap",
        ));
    }
    Ok(())
}

/// Verify magic bytes of an in-memory payload, hash it, and commit it to the blob store.
///
/// # Errors
/// Returns an error message on unsupported media format or local I/O failure.
pub(crate) async fn store_verified_bytes(
    state: &AppState,
    bytes: &[u8],
) -> Result<(String, &'static str), String> {
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;

    if bytes.is_empty() || bytes.len() > MAX_BLOB_BYTES {
        return Err("invalid blob size".to_owned());
    }
    let mime = canvas_schema::detect_media_mime(bytes)
        .ok_or_else(|| "unsupported media format".to_owned())?;
    let (temp_path, mut file) = create_temp_blob_file(&state.config.data_dir)
        .await
        .map_err(|(_, body)| body.0.error)?;
    let mut guard = TempFileGuard::new(temp_path.clone());
    file.write_all(bytes)
        .await
        .map_err(|e| format!("write blob: {e}"))?;
    file.flush().await.map_err(|e| format!("flush blob: {e}"))?;
    file.sync_all()
        .await
        .map_err(|e| format!("sync blob: {e}"))?;
    drop(file);
    let sha256 = crate::encode_hex_lower(&Sha256::digest(bytes));
    let verified = storage::VerifiedBlob {
        sha256: sha256.clone(),
        mime,
        byte_len: bytes.len(),
    };
    commit_blob_to_store(state, &temp_path, &mut guard, &verified)
        .await
        .map_err(|(_, body)| body.0.error)?;
    Ok((sha256, mime))
}

/// Owner-only `POST /api/blobs`: validates magic bytes, enforces 25 MiB cap, deduplicates by `sha256`.
///
/// # Errors
/// Returns `400` on invalid media/empty payload, `413` above 25 MiB, or `500` on I/O/`SQLite` failure.
pub async fn upload_blob_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    body: Body,
) -> Result<Json<UploadBlobResponse>, ApiError> {
    check_content_length_cap(&headers)?;
    let (temp_path, mut file) = create_temp_blob_file(&state.config.data_dir).await?;
    let mut guard = TempFileGuard::new(temp_path.clone());
    let verified = match stream_and_hash_body(body, &mut file).await {
        Ok(v) => v,
        Err(err) => {
            drop(file);
            let _ = tokio::fs::remove_file(&temp_path).await;
            guard.disarm();
            return Err(err);
        }
    };
    drop(file);
    commit_blob_to_store(&state, &temp_path, &mut guard, &verified).await?;
    Ok(Json(UploadBlobResponse {
        sha256: verified.sha256,
        mime: verified.mime.to_owned(),
        byte_len: verified.byte_len,
    }))
}

async fn serve_blob_response(
    state: &AppState,
    sha256: &str,
    is_head: bool,
    cache_control: &'static str,
) -> Result<Response, ApiError> {
    let record = state
        .store
        .get_blob(sha256)
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?
        .ok_or_else(|| api_err(StatusCode::NOT_FOUND, "blob not found"))?;
    let path = blob_disk_path(&state.config.data_dir, sha256)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "invalid sha256 hash"))?;
    let meta = tokio::fs::metadata(&path).await.map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            api_err(StatusCode::NOT_FOUND, "blob not found")
        } else {
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("stat blob file: {e}"),
            )
        }
    })?;
    let body = if is_head {
        Body::empty()
    } else {
        let file = tokio::fs::File::open(&path).await.map_err(|e| {
            if e.kind() == ErrorKind::NotFound {
                api_err(StatusCode::NOT_FOUND, "blob not found")
            } else {
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("open blob file: {e}"),
                )
            }
        })?;
        let stream = futures_util::stream::try_unfold(
            FileStreamState {
                file,
                buf: vec![0_u8; STREAM_CHUNK_BYTES],
            },
            |mut st| async move {
                let n = st.file.read(&mut st.buf).await?;
                if n == 0 {
                    return Ok::<_, std::io::Error>(None);
                }
                let chunk = Bytes::copy_from_slice(st.buf.get(..n).unwrap_or_default());
                Ok(Some((chunk, st)))
            },
        );
        Body::from_stream(stream)
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, record.mime)
        .header(header::CONTENT_LENGTH, meta.len())
        .header(header::CACHE_CONTROL, cache_control)
        .header(HeaderName::from_static("x-content-type-options"), "nosniff")
        .body(body)
        .map_err(|e| {
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("build response: {e}"),
            )
        })
}

/// Owner `GET` / `HEAD /api/blobs/{hash}`.
///
/// # Errors
/// Returns `400` on invalid hash, `404` if missing, or `500` on I/O/`SQLite` failure.
pub async fn get_owner_blob_handler(
    method: Method,
    Path(hash): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Response, ApiError> {
    let sha256 = normalize_sha256(&hash)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "invalid sha256 hash"))?;
    serve_blob_response(
        &state,
        &sha256,
        method == Method::HEAD,
        BLOB_CACHE_CONTROL_OWNER,
    )
    .await
}

/// Guest read-only `GET` / `HEAD /api/blobs/{hash}` failing closed on unreferenced or cross-board blobs.
///
/// # Errors
/// Returns `400` on invalid hash/board ID, `401`/`403` on auth/reference denial, `404` if board or blob is missing.
pub async fn get_guest_blob_handler(
    method: Method,
    Path(hash): Path<String>,
    uri: Uri,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Result<Response, ApiError> {
    let sha256 = normalize_sha256(&hash)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "invalid sha256 hash"))?;
    let board_id = validate_guest_blob_headers(
        &headers,
        uri.query(),
        state.config.origin_secret.as_deref(),
        now_unix_secs(),
        |jti| state.store.is_share_revoked(jti),
    )
    .map_err(|status| api_err(status, status.canonical_reason().unwrap_or("forbidden")))?;
    let board = BoardId(board_id);
    if state.hub.is_deleted(&board).await || !state.store.board_exists(&board) {
        return Err(api_err(StatusCode::NOT_FOUND, "board not found"));
    }
    let referenced = state
        .store
        .board_references_blob(&board.0, &sha256)
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if !referenced {
        return Err(api_err(
            StatusCode::FORBIDDEN,
            "blob not referenced by board",
        ));
    }
    serve_blob_response(
        &state,
        &sha256,
        method == Method::HEAD,
        BLOB_CACHE_CONTROL_GUEST,
    )
    .await
}
