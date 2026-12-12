#![allow(dead_code, reason = "shared server test harness helpers")]

use crate::hub::BoardHub;
use crate::mcp::{JsonRpcRequest, mcp_handler};
use crate::mcp_guest::guest_mcp_handler;
use crate::share::{ShareConfig, now_unix_secs};
use crate::store::BoardStore;
use crate::tailscale::TailscaleResolver;
use crate::{AppEnv, AppState, ServerConfig, blobs, build_guest_router, build_router};
use axum::Json;
use axum::extract::State;
use axum::http::header::{HeaderName, HeaderValue};
use axum::http::{HeaderMap, StatusCode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardStyle, Command, InkPointDelta, InkStroke, MediaSource, Node, NodeId,
    NodeKind,
};
use serde_json::{Value, json};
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

/// Fluent builder for Layer-4 Cloudflare Worker guest headers.
#[derive(Clone)]
pub(crate) struct GuestHeadersBuilder(HeaderMap);

impl GuestHeadersBuilder {
    pub(crate) fn new(board_id: &str) -> Self {
        let exp = (now_unix_secs() + 3600).to_string();
        Self(HeaderMap::new())
            .set("x-canvas-origin-secret", TEST_ORIGIN_SECRET)
            .set("x-canvas-guest", "1")
            .set("x-canvas-board-id", board_id)
            .set("x-canvas-role", "view")
            .set("x-canvas-share-exp", &exp)
            .set("x-canvas-share-jti", "jti_test")
    }

    pub(crate) fn secret(self, v: &str) -> Self {
        self.set("x-canvas-origin-secret", v)
    }
    pub(crate) fn role(self, v: &str) -> Self {
        self.set("x-canvas-role", v)
    }
    pub(crate) fn exp(self, v: u64) -> Self {
        self.set("x-canvas-share-exp", &v.to_string())
    }
    pub(crate) fn jti(self, v: &str) -> Self {
        self.set("x-canvas-share-jti", v)
    }
    pub(crate) fn nickname(self, v: &str) -> Self {
        self.set("x-canvas-nickname", v)
    }
    pub(crate) fn mcp(self) -> Self {
        self.set("x-canvas-share-mcp", "1")
    }

    pub(crate) fn set(mut self, name: &'static str, value: &str) -> Self {
        self.0.insert(
            HeaderName::from_static(name),
            HeaderValue::from_str(value).unwrap(),
        );
        self
    }

    pub(crate) fn without(mut self, name: &'static str) -> Self {
        self.0.remove(HeaderName::from_static(name));
        self
    }

    pub(crate) fn build(self) -> HeaderMap {
        self.0
    }
}

