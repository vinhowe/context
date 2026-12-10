//! Shared Sans-IO Rust client core used by both `canvas-ffi` (iPad Swift/Metal)
//! and `canvas-wasm` (Web/Electron WebGPU).
//!
//! Owns the unified `CanvasClientCore` handle over `CanvasEngine` plus shared client-side
//! domain logic (dev stress benchmark scene builder, viewport-clipped live widget slice planner,
//! 3D toolbar spring physics, and snapshot URL validation) so Web and iPad never duplicate it.

pub mod backdrop_luma;
pub mod board_switcher;
pub mod dev_stress;
pub mod live_widget_slice;
pub mod logo_3d;
pub mod media_create;
pub mod media_import;
pub mod perf_metrics;
pub mod png_hdr;
mod rpc_helpers;
mod rpc_instance;
mod rpc_schema;
mod rpc_static;
pub mod sync_fsm;
pub mod sync_protocol;
pub mod toolbar_3d;
pub mod toolbar_3d_mesh;
pub mod widget_doc;
pub mod widget_pool;
pub mod widget_spec;

use canvas_engine::CanvasEngine;
use canvas_math::{Oklch, Vec2};
use canvas_schema::{BoardId, InputEvent, StylusSample};

pub use backdrop_luma::{
    BACKDROP_HYSTERESIS_HIGH, BACKDROP_HYSTERESIS_LOW, LUMA_GRID_SIZE, linear_rgb_to_perceptual_l,
    resolve_adaptive_obsidian, rgba_to_luma_grid_32, sample_luma_grid_32,
};
pub use board_switcher::{
    BoardSwitcherQueryRequest, BoardSwitcherQueryResult, SwitcherBoard, SwitcherFolder,
    SwitcherFolderFilter, SwitcherSection, parse_tags_input, query_board_switcher,
};
pub use canvas_schema::is_safe_widget_snapshot_url;
pub use dev_stress::{DevStressPreset, build_dev_stress_scene_json};
pub use live_widget_slice::{
    LiveWidgetPose, LiveWidgetSlice, LiveWidgetSliceRequest, LiveWidgetUvRect, QuadUvRemap,
    compute_live_widget_slice, compute_visible_quad_uv_rect, remap_quad_uvs_for_slice,
    uv_rect_covers,
};
pub use logo_3d::step_and_pack_logo_3d_flat;
pub use media_import::{
    WorldSize, clamp_media_world_size, clamp_pdf_page_size, detect_media_mime, parse_pdf_page_range,
};
pub use perf_metrics::{
    DisplayRefreshBudget, HITCH_TOLERANCE_MS, HitchMetrics, compute_hitch_metrics,
    infer_display_refresh,
};
pub use png_hdr::{inject_png_cicp_chunk, pq_byte_from_sdr_mult};
pub use rpc_static::static_call_json;
pub use sync_fsm::{
    SyncAuthErrorReason, SyncHydrationOutcome, SyncTerminalReason, SyncTransportConfig,
    SyncTransportEffect, SyncTransportEvent, SyncTransportFsm, SyncTransportPhase,
    SyncTransportStepOutput, SyncUiStatus,
};
pub use sync_protocol::{
    SYNC_CLOSE_BOARD_DELETED, SYNC_CLOSE_EXPIRED, SYNC_CLOSE_REVOKED, SYNC_DISPOSITION_DELETED,
    SYNC_DISPOSITION_EXPIRED, SYNC_DISPOSITION_RETRY, SYNC_DISPOSITION_REVOKED,
    classify_sync_close_code, classify_sync_http_status, extract_agent_turn_json,
    extract_board_meta_title, looks_like_sync_envelope, normalize_http_base, normalize_ws_base,
};
pub use toolbar_3d::{
    Toolbar3DPointer, Toolbar3DSlotInput, ToolbarIconSpring, step_and_pack_toolbar_icon,
    step_and_pack_toolbar_icon_flat,
};
pub use toolbar_3d_mesh::{
    IconMeshRange, TOOLBAR_MESH_PACK_MAGIC, ToolbarBezierChunk, ToolbarBezierSegment,
    ToolbarIconMeta, ToolbarIconsAsset, build_context_logo_asset, build_context_logo_mesh_pack,
    build_toolbar_mesh_pack,
};
pub use widget_doc::{
    MAX_WIDGET_ERROR_CHARS, MAX_WIDGET_STATE_BYTES, WIDGET_CSP, WIDGET_RESTING_CSP,
    WidgetSrcdocSpec, build_widget_srcdoc, escape_html, escape_inline_json,
    escape_valid_inline_state_json, parse_widget_post_message_json, validate_widget_state_json,
};
pub use widget_pool::{
    LIVE_WIDGET_DEEP_ZOOM_EVICT_MIN_ZOOM, LIVE_WIDGET_DEEP_ZOOM_PROMOTE_MIN_ZOOM,
    LIVE_WIDGET_EVICT_MIN_H, LIVE_WIDGET_EVICT_MIN_W, LIVE_WIDGET_EVICT_MIN_ZOOM,
    LIVE_WIDGET_PROMOTE_MIN_H, LIVE_WIDGET_PROMOTE_MIN_W, LIVE_WIDGET_PROMOTE_MIN_ZOOM,
    LiveWidgetCandidate, LiveWidgetEligibilityRequest, LiveWidgetPoolMode,
    LiveWidgetPoolReconcileRequest, LiveWidgetPoolReconcileResult, is_widget_live_eligible,
    reconcile_live_widget_pool,
};

