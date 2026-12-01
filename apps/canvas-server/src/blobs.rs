use crate::AppState;
use crate::api::ApiErrorBody;
use crate::share::{MIN_SECRET_LEN, ShareRole, constant_time_eq, is_valid_board_id, now_unix_secs};
use crate::store::{BoardStore, normalize_sha256, now_unix_ms};
use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::{Path, State};
use axum::http::header::{self, HeaderName};
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use canvas_schema::BoardId;
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::io::ErrorKind;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const MAX_BLOB_BYTES: usize = 25 * 1024 * 1024;
pub const DEFAULT_BLOB_GC_GRACE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const BLOB_CACHE_CONTROL_OWNER: &str = "public, max-age=31536000, immutable";
pub const BLOB_CACHE_CONTROL_GUEST: &str = "private, no-store";

const STREAM_CHUNK_BYTES: usize = 64 * 1024;

static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

pub type ApiError = (StatusCode, Json<ApiErrorBody>);

#[derive(Debug, Serialize)]
pub struct UploadBlobResponse {
    pub sha256: String,
    pub mime: String,
    pub byte_len: usize,
}

struct VerifiedBlob {
    sha256: String,
    mime: &'static str,
    byte_len: usize,
}

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

struct FileStreamState {
    file: tokio::fs::File,
    buf: Vec<u8>,
}

fn api_err(status: StatusCode, msg: impl Into<String>) -> ApiError {
    (status, Json(ApiErrorBody { error: msg.into() }))
}

fn is_avif_ftyp(header: &[u8]) -> bool {
    if header.len() < 12 || &header[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
    if box_size < 12 {
        return false;
    }
    let major = &header[8..12];
    if major == b"avif" || major == b"avis" {
        return true;
    }
    let end = box_size.min(header.len());
    let mut off = 16;
    while off + 4 <= end {
        let brand = &header[off..off + 4];
        if brand == b"avif" || brand == b"avis" {
            return true;
        }
        off += 4;
    }
    false
}

/// Detect supported media MIME type strictly from leading magic bytes.
#[must_use]
pub fn detect_media_mime(header: &[u8]) -> Option<&'static str> {
    match header {
        [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        [b'%', b'P', b'D', b'F', b'-', ..] => Some("application/pdf"),
        _ if is_avif_ftyp(header) => Some("image/avif"),
        _ => None,
    }
}

/// Resolve the sharded disk path `<data_dir>/blobs/<sha[0..2]>/<sha>` for a valid 64-hex digest.
#[must_use]
pub fn blob_disk_path(data_dir: &StdPath, sha256: &str) -> Option<PathBuf> {
    let norm = normalize_sha256(sha256)?;
    let prefix = norm.get(..2)?;
    Some(data_dir.join("blobs").join(prefix).join(&norm))
}

fn format_sha256_hex(digest: &[u8]) -> String {
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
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

async fn create_temp_blob_file(data_dir: &StdPath) -> Result<(PathBuf, tokio::fs::File), ApiError> {
    let blobs_dir = data_dir.join("blobs");
    tokio::fs::create_dir_all(&blobs_dir).await.map_err(|e| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("mkdir blobs: {e}"),
        )
    })?;
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_path = blobs_dir.join(format!(".tmp-{}-{seq}.part", std::process::id()));
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .await
        .map_err(|e| {
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("create temp blob: {e}"),
            )
        })?;
    Ok((temp_path, file))
}

fn push_header_bytes(header_buf: &mut [u8; 64], header_len: &mut usize, chunk: &[u8]) -> bool {
    if *header_len >= header_buf.len() {
        return true;
    }
    for &byte in chunk.iter().take(header_buf.len() - *header_len) {
        if let Some(slot) = header_buf.get_mut(*header_len) {
            *slot = byte;
            *header_len += 1;
        }
    }
    if *header_len == header_buf.len() {
        return detect_media_mime(header_buf).is_some();
    }
    true
}

