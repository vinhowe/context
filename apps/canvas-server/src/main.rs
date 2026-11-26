//! Self-hosted authoritative canvas sync server (Neutron over Tailscale).
//! Enforces strict Dev/Prod data isolation via `CANVAS_ENV`.

use axum::{Json, Router, extract::State, routing::get};
use canvas_schema::BoardId;
use canvas_sync::BoardDoc;
use serde::Serialize;
use std::net::SocketAddr;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum AppEnv {
    Dev,
    Prod,
}

#[derive(Debug, Clone)]
struct ServerConfig {
    env: AppEnv,
    addr: SocketAddr,
    data_dir: String,
}

#[derive(Debug)]
struct AppState {
    config: ServerConfig,
    default_board_id: BoardId,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    ok: bool,
    env: AppEnv,
    default_board: String,
    data_dir: String,
}

fn load_config() -> ServerConfig {
    let env = match std::env::var("CANVAS_ENV").as_deref() {
        Ok("prod") => AppEnv::Prod,
        _ => AppEnv::Dev,
    };
    let default_port: u16 = if env == AppEnv::Prod { 4510 } else { 4511 };
    let port: u16 = std::env::var("CANVAS_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default_port);
    let data_dir = std::env::var("CANVAS_DATA_DIR").unwrap_or_else(|_| match env {
        AppEnv::Prod => "/var/lib/canvas-prod".to_owned(),
        AppEnv::Dev => ".local/canvas-dev".to_owned(),
    });
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    ServerConfig {
        env,
        addr,
        data_dir,
    }
}

async fn health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    Json(HealthResponse {
        ok: true,
        env: state.config.env,
        default_board: state.default_board_id.0.clone(),
        data_dir: state.config.data_dir.clone(),
    })
}

fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(health))
        .with_state(state)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = load_config();
    let board = BoardDoc::new(BoardId("home".to_owned()));
    let state = Arc::new(AppState {
        config: config.clone(),
        default_board_id: board.id,
    });
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(config.addr).await?;
    println!(
        "[canvas-server] env={:?} listening on http://{} data_dir={}",
        config.env, config.addr, config.data_dir
    );
    axum::serve(listener, app).await?;
    Ok(())
}
