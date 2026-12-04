use super::{ApiError, MAX_BLOB_BYTES, api_err};
use crate::AppState;
use crate::store::{BoardStore, normalize_sha256, now_unix_ms};
use axum::body::Body;
use axum::http::StatusCode;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::io::ErrorKind;
use std::path::{Path as StdPath, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::AsyncWriteExt;

static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) struct VerifiedBlob {
    pub(super) sha256: String,
    pub(super) mime: &'static str,
    pub(super) byte_len: usize,
}

pub(super) struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    pub(super) fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    pub(super) fn disarm(&mut self) {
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

fn is_avif_ftyp(header: &[u8]) -> bool {
    let Some((&[b0, b1, b2, b3, b'f', b't', b'y', b'p', m0, m1, m2, m3], _)) =
        header.split_first_chunk::<12>()
    else {
        return false;
    };
    let box_size = u32::from_be_bytes([b0, b1, b2, b3]) as usize;
    if box_size < 12 {
        return false;
    }
    let major = [m0, m1, m2, m3];
    if &major == b"avif" || &major == b"avis" {
        return true;
    }
    let end = box_size.min(header.len());
    header.get(16..end).is_some_and(|compat| {
        compat
            .chunks_exact(4)
            .any(|brand| brand == b"avif" || brand == b"avis")
    })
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

pub(super) async fn create_temp_blob_file(
    data_dir: &StdPath,
) -> Result<(PathBuf, tokio::fs::File), ApiError> {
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

pub(super) async fn stream_and_hash_body(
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

pub(super) async fn commit_blob_to_store(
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