async fn stream_and_hash_body(
    body: Body,
    file: &mut tokio::fs::File,
) -> Result<VerifiedBlob, ApiError> {
    let mut stream = body.into_data_stream();
    let mut hasher = Sha256::new();
    let mut header_buf = [0_u8; 64];
    let mut header_len = 0_usize;
    let mut total_len = 0_usize;

    while let Some(next) = stream.next().await {
        let chunk = next.map_err(|e| {
            api_err(
                StatusCode::BAD_REQUEST,
                format!("failed reading upload stream: {e}"),
            )
        })?;
        if chunk.is_empty() {
            continue;
        }
        total_len = total_len
            .checked_add(chunk.len())
            .filter(|&n| n <= MAX_BLOB_BYTES)
            .ok_or_else(|| api_err(StatusCode::PAYLOAD_TOO_LARGE, "blob exceeds 25 MiB cap"))?;
        if !push_header_bytes(&mut header_buf, &mut header_len, &chunk) {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                "unsupported media format (expected png, jpeg, webp, or pdf)",
            ));
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| {
            api_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("write temp blob: {e}"),
            )
        })?;
    }

    if total_len == 0 {
        return Err(api_err(StatusCode::BAD_REQUEST, "empty blob payload"));
    }
    let header_slice = header_buf.get(..header_len).unwrap_or_default();
    let mime = detect_media_mime(header_slice).ok_or_else(|| {
        api_err(
            StatusCode::BAD_REQUEST,
            "unsupported media format (expected png, jpeg, webp, or pdf)",
        )
    })?;
    file.flush().await.map_err(|e| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("flush blob: {e}"),
        )
    })?;
    file.sync_all()
        .await
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("sync blob: {e}")))?;
    let digest = hasher.finalize();
    Ok(VerifiedBlob {
        sha256: format_sha256_hex(&digest),
        mime,
        byte_len: total_len,
    })
}

async fn commit_blob_to_store(
    state: &AppState,
    temp_path: &StdPath,
    guard: &mut TempFileGuard,
    blob: &VerifiedBlob,
) -> Result<(), ApiError> {
    let target_path = blob_disk_path(&state.config.data_dir, &blob.sha256).ok_or_else(|| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "invalid computed blob hash",
        )
    })?;
    let Some(parent) = target_path.parent() else {
        return Err(api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "missing blob shard dir",
        ));
    };
    let _io_guard = state.blob_io_lock.lock().await;
    tokio::fs::create_dir_all(parent).await.map_err(|e| {
        api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("create shard dir: {e}"),
        )
    })?;
    if tokio::fs::try_exists(&target_path).await.unwrap_or(false) {
        let _ = tokio::fs::remove_file(temp_path).await;
    } else {
        tokio::fs::rename(temp_path, &target_path)
            .await
            .map_err(|e| {
                api_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("persist blob file: {e}"),
                )
            })?;
    }
    guard.disarm();
    let byte_len_u64 = u64::try_from(blob.byte_len).unwrap_or(u64::MAX);
    state
        .store
        .upsert_blob(&blob.sha256, blob.mime, byte_len_u64, now_unix_ms())
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(())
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

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
}

fn parse_optional_single_board_query(raw_query: Option<&str>) -> Result<Option<&str>, StatusCode> {
    let Some(query) = raw_query else {
        return Ok(None);
    };
    let mut found: Option<&str> = None;
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, val) = pair.split_once('=').unwrap_or((pair, ""));
        if key == "board" {
            if found.is_some() || !is_valid_board_id(val) {
                return Err(StatusCode::FORBIDDEN);
            }
            found = Some(val);
        }
    }
    Ok(found)
}

