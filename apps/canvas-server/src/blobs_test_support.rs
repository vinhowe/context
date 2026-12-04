use crate::AppState;
use crate::hub::BoardHub;
use crate::share::{ShareConfig, now_unix_secs};
use crate::store::BoardStore;
use crate::tailscale::TailscaleResolver;
use crate::{AppEnv, ServerConfig};
use axum::http::StatusCode;
use canvas_math::Rect;
use canvas_schema::{BlobHash, BoardId, MediaSource, Node, NodeId, NodeKind};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) struct TestDirGuard(pub(super) PathBuf);

impl TestDirGuard {
    pub(super) fn new(label: &str) -> Self {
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

pub(super) fn make_disk_state(data_dir: &StdPath, grace_ms: u64) -> Arc<AppState> {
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

pub(super) async fn spawn_test_router(
    router: axum::Router,
) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    (addr, handle)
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
