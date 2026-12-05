use crate::AppState;
use crate::share::now_unix_secs;
use crate::test_support::TestStateBuilder;
pub(super) use crate::test_support::{
    TempDirGuard as TestDirGuard, spawn_router as spawn_test_router,
};
use axum::http::StatusCode;
use canvas_math::Rect;
use canvas_schema::{BlobHash, MediaSource, Node, NodeId, NodeKind};
use std::collections::BTreeMap;
use std::path::Path as StdPath;
use std::sync::Arc;

pub(super) fn make_disk_state(data_dir: &StdPath, grace_ms: u64) -> Arc<AppState> {
    TestStateBuilder::new()
        .disk(data_dir)
        .blob_gc_grace_ms(grace_ms)
        .build()
}

pub(super) async fn post_blob_json(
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

pub(super) fn sample_png_bytes() -> Vec<u8> {
    let mut bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(b"IHDR-dummy-png-payload");
    bytes
}

pub(super) fn sample_media_node(id: &str, sha256: &str, is_pdf: bool) -> Node {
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

pub(super) fn has_temp_part_files(data_dir: &StdPath) -> bool {
    let blobs_dir = data_dir.join("blobs");
    let Ok(entries) = std::fs::read_dir(blobs_dir) else {
        return false;
    };
    entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .any(|name| name.starts_with(".tmp-"))
}

pub(super) async fn upload_test_blob(
    client: &reqwest::Client,
    base: &str,
    bytes: Vec<u8>,
) -> String {
    let (status, res) = post_blob_json(client, &format!("{base}/api/blobs"), bytes, None).await;
    assert_eq!(status, StatusCode::OK);
    res["sha256"].as_str().unwrap().to_owned()
}

pub(super) async fn guest_get_status(
    client: &reqwest::Client,
    url: &str,
    header_board: &str,
    secret: &str,
) -> StatusCode {
    let exp = (now_unix_secs() + 3600).to_string();
    client
        .get(url)
        .header("x-canvas-origin-secret", secret)
        .header("x-canvas-guest", "1")
        .header("x-canvas-board-id", header_board)
        .header("x-canvas-role", "view")
        .header("x-canvas-share-exp", exp)
        .header("x-canvas-share-jti", "jti_test")
        .send()
        .await
        .unwrap()
        .status()
}