fn validate_optional_share_headers(
    headers: &HeaderMap,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<(), StatusCode> {
    if headers.contains_key("x-canvas-role")
        && header_str(headers, "x-canvas-role")
            .and_then(ShareRole::parse)
            .is_none()
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if headers.contains_key("x-canvas-share-exp") {
        let exp: u64 = header_str(headers, "x-canvas-share-exp")
            .and_then(|s| s.parse().ok())
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if exp <= now_secs {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }
    if headers.contains_key("x-canvas-share-jti") {
        let jti = header_str(headers, "x-canvas-share-jti")
            .filter(|s| !s.is_empty() && s.len() <= 64 && is_valid_board_id(s))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if is_revoked(jti) {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    Ok(())
}

/// Validate Layer-4 guest headers (plus optional `?board=` query) for read-only blob access.
///
/// # Errors
/// Returns `503` if origin secret is unconfigured, `401` on invalid secret/expired token,
/// `400` on invalid board ID, or `403` on missing/mismatched/revoked guest headers.
pub fn validate_guest_blob_headers(
    headers: &HeaderMap,
    raw_query: Option<&str>,
    expected_secret: Option<&str>,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<String, StatusCode> {
    let Some(secret) = expected_secret.filter(|s| s.len() >= MIN_SECRET_LEN) else {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    };
    let provided_secret =
        header_str(headers, "x-canvas-origin-secret").ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(provided_secret.as_bytes(), secret.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if header_str(headers, "x-canvas-guest") != Some("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    let board_id = header_str(headers, "x-canvas-board-id").ok_or(StatusCode::FORBIDDEN)?;
    if !is_valid_board_id(board_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some(query_board) = parse_optional_single_board_query(raw_query)?
        && query_board != board_id
    {
        return Err(StatusCode::FORBIDDEN);
    }
    validate_optional_share_headers(headers, now_secs, is_revoked)?;
    Ok(board_id.to_owned())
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

/// Purge expired unreferenced blobs from `SQLite` and disk under `blob_io_lock`.
///
/// # Errors
/// Returns an error string if `SQLite` queries or file removal fail.
pub async fn run_blob_gc_once(
    store: &BoardStore,
    data_dir: &StdPath,
    blob_io_lock: &tokio::sync::Mutex<()>,
    grace_ms: u64,
    now_ms: u64,
) -> Result<usize, String> {
    let cutoff_ms = now_ms.saturating_sub(grace_ms);
    let candidates = store.list_expired_unreferenced_blobs(cutoff_ms)?;
    let mut purged = 0_usize;
    for sha in candidates {
        let _io_guard = blob_io_lock.lock().await;
        if store.delete_blob_if_expired(&sha, cutoff_ms)? {
            if let Some(path) = blob_disk_path(data_dir, &sha) {
                match tokio::fs::remove_file(&path).await {
                    Ok(()) => {}
                    Err(e) if e.kind() == ErrorKind::NotFound => {}
                    Err(e) => return Err(format!("remove expired blob {sha}: {e}")),
                }
                if let Some(parent) = path.parent() {
                    let _ = tokio::fs::remove_dir(parent).await;
                }
            }
            purged += 1;
        }
    }
    Ok(purged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::BoardHub;
    use crate::share::ShareConfig;
    use crate::tailscale::TailscaleResolver;
    use crate::{AppEnv, ServerConfig, build_guest_router, build_router};
    use canvas_math::Rect;
    use canvas_schema::{AgentTurnId, BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
    use std::collections::BTreeMap;
    use std::net::SocketAddr;

    struct TestDirGuard(PathBuf);

    impl TestDirGuard {
        fn new(label: &str) -> Self {
            static DIR_SEQ: AtomicU64 = AtomicU64::new(1);
            let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../target/test-tmp")
                .join(format!(
                    "canvas-server-{label}-{}-{seq}",
                    std::process::id()
                ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn make_disk_state(data_dir: &StdPath, grace_ms: u64) -> Arc<AppState> {
        let db_path = data_dir.join("canvas.sqlite");
        let store = Arc::new(BoardStore::open(&db_path).unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
                data_dir: data_dir.to_path_buf(),
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    active_kid: "k1".to_owned(),
                    signing_key_b64: None,
                    kv_account_id: None,
                    kv_namespace_id: None,
                    kv_api_token: None,
                },
                blob_gc_grace_ms: grace_ms,
            },
            default_board_id: BoardId("home".to_owned()),
            store,
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        })
    }

    async fn spawn_test_router(router: axum::Router) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        (addr, handle)
    }

    async fn post_blob_json(
        client: &reqwest::Client,
        url: &str,
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = client.post(url).body(body);
        if let Some(ct) = content_type {
            req = req.header("content-type", ct);
        }
        let resp = req.send().await.unwrap();
        let status = resp.status();
        let bytes = resp.bytes().await.unwrap();
        let val = serde_json::from_slice(&bytes).unwrap();
        (status, val)
    }

    fn sample_png_bytes() -> Vec<u8> {
        let mut bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        bytes.extend_from_slice(b"IHDR-dummy-png-payload");
        bytes
    }

    fn sample_media_node(id: &str, sha256: &str, is_pdf: bool) -> Node {
        let source = if is_pdf {
            MediaSource::PdfPage {
                blob: BlobHash(sha256.to_owned()),
                page_index: 2,
            }
        } else {
            MediaSource::Image {
                blob: BlobHash(sha256.to_owned()),
                mime: "image/png".to_owned(),
            }
        };
        Node {
            id: NodeId(id.to_owned()),
            parent: None,
            bounds: Rect::new(10.0, 20.0, 400.0, 300.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Media {
                source,
                is_locked: false,
            },
            extra: BTreeMap::new(),
        }
    }

    fn has_temp_part_files(data_dir: &StdPath) -> bool {
        let blobs_dir = data_dir.join("blobs");
        let Ok(entries) = std::fs::read_dir(blobs_dir) else {
            return false;
        };
        entries
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .any(|name| name.starts_with(".tmp-"))
    }

    #[test]
    fn magic_byte_detection_accepts_media_and_rejects_unsafe_payloads() {
        assert_eq!(detect_media_mime(&sample_png_bytes()), Some("image/png"));
        assert_eq!(
            detect_media_mime(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00]),
            Some("image/jpeg")
        );
        assert_eq!(
            detect_media_mime(b"RIFF\x24\x00\x00\x00WEBPVP8 "),
            Some("image/webp")
        );
        assert_eq!(detect_media_mime(b"%PDF-1.7\n"), Some("application/pdf"));
        assert_eq!(
            detect_media_mime(b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1avifMA1B"),
            Some("image/avif")
        );
        assert_eq!(
            detect_media_mime(b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00miafavifMA1B"),
            Some("image/avif")
        );
        assert_eq!(
            detect_media_mime(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"),
            None
        );

        assert_eq!(detect_media_mime(b""), None);
        assert_eq!(detect_media_mime(b"\x89PNG"), None);
        assert_eq!(
            detect_media_mime(b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            None
        );
        assert_eq!(
            detect_media_mime(b"<!doctype html><script>1</script>"),
            None
        );
        assert_eq!(detect_media_mime(b"RIFF\x00\x00\x00\x00WAVEfmt "), None);
        assert_eq!(detect_media_mime(b"plain text"), None);
    }

    #[test]
    fn guest_blob_header_validation_fails_closed() {
        let secret = "origin-secret-at-least-32-bytes-long!";
        let now = 1_700_000_000;
        let base = || {
            let mut h = HeaderMap::new();
            h.insert("x-canvas-origin-secret", secret.parse().unwrap());
            h.insert("x-canvas-guest", "1".parse().unwrap());
            h.insert("x-canvas-board-id", "board-a".parse().unwrap());
            h
        };

        assert_eq!(
            validate_guest_blob_headers(&base(), Some("board=board-a"), Some(secret), now, |_| {
                false
            }),
            Ok("board-a".to_owned())
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), None, Some(secret), now, |_| false),
            Ok("board-a".to_owned())
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), None, None, now, |_| false),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        );
        let mut wrong_sec = base();
        wrong_sec.insert("x-canvas-origin-secret", "nope".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&wrong_sec, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut no_guest = base();
        no_guest.remove("x-canvas-guest");
        assert_eq!(
            validate_guest_blob_headers(&no_guest, None, Some(secret), now, |_| false),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            validate_guest_blob_headers(&base(), Some("board=board-b"), Some(secret), now, |_| {
                false
            }),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            validate_guest_blob_headers(
                &base(),
                Some("board=board-a&board=board-b"),
                Some(secret),
                now,
                |_| false
            ),
            Err(StatusCode::FORBIDDEN)
        );
        let mut expired = base();
        expired.insert("x-canvas-share-exp", "1700000000".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&expired, None, Some(secret), now, |_| false),
            Err(StatusCode::UNAUTHORIZED)
        );
        let mut revoked = base();
        revoked.insert("x-canvas-share-jti", "jti_revoked".parse().unwrap());
        assert_eq!(
            validate_guest_blob_headers(&revoked, None, Some(secret), now, |j| j == "jti_revoked"),
            Err(StatusCode::FORBIDDEN)
        );
    }

    async fn upload_test_blob(client: &reqwest::Client, base: &str, bytes: Vec<u8>) -> String {
        let (status, res) = post_blob_json(client, &format!("{base}/api/blobs"), bytes, None).await;
        assert_eq!(status, StatusCode::OK);
        res["sha256"].as_str().unwrap().to_owned()
    }

    async fn guest_get_status(
        client: &reqwest::Client,
        url: &str,
        header_board: &str,
        secret: &str,
    ) -> StatusCode {
        client
            .get(url)
            .header("x-canvas-origin-secret", secret)
            .header("x-canvas-guest", "1")
            .header("x-canvas-board-id", header_board)
            .send()
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn owner_blob_upload_rejects_invalid_magic_and_enforces_25mb_cap() {
        let dir = TestDirGuard::new("owner-cap");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        for payload in [
            b"<svg/>".as_slice(),
            b"hello world".as_slice(),
            b"".as_slice(),
        ] {
            let res = client
                .post(format!("{base}/api/blobs"))
                .body(payload.to_vec())
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        }
        assert!(!has_temp_part_files(&dir.0));

        let mut exact_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
        exact_cap.resize(MAX_BLOB_BYTES, 0x42);
        let (ok_status, ok_json) =
            post_blob_json(&client, &format!("{base}/api/blobs"), exact_cap, None).await;
        assert_eq!(ok_status, StatusCode::OK);
        assert_eq!(ok_json["mime"], "image/jpeg");
        assert_eq!(ok_json["byte_len"], MAX_BLOB_BYTES);

        let mut over_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
        over_cap.resize(MAX_BLOB_BYTES + 1, 0x42);
        let fail_cap = client
            .post(format!("{base}/api/blobs"))
            .body(over_cap)
            .send()
            .await
            .unwrap();
        assert_eq!(fail_cap.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert!(!has_temp_part_files(&dir.0));
        server_task.abort();
    }

    #[tokio::test]
    async fn owner_blob_upload_deduplicates_and_streams_get_head_with_cache_headers() {
        let dir = TestDirGuard::new("owner-get");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let png = sample_png_bytes();
        let (s1, up1) = post_blob_json(
            &client,
            &format!("{base}/api/blobs"),
            png.clone(),
            Some("text/html"),
        )
        .await;
        assert_eq!(s1, StatusCode::OK);
        let (s2, up2) =
            post_blob_json(&client, &format!("{base}/api/blobs"), png.clone(), None).await;
        assert_eq!(s2, StatusCode::OK);
        assert_eq!(up1["sha256"], up2["sha256"]);
        assert_eq!(up1["mime"], "image/png");
        assert_eq!(up1["byte_len"], png.len());
        let sha = up1["sha256"].as_str().unwrap();
        assert!(blob_disk_path(&dir.0, sha).unwrap().exists());

        assert_eq!(
            client
                .get(format!("{base}/api/blobs/not-a-hash"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            client
                .get(format!("{base}/api/blobs/{}", "0".repeat(64)))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );

        let get_res = client
            .get(format!("{base}/api/blobs/{sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        assert_eq!(get_res.headers().get("content-type").unwrap(), "image/png");
        assert_eq!(
            get_res.headers().get("cache-control").unwrap(),
            BLOB_CACHE_CONTROL_OWNER
        );
        assert_eq!(
            get_res.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            get_res.headers().get("content-length").unwrap(),
            &png.len().to_string()
        );
        assert_eq!(get_res.bytes().await.unwrap().as_ref(), png.as_slice());

        let head_res = client
            .head(format!("{base}/api/blobs/{sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(head_res.status(), StatusCode::OK);
        assert_eq!(
            head_res.headers().get("content-length").unwrap(),
            &png.len().to_string()
        );
        assert!(head_res.bytes().await.unwrap().is_empty());
        server_task.abort();
    }

    #[tokio::test]
    async fn orphan_upload_gc_preserves_before_grace_and_purges_after_expiry() {
        let dir = TestDirGuard::new("gc-orphan");
        let grace_ms = 5_000_u64;
        let state = make_disk_state(&dir.0, grace_ms);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let orphan_sha =
            upload_test_blob(&client, &base, b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec()).await;
        let orphan_ts = state
            .store
            .get_blob(&orphan_sha)
            .unwrap()
            .unwrap()
            .unreferenced_since_ms
            .unwrap();
        assert_eq!(
            run_blob_gc_once(
                &state.store,
                &dir.0,
                &state.blob_io_lock,
                grace_ms,
                orphan_ts + grace_ms - 1,
            )
            .await
            .unwrap(),
            0
        );
        assert!(blob_disk_path(&dir.0, &orphan_sha).unwrap().exists());
        assert_eq!(
            run_blob_gc_once(
                &state.store,
                &dir.0,
                &state.blob_io_lock,
                grace_ms,
                orphan_ts + grace_ms,
            )
            .await
            .unwrap(),
            1
        );
        assert!(!blob_disk_path(&dir.0, &orphan_sha).unwrap().exists());
        assert!(state.store.get_blob(&orphan_sha).unwrap().is_none());
        server_task.abort();
    }

    fn unref_ts(state: &AppState, sha: &str) -> Option<u64> {
        state
            .store
            .get_blob(sha)
            .unwrap()
            .unwrap()
            .unreferenced_since_ms
    }

    async fn gc_once(state: &AppState, dir: &std::path::Path, grace_ms: u64, now_ms: u64) -> usize {
        run_blob_gc_once(&state.store, dir, &state.blob_io_lock, grace_ms, now_ms)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn delayed_refcount_gc_preserves_before_grace_and_undo_and_purges_after_expiry() {
        let dir = TestDirGuard::new("gc");
        let grace_ms = 5_000_u64;
        let state = make_disk_state(&dir.0, grace_ms);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let sha = upload_test_blob(&client, &base, sample_png_bytes()).await;
        let board = BoardId("board-gc".to_owned());
        state
            .hub
            .dispatch_agent_command(
                &board,
                &Command::CreateNode {
                    node: sample_media_node("m1", &sha, false),
                    agent_turn: Some(AgentTurnId("turn-media".to_owned())),
                },
            )
            .await
            .unwrap();
        assert!(state.store.board_references_blob(&board.0, &sha).unwrap());
        assert_eq!(unref_ts(&state, &sha), None);

        let del_turn = AgentTurnId("turn-del".to_owned());
        state
            .hub
            .dispatch_agent_command(
                &board,
                &Command::DeleteNodes {
                    ids: vec![NodeId("m1".to_owned())],
                    agent_turn: Some(del_turn.clone()),
                },
            )
            .await
            .unwrap();
        let ts = unref_ts(&state, &sha).unwrap();
        assert_eq!(
            gc_once(&state, &dir.0, grace_ms, ts + grace_ms - 1).await,
            0
        );
        assert!(blob_disk_path(&dir.0, &sha).unwrap().exists());

        state.hub.undo_agent_turn(&board, &del_turn).await.unwrap();
        assert_eq!(unref_ts(&state, &sha), None);
        assert_eq!(
            gc_once(&state, &dir.0, grace_ms, ts + grace_ms + 10_000).await,
            0
        );
        assert!(blob_disk_path(&dir.0, &sha).unwrap().exists());

        assert!(state.hub.delete_board(&board).await.unwrap());
        let board_del_ts = unref_ts(&state, &sha).unwrap();
        assert_eq!(
            gc_once(&state, &dir.0, grace_ms, board_del_ts + grace_ms).await,
            1
        );
        assert!(!blob_disk_path(&dir.0, &sha).unwrap().exists());
        let res = client
            .get(format!("{base}/api/blobs/{sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
        server_task.abort();
    }

    async fn assert_guest_pdf_ok(
        client: &reqwest::Client,
        url: &str,
        secret: &str,
        expected_bytes: &[u8],
    ) {
        let ok_res = client
            .get(url)
            .header("x-canvas-origin-secret", secret)
            .header("x-canvas-guest", "1")
            .header("x-canvas-board-id", "board-a")
            .send()
            .await
            .unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);
        assert_eq!(
            ok_res.headers().get("cache-control").unwrap(),
            BLOB_CACHE_CONTROL_GUEST
        );
        assert_eq!(
            ok_res.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            ok_res.headers().get("content-type").unwrap(),
            "application/pdf"
        );
        assert_eq!(ok_res.bytes().await.unwrap().as_ref(), expected_bytes);
    }

    #[tokio::test]
    async fn guest_router_isolates_cross_board_unreferenced_deleted_node_and_deleted_board_blobs() {
        let dir = TestDirGuard::new("guest");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        let (owner_addr, owner_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let (guest_addr, guest_task) =
            spawn_test_router(build_guest_router(Arc::clone(&state))).await;
        let owner_base = format!("http://{owner_addr}");
        let guest_base = format!("http://{guest_addr}");
        let client = reqwest::Client::new();

        let pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec();
        let pdf_sha = upload_test_blob(&client, &owner_base, pdf_bytes.clone()).await;
        let orphan_sha = upload_test_blob(&client, &owner_base, sample_png_bytes()).await;

        let board_a = BoardId("board-a".to_owned());
        state
            .store
            .ensure_board_row(&BoardId("board-b".to_owned()), 100)
            .unwrap();
        state
            .hub
            .dispatch_agent_command(
                &board_a,
                &Command::CreateNode {
                    node: sample_media_node("pdf-1", &pdf_sha, true),
                    agent_turn: None,
                },
            )
            .await
            .unwrap();

        let secret = state.config.origin_secret.as_deref().unwrap();
        let url_a = format!("{guest_base}/api/blobs/{pdf_sha}?board=board-a");
        let url_b = format!("{guest_base}/api/blobs/{pdf_sha}?board=board-b");
        let url_orphan = format!("{guest_base}/api/blobs/{orphan_sha}?board=board-a");
        assert_guest_pdf_ok(&client, &url_a, secret, &pdf_bytes).await;
        assert_eq!(
            guest_get_status(&client, &url_b, "board-b", secret).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            guest_get_status(&client, &url_orphan, "board-a", secret).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            guest_get_status(&client, &url_b, "board-a", secret).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            client.get(&url_a).send().await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );

        state
            .hub
            .dispatch_agent_command(
                &board_a,
                &Command::DeleteNodes {
                    ids: vec![NodeId("pdf-1".to_owned())],
                    agent_turn: None,
                },
            )
            .await
            .unwrap();
        assert!(blob_disk_path(&dir.0, &pdf_sha).unwrap().exists());
        assert_eq!(
            guest_get_status(&client, &url_a, "board-a", secret).await,
            StatusCode::FORBIDDEN
        );

        state.hub.delete_board(&board_a).await.unwrap();
        assert_eq!(
            guest_get_status(&client, &url_a, "board-a", secret).await,
            StatusCode::NOT_FOUND
        );
        owner_task.abort();
        guest_task.abort();
    }

    #[tokio::test]
    async fn upload_ignores_spoofed_content_type_across_jpeg_webp_and_pdf() {
        let dir = TestDirGuard::new("mime-spoof");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let cases: &[(&str, Vec<u8>, &str)] = &[
            (
                "text/html",
                vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10],
                "image/jpeg",
            ),
            (
                "application/javascript",
                b"RIFF\x18\x00\x00\x00WEBPVP8 ".to_vec(),
                "image/webp",
            ),
            (
                "image/svg+xml",
                b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec(),
                "application/pdf",
            ),
        ];

        for (spoof_ct, payload, expected_mime) in cases {
            let (status, json) = post_blob_json(
                &client,
                &format!("{base}/api/blobs"),
                payload.clone(),
                Some(spoof_ct),
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(json["mime"], *expected_mime);
            let sha = json["sha256"].as_str().unwrap();
            let get_res = client
                .get(format!("{base}/api/blobs/{sha}"))
                .send()
                .await
                .unwrap();
            assert_eq!(get_res.status(), StatusCode::OK);
            assert_eq!(
                get_res.headers().get("content-type").unwrap(),
                *expected_mime
            );
            assert_eq!(
                get_res.headers().get("x-content-type-options").unwrap(),
                "nosniff"
            );
        }
        server_task.abort();
    }

    #[tokio::test]
    async fn blob_routes_reject_path_traversal_encoded_slash_and_uppercase_hash() {
        let dir = TestDirGuard::new("path-traversal");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        state
            .store
            .ensure_board_row(&BoardId("board-a".to_owned()), 100)
            .unwrap();
        let (owner_addr, owner_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let (guest_addr, guest_task) =
            spawn_test_router(build_guest_router(Arc::clone(&state))).await;
        let owner_base = format!("http://{owner_addr}");
        let guest_base = format!("http://{guest_addr}");
        let client = reqwest::Client::new();

        let sha = upload_test_blob(&client, &owner_base, sample_png_bytes()).await;
        let upper_sha = sha.to_ascii_uppercase();
        let secret = state.config.origin_secret.as_deref().unwrap();

        for bad in ["..%2F..%2Fetc%2Fpasswd", "..%2F", "not-a-sha256"] {
            let owner_status = client
                .get(format!("{owner_base}/api/blobs/{bad}"))
                .send()
                .await
                .unwrap()
                .status();
            assert!(
                owner_status == StatusCode::BAD_REQUEST || owner_status == StatusCode::NOT_FOUND,
                "unexpected owner status {owner_status} for {bad}"
            );

            let guest_status = guest_get_status(
                &client,
                &format!("{guest_base}/api/blobs/{bad}?board=board-a"),
                "board-a",
                secret,
            )
            .await;
            assert!(
                guest_status == StatusCode::BAD_REQUEST || guest_status == StatusCode::NOT_FOUND,
                "unexpected guest status {guest_status} for {bad}"
            );
        }

        let upper_missing = "A".repeat(64);
        assert_eq!(
            client
                .get(format!("{owner_base}/api/blobs/{upper_missing}"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            guest_get_status(
                &client,
                &format!("{guest_base}/api/blobs/{upper_missing}?board=board-a"),
                "board-a",
                secret,
            )
            .await,
            StatusCode::FORBIDDEN
        );

        let upper_hit = client
            .get(format!("{owner_base}/api/blobs/{upper_sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(upper_hit.status(), StatusCode::OK);
        assert_eq!(
            upper_hit.bytes().await.unwrap().as_ref(),
            sample_png_bytes().as_slice()
        );
        assert_eq!(
            guest_get_status(
                &client,
                &format!("{guest_base}/api/blobs/{upper_sha}?board=board-a"),
                "board-a",
                secret,
            )
            .await,
            StatusCode::FORBIDDEN
        );
        owner_task.abort();
        guest_task.abort();
    }

    #[tokio::test]
    async fn owner_get_blob_with_range_header_streams_valid_bytes_cleanly() {
        let dir = TestDirGuard::new("range-header");
        let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let png = sample_png_bytes();
        let sha = upload_test_blob(&client, &base, png.clone()).await;
        let resp = client
            .get(format!("{base}/api/blobs/{sha}"))
            .header("range", "bytes=0-7")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get("content-type").unwrap(), "image/png");
        assert_eq!(resp.bytes().await.unwrap().as_ref(), png.as_slice());
        server_task.abort();
    }

    struct BlobGcRaceCtx<'a> {
        state: &'a Arc<AppState>,
        dir_path: &'a std::path::Path,
        base: &'a str,
        client: &'a reqwest::Client,
        grace_ms: u64,
    }

    async fn race_commit_gc_and_upload(
        ctx: &BlobGcRaceCtx<'_>,
        server_state: canvas_sync::SyncServerState,
        idx: usize,
        sha: &str,
    ) -> canvas_sync::SyncServerState {
        use canvas_engine::resolve_command;
        use canvas_schema::{ClientId, OpId};
        use canvas_sync::PushOutcome;

        let mut next_state = server_state;
        let cmd = Command::CreateNode {
            node: sample_media_node(&format!("m-{idx}"), sha, false),
            agent_turn: None,
        };
        let patch = resolve_command(&next_state.doc, &cmd).unwrap();
        let op_id = OpId {
            client: ClientId("race".to_owned()),
            seq: (idx + 1) as u64,
        };
        assert!(matches!(
            next_state.handle_push(op_id, patch),
            PushOutcome::Broadcast(_)
        ));
        let entry = next_state.op_log().last().unwrap().clone();
        let store_ref = Arc::clone(&ctx.state.store);
        let st_clone = Arc::clone(ctx.state);
        let dir_owned = ctx.dir_path.to_path_buf();
        let grace_ms = ctx.grace_ms;
        let mut payload = sample_png_bytes();
        payload.push(u8::try_from(idx).unwrap());
        let upload_url = format!("{}/api/blobs", ctx.base);

        let commit_fut = tokio::task::spawn_blocking(move || {
            store_ref.persist_commit(&next_state, &entry).unwrap();
            next_state
        });
        let gc_fut = async move {
            let now_future = now_unix_ms() + grace_ms + 50_000;
            let _ = run_blob_gc_once(
                &st_clone.store,
                &dir_owned,
                &st_clone.blob_io_lock,
                grace_ms,
                now_future,
            )
            .await
            .unwrap();
        };
        let upload_fut = post_blob_json(ctx.client, &upload_url, payload, None);
        let (returned_state, (), (up_status, _)) = tokio::join!(commit_fut, gc_fut, upload_fut);
        assert_eq!(up_status, StatusCode::OK);
        returned_state.unwrap()
    }

    #[tokio::test]
    async fn concurrent_upload_gc_and_persist_commit_preserve_referenced_blobs() {
        use canvas_schema::{AtomicPatch, ClientId, OpId};
        use canvas_sync::{PushOutcome, SyncServerState};

        let dir = TestDirGuard::new("gc-race");
        let grace_ms = 1_000_u64;
        let state = make_disk_state(&dir.0, grace_ms);
        let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let mut shas = Vec::new();
        for idx in 0..8_u8 {
            let mut payload = sample_png_bytes();
            payload.push(idx);
            shas.push(upload_test_blob(&client, &base, payload).await);
        }
        let board = BoardId("board-race".to_owned());
        state.store.ensure_board_row(&board, 1).unwrap();

        let ctx = BlobGcRaceCtx {
            state: &state,
            dir_path: &dir.0,
            base: &base,
            client: &client,
            grace_ms,
        };
        let mut server_state = SyncServerState::new(board.clone());
        for (idx, sha) in shas.iter().enumerate() {
            server_state = race_commit_gc_and_upload(&ctx, server_state, idx, sha).await;
        }

        let noop_patch = AtomicPatch {
            ops: Vec::new(),
            inverse: Vec::new(),
            agent_turn: None,
        };
        let final_op = OpId {
            client: ClientId("race".to_owned()),
            seq: 99,
        };
        assert!(matches!(
            server_state.handle_push(final_op, noop_patch),
            PushOutcome::Broadcast(_)
        ));
        let final_entry = server_state.op_log().last().unwrap();
        state
            .store
            .persist_commit(&server_state, final_entry)
            .unwrap();

        for sha in &shas {
            assert!(state.store.board_references_blob(&board.0, sha).unwrap());
            assert!(blob_disk_path(&dir.0, sha).unwrap().exists());
            let resp = client
                .get(format!("{base}/api/blobs/{sha}"))
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }
        server_task.abort();
    }
}