/// Unified client core handle wrapping `CanvasEngine` and shared client marshaling.
#[derive(Debug)]
pub struct CanvasClientCore {
    pub engine: CanvasEngine,
    pub last_viewport: Vec2,
}

impl CanvasClientCore {
    /// Construct a new client core bound to `board_id`.
    #[must_use]
    pub fn new(board_id: String) -> Self {
        Self {
            engine: CanvasEngine::new(BoardId(board_id)),
            last_viewport: Vec2::new(1280.0, 800.0),
        }
    }

    /// Borrow the underlying headless `CanvasEngine`.
    #[must_use]
    pub const fn engine(&self) -> &CanvasEngine {
        &self.engine
    }

    /// Mutably borrow the underlying headless `CanvasEngine`.
    pub const fn engine_mut(&mut self) -> &mut CanvasEngine {
        &mut self.engine
    }

    /// Last viewport dimensions passed to `prepare_frame`.
    #[must_use]
    pub const fn last_viewport(&self) -> Vec2 {
        self.last_viewport
    }

    /// Update the cached viewport dimensions (when finite and positive) and prepare the next GPU frame.
    pub fn prepare_frame(
        &mut self,
        viewport_w: f64,
        viewport_h: f64,
    ) -> canvas_engine::GpuFrame<'_> {
        let vp = Vec2::new(viewport_w, viewport_h);
        if viewport_w.is_finite() && viewport_h.is_finite() && viewport_w > 0.0 && viewport_h > 0.0
        {
            self.last_viewport = vp;
        }
        self.engine.prepare_frame(vp)
    }

    /// Serialize image assets referenced by the most recently prepared tile-bake frame as JSON.
    #[must_use]
    pub fn tile_bake_image_assets_json(&self) -> String {
        let assets = self
            .engine
            .scratch()
            .last_tile_bake_frame()
            .map_or(&[][..], |f| f.image_assets);
        serde_json::to_string(assets).unwrap_or_else(|_| "[]".to_owned())
    }

    pub fn pan(&mut self, dx: f64, dy: f64) {
        self.engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(dx, dy),
        });
    }

    pub fn zoom(&mut self, anchor_x: f64, anchor_y: f64, factor: f64) {
        self.engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(anchor_x, anchor_y),
            factor,
        });
    }

    pub fn pointer_cancel(&mut self) {
        self.engine.handle_input(&InputEvent::PointerCancel);
    }

    pub fn pointer_down_unified(
        &mut self,
        pos: (f64, f64),
        ts_ms: f64,
        pressure: f32,
        mods_and_pan: (u8, bool),
    ) {
        let (x, y) = pos;
        let (mods, force_pan) = mods_and_pan;
        self.engine
            .pointer_down_unified(make_sample(x, y, ts_ms, pressure), mods, force_pan);
    }

    pub fn pointer_move_unified_batch(&mut self, packed: &[f64], mods: u8) {
        let samples = decode_packed_samples(packed);
        if !samples.is_empty() {
            self.engine.pointer_move_unified(&samples, mods);
        }
    }

    pub fn pointer_up_unified(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .pointer_up_unified(make_sample(x, y, ts_ms, pressure));
    }

    pub fn pointer_hover_unified(&mut self, screen_x: f64, screen_y: f64, mods: u8) {
        self.engine
            .pointer_hover_unified_mods(Vec2::new(screen_x, screen_y), mods);
    }

    pub fn queue_presence(&mut self, screen_x: f64, screen_y: f64, visible: bool) {
        let pos = visible.then(|| Vec2::new(screen_x, screen_y));
        self.engine.queue_presence_screen(pos);
    }
}

pub(crate) fn sanitize_oklch(l: f32, c: f32, h: f32, a: f32) -> Option<Oklch> {
    if !(l.is_finite() && c.is_finite() && h.is_finite() && a.is_finite()) {
        return None;
    }
    Some(Oklch::new(
        l.clamp(0.0, 1.0),
        c.clamp(0.0, 1.0),
        h.rem_euclid(360.0),
        a.clamp(0.0, 1.0),
    ))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "finite ms timestamp fits i64"
)]
pub(crate) fn finite_ms(ts_ms: f64) -> i64 {
    if ts_ms.is_finite() { ts_ms as i64 } else { 0 }
}

pub(crate) fn make_sample(x: f64, y: f64, ts_ms: f64, pressure: f32) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: finite_ms(ts_ms),
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

pub(crate) fn decode_packed_samples(packed: &[f64]) -> Vec<StylusSample> {
    let mut samples = Vec::with_capacity(packed.len() / 4);
    for chunk in packed.chunks_exact(4) {
        if let [x, y, ts_ms, pressure] = *chunk {
            #[expect(clippy::cast_possible_truncation, reason = "stylus pressure is f32")]
            samples.push(make_sample(x, y, ts_ms, pressure as f32));
        }
    }
    samples
}
