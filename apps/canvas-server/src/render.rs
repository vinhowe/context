//! Slice 6B headless viewport PNG rendering for MCP AI peers (`canvas_render_viewport`).

use crate::AppState;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use canvas_engine::{
    CanvasEngine, MAX_RENDER_HEIGHT, MAX_RENDER_WIDTH, RenderOptions, compute_fit_camera,
    render_frame_to_png,
};
use canvas_math::{Camera, Vec2};
use canvas_schema::{BoardId, SyncServerMsg};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

const DEFAULT_WIDTH: u32 = 1280;
const DEFAULT_HEIGHT: u32 = 800;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(default)]
pub struct ViewportRenderRequest {
    pub width: u32,
    pub height: u32,
    pub camera_x: Option<f64>,
    pub camera_y: Option<f64>,
    pub zoom: Option<f64>,
    pub is_dark: bool,
    pub show_grid: bool,
}

impl Default for ViewportRenderRequest {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            camera_x: None,
            camera_y: None,
            zoom: None,
            is_dark: false,
            show_grid: true,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RenderedViewportMeta {
    pub board_id: String,
    pub server_seq: u64,
    pub width: u32,
    pub height: u32,
    pub camera_x: f64,
    pub camera_y: f64,
    pub zoom: f64,
    pub is_dark: bool,
    pub node_count: usize,
    pub draw_ops: usize,
    pub png_bytes: usize,
}

#[derive(Debug)]
pub struct RenderedViewport {
    pub png_base64: String,
    pub meta: RenderedViewportMeta,
}

fn bundled_fonts() -> &'static [(String, Vec<u8>)] {
    static FONTS: OnceLock<Vec<(String, Vec<u8>)>> = OnceLock::new();
    FONTS.get_or_init(load_bundled_fonts).as_slice()
}

fn load_bundled_fonts() -> Vec<(String, Vec<u8>)> {
    let mut dirs = Vec::new();
    if let Ok(env_dir) = std::env::var("CANVAS_ASSETS_DIR") {
        dirs.push(PathBuf::from(env_dir).join("fonts"));
    }
    dirs.push(PathBuf::from("assets/fonts"));
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../assets/fonts"));

    let mut out = Vec::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let is_font = path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("ttf") || e.eq_ignore_ascii_case("otf"));
            if !is_font {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&path) {
                out.push((name.to_owned(), bytes));
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

/// Render the live authoritative board state into a headless RGBA8 PNG without Chromium or a GPU.
///
/// # Errors
/// Returns an error string if the blocking render task fails or produces an empty image.
pub async fn render_board_viewport(
    state: &Arc<AppState>,
    board_id: &BoardId,
    req: ViewportRenderRequest,
) -> Result<RenderedViewport, String> {
    let room = state.hub.room(board_id).await;
    let (server_seq, snapshot) = {
        let guard = room.state.lock().await;
        (guard.server_seq, guard.snapshot_msg())
    };
    let bid = board_id.clone();
    tokio::task::spawn_blocking(move || render_snapshot_blocking(bid, server_seq, snapshot, req))
        .await
        .map_err(|e| format!("render worker failed: {e}"))?
}

fn render_snapshot_blocking(
    board_id: BoardId,
    server_seq: u64,
    snapshot: SyncServerMsg,
    req: ViewportRenderRequest,
) -> Result<RenderedViewport, String> {
    let width = req.width.clamp(64, MAX_RENDER_WIDTH);
    let height = req.height.clamp(64, MAX_RENDER_HEIGHT);
    let mut engine = CanvasEngine::new(board_id.clone());
    for (key, bytes) in bundled_fonts() {
        let _ = engine.register_font(key.clone(), bytes.clone());
    }
    engine.set_theme_dark(req.is_dark);
    let _ = engine.receive_sync_msg(snapshot);

    let viewport = Vec2::new(f64::from(width), f64::from(height));
    let camera = match (req.camera_x, req.camera_y, req.zoom) {
        (Some(x), Some(y), Some(z)) if x.is_finite() && y.is_finite() && z.is_finite() => Camera {
            origin: Vec2::new(x, y),
            zoom: Camera::clamped_zoom(z),
        },
        _ => compute_fit_camera(engine.doc(), viewport),
    };
    engine.camera = camera;
    let node_count = engine.doc().nodes.len();
    let frame = engine.prepare_frame(viewport);
    let draw_ops = frame.draw_op_count();
    let png = render_frame_to_png(
        &frame,
        camera,
        RenderOptions {
            width,
            height,
            is_dark: req.is_dark,
            show_grid: req.show_grid,
        },
    );
    if png.is_empty() {
        return Err("failed to encode viewport PNG".to_owned());
    }
    let png_bytes = png.len();
    let png_base64 = STANDARD.encode(&png);
    Ok(RenderedViewport {
        png_base64,
        meta: RenderedViewportMeta {
            board_id: board_id.0,
            server_seq,
            width,
            height,
            camera_x: camera.origin.x,
            camera_y: camera.origin.y,
            zoom: camera.zoom,
            is_dark: req.is_dark,
            node_count,
            draw_ops,
            png_bytes,
        },
    })
}
