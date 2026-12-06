//! Typed JSON RPC entrypoint for cold stateless helpers in `canvas-client`.
//!
//! Collapses ~29 cold C-ABI / WASM static exports into one `static_call_json` entrypoint while
//! binary/120Hz helpers (`inject_png_cicp_chunk`, `rgba_to_luma_grid_32`, `sample_luma_grid_32`,
//! mesh packs, `detect_media_mime`) stay direct zero-copy bindings.

use crate::{
    LiveWidgetEligibilityRequest, LiveWidgetUvRect, SwitcherBoard, SyncTransportEvent,
    SyncTransportFsm, SyncTransportStepOutput,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum StaticCall {
    StyleSchema,
    IsSafeWidgetSnapshotUrl {
        url: String,
    },
    PqByteFromSdrMult {
        sdr_mult: Option<f64>,
    },
    BuildDevStressScene {
        preset: String,
        blob_hashes_json: String,
    },
    ComputeLiveWidgetSlice {
        request_json: String,
    },
    RemapQuadUvsForSlice {
        u0: Option<f64>,
        v0: Option<f64>,
        u1: Option<f64>,
        v1: Option<f64>,
    },
    BuildWidgetSrcdoc {
        spec_json: String,
    },
    EscapeValidInlineState {
        raw: String,
    },
    ParseWidgetPostMessage {
        raw_json: String,
    },
    ClassifySyncCloseCode {
        code: u32,
    },
    ClassifySyncHttpStatus {
        status: u32,
    },
    NormalizeWsBase {
        raw: String,
    },
    NormalizeHttpBase {
        raw: String,
    },
    LooksLikeSyncEnvelope {
        text: String,
    },
    ExtractBoardMetaTitle {
        raw: String,
    },
    ExtractAgentTurn {
        raw: String,
    },
    SyncFsmInit {
        config_json: String,
    },
    SyncFsmStep {
        state_json: String,
        event_json: String,
    },
    IsWidgetLiveEligible {
        request_json: String,
    },
    ReconcileLiveWidgetPool {
        request_json: String,
    },
    ComputeHitchMetrics {
        samples_json: String,
        budget_ms: Option<f64>,
    },
    InferDisplayRefresh {
        samples_json: String,
    },
    ResolveAdaptiveObsidian {
        luminance: Option<f64>,
        current_obsidian: bool,
        fallback_light_theme: bool,
    },
    ParsePdfPageRange {
        raw: String,
        max_pages: u32,
    },
    ClampMediaWorldSize {
        natural_w: Option<f64>,
        natural_h: Option<f64>,
    },
    ClampPdfPageSize {
        width_pt: Option<f64>,
        height_pt: Option<f64>,
    },
    ParseTagsInput {
        raw: String,
    },
    QueryBoardSwitcher {
        request_json: String,
    },
    PickFallbackBoard {
        boards_json: String,
        deleted_id: String,
    },
}

fn to_json<T: Serialize>(val: &T) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| "null".to_owned())
}

fn to_json_or<T: Serialize>(val: &T, fallback: &str) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| fallback.to_owned())
}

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
    serde_json::from_str::<StaticCall>(req_json).map_or_else(|_| "null".to_owned(), dispatch_static)
}

