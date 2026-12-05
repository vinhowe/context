use crate::hub::BoardHub;
use crate::share::ShareConfig;
use crate::store::BoardStore;
use crate::tailscale::TailscaleResolver;
use crate::{AppEnv, AppState, ServerConfig, blobs, build_guest_router, build_router};
use axum::http::StatusCode;
use canvas_schema::BoardId;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) const TEST_ORIGIN_SECRET: &str = "origin-secret-at-least-32-bytes-long!";

pub(crate) struct TempDirGuard(pub(crate) PathBuf);

impl TempDirGuard {
    pub(crate) fn new(label: &str) -> Self {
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

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct TestStateBuilder {
    db_path: Option<PathBuf>,
    data_dir: PathBuf,
    origin_secret: Option<String>,
    allow_local_shares: bool,
    blob_gc_grace_ms: u64,
}

impl TestStateBuilder {
    pub(crate) fn new() -> Self {
        Self {
            db_path: None,
            data_dir: PathBuf::from(".local/test"),
            origin_secret: Some(TEST_ORIGIN_SECRET.to_owned()),
            allow_local_shares: false,
            blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
        }
    }

    pub(crate) fn disk(mut self, data_dir: &Path) -> Self {
        self.db_path = Some(data_dir.join("canvas.sqlite"));
        self.data_dir = data_dir.to_path_buf();
        self
    }

    pub(crate) fn origin_secret(mut self, secret: Option<&str>) -> Self {
        self.origin_secret = secret.map(str::to_owned);
        self
    }

    pub(crate) fn allow_local_shares(mut self, allow: bool) -> Self {
        self.allow_local_shares = allow;
        self
    }

    pub(crate) fn blob_gc_grace_ms(mut self, grace_ms: u64) -> Self {
        self.blob_gc_grace_ms = grace_ms;
        self
    }

    pub(crate) fn build(self) -> Arc<AppState> {
        let store = Arc::new(match self.db_path {
            Some(path) => BoardStore::open(&path).unwrap(),
            None => BoardStore::open_in_memory().unwrap(),
        });
        let hub = BoardHub::new(Arc::clone(&store));
        Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: self.origin_secret,
                data_dir: self.data_dir,
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    allow_local_only: self.allow_local_shares,
                    ..ShareConfig::default()
                },
                blob_gc_grace_ms: self.blob_gc_grace_ms,
            },
            default_board_id: BoardId("home".to_owned()),
            store,
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        })
    }

    pub(crate) async fn build_bootstrapped(self) -> Arc<AppState> {
        let state = self.build();
        state
            .hub
            .bootstrap_default_board(&state.default_board_id)
            .await
            .unwrap();
        state
    }
}

pub(crate) async fn spawn_router(
    router: axum::Router,
) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    (addr, handle)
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

pub(crate) async fn spawn_guest(state: Arc<AppState>) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    spawn_router(build_guest_router(state)).await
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
