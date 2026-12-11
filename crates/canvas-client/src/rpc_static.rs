//! Typed JSON RPC entrypoint for cold stateless helpers in `canvas-client`.
//!
//! Collapses ~29 cold C-ABI / WASM static exports into one `static_call_json` entrypoint while
//! binary/120Hz helpers (`inject_png_cicp_chunk`, `rgba_to_luma_grid_32`, `sample_luma_grid_32`,
//! mesh packs, `detect_media_mime`) stay direct zero-copy bindings.

use crate::rpc_schema::{define_rpc, null_json, to_json, to_json_or};
use crate::{
    LiveWidgetEligibilityRequest, LiveWidgetUvRect, SwitcherBoard, SyncTransportEvent,
    SyncTransportFsm, SyncTransportStepOutput,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

fn json_call<Req: DeserializeOwned, Res: Serialize>(
    raw: &str,
    fallback: &str,
    f: impl FnOnce(&Req) -> Res,
) -> String {
    serde_json::from_str::<Req>(raw)
        .map_or_else(|_| fallback.to_owned(), |r| to_json_or(&f(&r), fallback))
}

/// Dispatch any cold stateless helper via a tagged JSON request (`{"op":"..."}`) and return JSON.
#[must_use]
pub fn static_call_json(req_json: &str) -> String {
    serde_json::from_str::<StaticCall>(req_json).map_or_else(|_| null_json(), dispatch_static)
}

define_rpc! {
    enum StaticCall;
    fn dispatch_static() {
        StyleSchema => canvas_engine::style_schema_json(),
        IsSafeWidgetSnapshotUrl { url: String } =>
            to_json(&canvas_schema::is_safe_widget_snapshot_url(&url)),
        PqByteFromSdrMult { sdr_mult: Option<f64> } =>
            to_json(&crate::pq_byte_from_sdr_mult(sdr_mult.unwrap_or(f64::NAN))),
        BuildDevStressScene { preset: String, blob_hashes_json: String } =>
            crate::build_dev_stress_scene_json(&preset, &blob_hashes_json),
        ComputeLiveWidgetSlice { request_json: String } =>
            json_call(&request_json, "null", crate::compute_live_widget_slice),
        RemapQuadUvsForSlice {
            u0: Option<f64>,
            v0: Option<f64>,
            u1: Option<f64>,
            v1: Option<f64>,
        } => to_json_or(
            &crate::remap_quad_uvs_for_slice(LiveWidgetUvRect {
                u0: u0.unwrap_or(f64::NAN),
                v0: v0.unwrap_or(f64::NAN),
                u1: u1.unwrap_or(f64::NAN),
                v1: v1.unwrap_or(f64::NAN),
            }),
            "{}",
        ),
        BuildWidgetSrcdoc { spec_json: String } =>
            json_call(&spec_json, "\"\"", crate::build_widget_srcdoc),
        EscapeValidInlineState { raw: String } =>
            to_json(&crate::escape_valid_inline_state_json(&raw)),
        ParseWidgetPostMessage { raw_json: String } =>
            crate::parse_widget_post_message_json(&raw_json),
        ClassifySyncCloseCode { code: u32 } => to_json(&crate::classify_sync_close_code(code)),
        ClassifySyncHttpStatus { status: u32 } => to_json(&crate::classify_sync_http_status(status)),
        NormalizeWsBase { raw: String } => to_json(&crate::normalize_ws_base(&raw)),
        NormalizeHttpBase { raw: String } => to_json(&crate::normalize_http_base(&raw)),
        LooksLikeSyncEnvelope { text: String } => to_json(&crate::looks_like_sync_envelope(&text)),
        ExtractBoardMetaTitle { raw: String } => to_json(&crate::extract_board_meta_title(&raw)),
        ExtractAgentTurn { raw: String } => crate::extract_agent_turn_json(&raw),
        SyncFsmInit { config_json: String } => to_json_or(
            &SyncTransportFsm::new(serde_json::from_str(&config_json).unwrap_or_default()),
            "{}",
        ),
        SyncFsmStep { state_json: String, event_json: String } => json_call(
            &state_json,
            r#"{"state":null,"effects":[]}"#,
            |s: &SyncTransportFsm| {
                let mut state = s.clone();
                let effects = serde_json::from_str::<SyncTransportEvent>(&event_json)
                    .map_or_else(|_| Vec::new(), |ev| state.step(ev));
                SyncTransportStepOutput { state, effects }
            },
        ),
        IsWidgetLiveEligible { request_json: String } => json_call(
            &request_json,
            "false",
            |r: &LiveWidgetEligibilityRequest| {
                crate::is_widget_live_eligible(
                    &r.widget,
                    r.read_only,
                    r.already_live,
                    r.use_deep_zoom_for_snapshot,
                )
            },
        ),
        ReconcileLiveWidgetPool { request_json: String } => json_call(
            &request_json,
            r#"{"live_ids":[],"evicted_ids":[],"deferred_newcomers":false}"#,
            crate::reconcile_live_widget_pool,
        ),
        ComputeHitchMetrics { samples_json: String, budget_ms: Option<f64> } => to_json_or(
            &crate::compute_hitch_metrics(
                &serde_json::from_str::<Vec<f64>>(&samples_json).unwrap_or_default(),
                budget_ms.unwrap_or(f64::NAN),
            ),
            r#"{"active_ms":0,"hitch_ms_per_sec":0,"worst_1s_hitch_ms_per_sec":0,"hitch_frames":0}"#,
        ),
        InferDisplayRefresh { samples_json: String } => to_json_or(
            &crate::infer_display_refresh(
                &serde_json::from_str::<Vec<f64>>(&samples_json).unwrap_or_default(),
            ),
            r#"{"refresh_hz":60,"budget_ms":16.67}"#,
        ),
        ResolveAdaptiveObsidian {
            luminance: Option<f64>,
            current_obsidian: bool,
            fallback_light_theme: bool,
        } => to_json(&crate::resolve_adaptive_obsidian(
            luminance.unwrap_or(f64::NAN),
            current_obsidian,
            fallback_light_theme,
        )),
        ParsePdfPageRange { raw: String, max_pages: u32 } =>
            to_json(&crate::parse_pdf_page_range(&raw, max_pages)),
        ClampMediaWorldSize { natural_w: Option<f64>, natural_h: Option<f64> } => to_json_or(
            &crate::clamp_media_world_size(
                natural_w.unwrap_or(f64::NAN),
                natural_h.unwrap_or(f64::NAN),
            ),
            r#"{"width":320.0,"height":240.0}"#,
        ),
        ClampPdfPageSize { width_pt: Option<f64>, height_pt: Option<f64> } => to_json_or(
            &crate::clamp_pdf_page_size(
                width_pt.unwrap_or(f64::NAN),
                height_pt.unwrap_or(f64::NAN),
            ),
            r#"{"width":459.0,"height":594.0}"#,
        ),
        ParseTagsInput { raw: String } => to_json_or(&crate::parse_tags_input(&raw), "[]"),
        QueryBoardSwitcher { request_json: String } => json_call(
            &request_json,
            r#"{"filtered":[],"sections":[],"archivedBoards":[],"nextFolderFilter":{"kind":"all"}}"#,
            crate::query_board_switcher,
        ),
        PickFallbackBoard { boards_json: String, deleted_id: String } => {
            json_call(&boards_json, "null", |boards: &Vec<SwitcherBoard>| {
                boards
                    .iter()
                    .find(|b| b.id != deleted_id && !b.archived)
                    .cloned()
            })
        },
    }
}
