use crate::hub::BoardHub;
use crate::share::ShareConfig;
use crate::store::BoardStore;
use crate::tailscale::TailscaleResolver;
use crate::{AppEnv, AppState, ServerConfig, blobs, build_router};
use axum::http::StatusCode;
use canvas_schema::BoardId;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub(crate) struct TempDirGuard(pub(crate) PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn make_test_state(with_signing_key: bool) -> Arc<AppState> {
    let store = Arc::new(BoardStore::open_in_memory().unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    Arc::new(AppState {
        config: ServerConfig {
            env: AppEnv::Dev,
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            guest_addr: None,
            origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
            data_dir: PathBuf::from(".local/test"),
            agent_token: None,
            share: ShareConfig {
                share_origin: "https://share.example.test".to_owned(),
                active_kid: "k1".to_owned(),
                signing_key_b64: with_signing_key
                    .then(|| "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8".to_owned()),
                kv_account_id: None,
                kv_namespace_id: None,
                kv_api_token: None,
            },
            blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
        },
        default_board_id: BoardId("home".to_owned()),
        store,
        hub,
        http_client: reqwest::Client::new(),
        tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    })
}

pub(crate) fn make_disk_test_state(db_path: &Path) -> Arc<AppState> {
    let store = Arc::new(BoardStore::open(db_path).unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    Arc::new(AppState {
        config: ServerConfig {
            env: AppEnv::Dev,
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            guest_addr: None,
            origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
            data_dir: db_path.parent().unwrap().to_path_buf(),
            agent_token: None,
            share: ShareConfig {
                share_origin: "https://share.example.test".to_owned(),
                active_kid: "k1".to_owned(),
                signing_key_b64: None,
                kv_account_id: None,
                kv_namespace_id: None,
                kv_api_token: None,
            },
            blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
        },
        default_board_id: BoardId("home".to_owned()),
        store,
        hub,
        http_client: reqwest::Client::new(),
        tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    })
}

pub(crate) async fn spawn_owner(state: Arc<AppState>) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });
    (addr, handle)
}

pub(crate) async fn call_json(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value) {
    let mut req = client.request(method, url);
    if let Some(payload) = body {
        req = req
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&payload).unwrap());
    }
    let resp = req.send().await.unwrap();
    let status = resp.status();
    let bytes = resp.bytes().await.unwrap();
    let val = serde_json::from_slice(&bytes).unwrap();
    (status, val)
}

pub(crate) async fn connect_owner_ws(addr: SocketAddr, board: &str) -> tokio::net::TcpStream {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut ws_stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "GET /ws/board/{board} HTTP/1.1\r\n\
         Host: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    ws_stream.write_all(req.as_bytes()).await.unwrap();
    let mut hdr_buf = [0_u8; 512];
    let n = ws_stream.read(&mut hdr_buf).await.unwrap();
    let hdr_text = String::from_utf8_lossy(hdr_buf.get(..n).unwrap_or_default());
    assert!(hdr_text.starts_with("HTTP/1.1 101"));
    ws_stream
}

pub(crate) async fn ws_upgrade_status(
    client: &reqwest::Client,
    addr: SocketAddr,
    board: &str,
) -> StatusCode {
    client
        .get(format!("http://{addr}/ws/board/{board}"))
        .header("upgrade", "websocket")
        .header("connection", "Upgrade")
        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
        .header("sec-websocket-version", "13")
        .send()
        .await
        .unwrap()
        .status()
}