/// Unified HTTP/MCP/guest/blob test fixture with automatic server task & tempdir cleanup.
pub(crate) struct TestApp {
    pub(crate) state: Arc<AppState>,
    pub(crate) client: reqwest::Client,
    pub(crate) dir: Option<TempDirGuard>,
    pub(crate) owner_addr: Option<SocketAddr>,
    pub(crate) guest_addr: Option<SocketAddr>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for TestApp {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl TestApp {
    pub(crate) fn new(state: Arc<AppState>) -> Self {
        Self {
            state,
            client: reqwest::Client::new(),
            dir: None,
            owner_addr: None,
            guest_addr: None,
            tasks: Vec::new(),
        }
    }

    pub(crate) async fn owner(state: Arc<AppState>) -> Self {
        Self::new(state).with_owner().await
    }

    pub(crate) async fn guest(state: Arc<AppState>) -> Self {
        Self::new(state).with_guest().await
    }

    pub(crate) async fn both(state: Arc<AppState>) -> Self {
        Self::new(state).with_owner().await.with_guest().await
    }

    pub(crate) async fn disk(label: &str, grace_ms: u64, with_guest: bool) -> Self {
        let dir = TempDirGuard::new(label);
        let state = TestStateBuilder::new()
            .disk(&dir.0)
            .blob_gc_grace_ms(grace_ms)
            .build();
        let mut app = Self::owner(state).await;
        if with_guest {
            app = app.with_guest().await;
        }
        app.dir = Some(dir);
        app
    }

    async fn with_owner(mut self) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = Arc::clone(&self.state);
        self.tasks.push(tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        }));
        self.owner_addr = Some(addr);
        self
    }

    async fn with_guest(mut self) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = Arc::clone(&self.state);
        self.tasks.push(tokio::spawn(async move {
            let _ = axum::serve(listener, build_guest_router(state)).await;
        }));
        self.guest_addr = Some(addr);
        self
    }

    pub(crate) fn data_dir(&self) -> &Path {
        &self.dir.as_ref().unwrap().0
    }
    pub(crate) fn owner_url(&self, path: &str) -> String {
        format!("http://{}{path}", self.owner_addr.unwrap())
    }
    pub(crate) fn guest_url(&self, path: &str) -> String {
        format!("http://{}{path}", self.guest_addr.unwrap())
    }

    pub(crate) async fn owner_get(&self, path: &str) -> reqwest::Response {
        self.client.get(self.owner_url(path)).send().await.unwrap()
    }

    pub(crate) async fn call_json(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = self.client.request(method, self.owner_url(path));
        if let Some(payload) = body {
            req = req
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&payload).unwrap());
        }
        let resp = req.send().await.unwrap();
        let status = resp.status();
        (
            status,
            serde_json::from_slice(&resp.bytes().await.unwrap()).unwrap(),
        )
    }

    pub(crate) async fn get_json(&self, path: &str) -> (StatusCode, Value) {
        self.call_json(reqwest::Method::GET, path, None).await
    }
    pub(crate) async fn post_json(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.call_json(reqwest::Method::POST, path, Some(body))
            .await
    }
    pub(crate) async fn patch_json(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.call_json(reqwest::Method::PATCH, path, Some(body))
            .await
    }
    pub(crate) async fn delete_json(&self, path: &str) -> (StatusCode, Value) {
        self.call_json(reqwest::Method::DELETE, path, None).await
    }

    pub(crate) async fn post_blob(
        &self,
        body: Vec<u8>,
        content_type: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut req = self.client.post(self.owner_url("/api/blobs")).body(body);
        if let Some(ct) = content_type {
            req = req.header("content-type", ct);
        }
        let resp = req.send().await.unwrap();
        let status = resp.status();
        (
            status,
            serde_json::from_slice(&resp.bytes().await.unwrap()).unwrap(),
        )
    }

    pub(crate) async fn upload_blob(&self, bytes: Vec<u8>) -> String {
        let (status, res) = self.post_blob(bytes, None).await;
        assert_eq!(status, StatusCode::OK);
        res["sha256"].as_str().unwrap().to_owned()
    }

    pub(crate) async fn guest_get(&self, path: &str, headers: HeaderMap) -> reqwest::Response {
        self.client
            .get(self.guest_url(path))
            .headers(headers)
            .send()
            .await
            .unwrap()
    }

    pub(crate) async fn guest_get_status(&self, path: &str, board_header: &str) -> StatusCode {
        let secret = self
            .state
            .config
            .origin_secret
            .as_deref()
            .unwrap_or(TEST_ORIGIN_SECRET);
        self.guest_get(
            path,
            GuestHeadersBuilder::new(board_header)
                .secret(secret)
                .build(),
        )
        .await
        .status()
    }

    pub(crate) async fn call_mcp_owner(&self, name: &str, arguments: Value) -> Value {
        self.call_mcp_owner_raw(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
        .await
    }

    pub(crate) async fn call_mcp_owner_raw(&self, method: &str, params: Value) -> Value {
        let resp = mcp_handler(
            HeaderMap::new(),
            State(Arc::clone(&self.state)),
            Json(JsonRpcRequest {
                id: Some(json!(1)),
                method: method.to_owned(),
                params,
            }),
        )
        .await;
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        body.get("result").cloned().unwrap()
    }

    pub(crate) async fn call_mcp_guest(
        &self,
        headers: HeaderMap,
        method: &str,
        params: Value,
    ) -> (StatusCode, Value) {
        let resp = guest_mcp_handler(
            headers,
            State(Arc::clone(&self.state)),
            Json(JsonRpcRequest {
                id: Some(json!(1)),
                method: method.to_owned(),
                params,
            }),
        )
        .await;
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        (status, body)
    }
}

pub(crate) async fn raw_http(addr: SocketAddr, req: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.unwrap();
    String::from_utf8_lossy(&buf).into_owned()
}

pub(crate) async fn connect_owner_ws(addr: SocketAddr, board: &str) -> tokio::net::TcpStream {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut ws_stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "GET /ws/board/{board} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n\
         Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    ws_stream.write_all(req.as_bytes()).await.unwrap();
    let mut hdr_buf = [0_u8; 512];
    let n = ws_stream.read(&mut hdr_buf).await.unwrap();
    assert!(
        String::from_utf8_lossy(hdr_buf.get(..n).unwrap_or_default()).starts_with("HTTP/1.1 101")
    );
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

pub(crate) fn sample_png_bytes() -> Vec<u8> {
    let mut bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.extend_from_slice(b"IHDR-dummy-png-payload");
    bytes
}

pub(crate) fn sample_media_node(id: &str, sha256: &str, is_pdf: bool) -> Node {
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
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(10.0, 20.0, 400.0, 300.0),
        "a0",
        NodeKind::media(source, false),
    )
}

pub(crate) fn sample_card_node(id: &str, text_key: &str, bounds: Rect, z_order: &str) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::Card {
            text_key: text_key.to_owned(),
            fill: Oklch::new(0.99, 0.0, 0.0, 1.0),
            style: CardStyle::card(),
        },
    )
}

pub(crate) async fn seed_ink_stroke(state: &Arc<AppState>, board_id: &str, node_id: &str) {
    let node = Node::new(
        NodeId(node_id.to_owned()),
        Rect::new(360.0, 20.0, 120.0, 40.0),
        format!("z-{node_id}"),
        NodeKind::Ink(InkStroke::new(
            Vec2::new(360.0, 20.0),
            100,
            Oklch::new(0.2, 0.0, 0.0, 1.0),
            3.0,
            vec![InkPointDelta::new(0.0, 0.0, 0, 0.6, 0.0, 0.0)],
        )),
    );
    state
        .hub
        .dispatch_agent_command(&BoardId(board_id.to_owned()), &Command::create(node))
        .await
        .unwrap();
}

pub(crate) fn has_temp_part_files(data_dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(data_dir.join("blobs")) else {
        return false;
    };
    entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .any(|name| name.starts_with(".tmp-"))
}