fn dispatch_static(req: StaticCall) -> String {
    use StaticCall as S;
    match req {
        S::StyleSchema => canvas_engine::style_schema_json(),
        S::IsSafeWidgetSnapshotUrl { url } => {
            to_json(&canvas_schema::is_safe_widget_snapshot_url(&url))
        }
        S::PqByteFromSdrMult { sdr_mult } => {
            to_json(&crate::pq_byte_from_sdr_mult(sdr_mult.unwrap_or(f64::NAN)))
        }
        S::BuildDevStressScene {
            preset,
            blob_hashes_json,
        } => crate::build_dev_stress_scene_json(&preset, &blob_hashes_json),
        S::ComputeLiveWidgetSlice { request_json } => {
            json_call(&request_json, "null", crate::compute_live_widget_slice)
        }
        S::RemapQuadUvsForSlice { u0, v0, u1, v1 } => to_json_or(
            &crate::remap_quad_uvs_for_slice(LiveWidgetUvRect {
                u0: u0.unwrap_or(f64::NAN),
                v0: v0.unwrap_or(f64::NAN),
                u1: u1.unwrap_or(f64::NAN),
                v1: v1.unwrap_or(f64::NAN),
            }),
            "{}",
        ),
        S::BuildWidgetSrcdoc { spec_json } => {
            json_call(&spec_json, "\"\"", crate::build_widget_srcdoc)
        }
        S::EscapeValidInlineState { raw } => to_json(&crate::escape_valid_inline_state_json(&raw)),
        S::ParseWidgetPostMessage { raw_json } => crate::parse_widget_post_message_json(&raw_json),
        S::ClassifySyncCloseCode { code } => to_json(&crate::classify_sync_close_code(code)),
        S::ClassifySyncHttpStatus { status } => to_json(&crate::classify_sync_http_status(status)),
        S::NormalizeWsBase { raw } => to_json(&crate::normalize_ws_base(&raw)),
        S::NormalizeHttpBase { raw } => to_json(&crate::normalize_http_base(&raw)),
        S::LooksLikeSyncEnvelope { text } => to_json(&crate::looks_like_sync_envelope(&text)),
        S::ExtractBoardMetaTitle { raw } => to_json(&crate::extract_board_meta_title(&raw)),
        S::ExtractAgentTurn { raw } => crate::extract_agent_turn_json(&raw),
        S::SyncFsmInit { config_json } => to_json_or(
            &SyncTransportFsm::new(serde_json::from_str(&config_json).unwrap_or_default()),
            "{}",
        ),
        S::SyncFsmStep {
            state_json,
            event_json,
        } => json_call(
            &state_json,
            r#"{"state":null,"effects":[]}"#,
            |s: &SyncTransportFsm| {
                let mut state = s.clone();
                let effects = serde_json::from_str::<SyncTransportEvent>(&event_json)
                    .map_or_else(|_| Vec::new(), |ev| state.step(ev));
                SyncTransportStepOutput { state, effects }
            },
        ),
        S::IsWidgetLiveEligible { request_json } => json_call(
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
        other => dispatch_static_tail(other),
    }
}

fn dispatch_static_tail(req: StaticCall) -> String {
    use StaticCall as S;
    match req {
        S::ReconcileLiveWidgetPool { request_json } => json_call(
            &request_json,
            r#"{"live_ids":[],"evicted_ids":[],"deferred_newcomers":false}"#,
            crate::reconcile_live_widget_pool,
        ),
        S::ComputeHitchMetrics {
            samples_json,
            budget_ms,
        } => to_json_or(
            &crate::compute_hitch_metrics(
                &serde_json::from_str::<Vec<f64>>(&samples_json).unwrap_or_default(),
                budget_ms.unwrap_or(f64::NAN),
            ),
            r#"{"active_ms":0,"hitch_ms_per_sec":0,"worst_1s_hitch_ms_per_sec":0,"hitch_frames":0}"#,
        ),
        S::InferDisplayRefresh { samples_json } => to_json_or(
            &crate::infer_display_refresh(
                &serde_json::from_str::<Vec<f64>>(&samples_json).unwrap_or_default(),
            ),
            r#"{"refresh_hz":60,"budget_ms":16.67}"#,
        ),
        S::ResolveAdaptiveObsidian {
            luminance,
            current_obsidian,
            fallback_light_theme,
        } => to_json(&crate::resolve_adaptive_obsidian(
            luminance.unwrap_or(f64::NAN),
            current_obsidian,
            fallback_light_theme,
        )),
        S::ParsePdfPageRange { raw, max_pages } => {
            to_json(&crate::parse_pdf_page_range(&raw, max_pages))
        }
        S::ClampMediaWorldSize {
            natural_w,
            natural_h,
        } => to_json_or(
            &crate::clamp_media_world_size(
                natural_w.unwrap_or(f64::NAN),
                natural_h.unwrap_or(f64::NAN),
            ),
            r#"{"width":320.0,"height":240.0}"#,
        ),
        S::ClampPdfPageSize {
            width_pt,
            height_pt,
        } => to_json_or(
            &crate::clamp_pdf_page_size(
                width_pt.unwrap_or(f64::NAN),
                height_pt.unwrap_or(f64::NAN),
            ),
            r#"{"width":459.0,"height":594.0}"#,
        ),
        S::ParseTagsInput { raw } => to_json_or(&crate::parse_tags_input(&raw), "[]"),
        S::QueryBoardSwitcher { request_json } => json_call(
            &request_json,
            r#"{"filtered":[],"sections":[],"archivedBoards":[],"nextFolderFilter":{"kind":"all"}}"#,
            crate::query_board_switcher,
        ),
        S::PickFallbackBoard {
            boards_json,
            deleted_id,
        } => json_call(&boards_json, "null", |boards: &Vec<SwitcherBoard>| {
            boards
                .iter()
                .find(|b| b.id != deleted_id && !b.archived)
                .cloned()
        }),
        _ => "null".to_owned(),
    }
}
