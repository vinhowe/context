//! Typed JSON RPC entrypoint for cold stateless helpers in `canvas-client`.
//!
//! Collapses ~29 cold C-ABI / WASM static exports into one `static_call_json` entrypoint while
//! binary/120Hz helpers (`inject_png_cicp_chunk`, `rgba_to_luma_grid_32`, `sample_luma_grid_32`,
//! mesh packs, `detect_media_mime`) stay direct zero-copy bindings.

use serde::Deserialize;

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

fn to_json<T: serde::Serialize>(val: &T) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| "null".to_owned())
}

/// Dispatch any cold stateless helper via a tagged JSON request (`{"op":"..."}`) and return JSON.
#[must_use]
pub fn static_call_json(req_json: &str) -> String {
    let Ok(req) = serde_json::from_str::<StaticCall>(req_json) else {
        return "null".to_owned();
    };
    dispatch_static(req)
}

fn dispatch_static(req: StaticCall) -> String {
    match req {
        StaticCall::StyleSchema => crate::style_schema_json(),
        StaticCall::IsSafeWidgetSnapshotUrl { url } => {
            to_json(&crate::is_safe_widget_snapshot_url(&url))
        }
        StaticCall::PqByteFromSdrMult { sdr_mult } => {
            to_json(&crate::pq_byte_from_sdr_mult(sdr_mult.unwrap_or(f64::NAN)))
        }
        StaticCall::BuildDevStressScene {
            preset,
            blob_hashes_json,
        } => crate::build_dev_stress_scene_json(&preset, &blob_hashes_json),
        StaticCall::ComputeLiveWidgetSlice { request_json } => {
            crate::compute_live_widget_slice_json(&request_json)
        }
        StaticCall::RemapQuadUvsForSlice { u0, v0, u1, v1 } => {
            crate::remap_quad_uvs_for_slice_json(
                u0.unwrap_or(f64::NAN),
                v0.unwrap_or(f64::NAN),
                u1.unwrap_or(f64::NAN),
                v1.unwrap_or(f64::NAN),
            )
        }
        StaticCall::BuildWidgetSrcdoc { spec_json } => {
            to_json(&crate::build_widget_srcdoc_json(&spec_json))
        }
        StaticCall::EscapeValidInlineState { raw } => {
            to_json(&crate::escape_valid_inline_state_json(&raw))
        }
        StaticCall::ParseWidgetPostMessage { raw_json } => {
            crate::parse_widget_post_message_json(&raw_json)
        }
        StaticCall::ClassifySyncCloseCode { code } => {
            to_json(&crate::classify_sync_close_code(code))
        }
        StaticCall::ClassifySyncHttpStatus { status } => {
            to_json(&crate::classify_sync_http_status(status))
        }
        StaticCall::NormalizeWsBase { raw } => to_json(&crate::normalize_ws_base(&raw)),
        StaticCall::NormalizeHttpBase { raw } => to_json(&crate::normalize_http_base(&raw)),
        StaticCall::LooksLikeSyncEnvelope { text } => {
            to_json(&crate::looks_like_sync_envelope(&text))
        }
        StaticCall::ExtractBoardMetaTitle { raw } => {
            to_json(&crate::extract_board_meta_title(&raw))
        }
        StaticCall::ExtractAgentTurn { raw } => crate::extract_agent_turn_json(&raw),
        other => dispatch_static_tail(other),
    }
}

fn dispatch_static_tail(req: StaticCall) -> String {
    match req {
        StaticCall::SyncFsmInit { config_json } => crate::sync_fsm_init_json(&config_json),
        StaticCall::SyncFsmStep {
            state_json,
            event_json,
        } => crate::sync_fsm_step_json(&state_json, &event_json),
        StaticCall::IsWidgetLiveEligible { request_json } => {
            to_json(&crate::is_widget_live_eligible_json(&request_json))
        }
        StaticCall::ReconcileLiveWidgetPool { request_json } => {
            crate::reconcile_live_widget_pool_json(&request_json)
        }
        StaticCall::ComputeHitchMetrics {
            samples_json,
            budget_ms,
        } => crate::compute_hitch_metrics_json(&samples_json, budget_ms.unwrap_or(f64::NAN)),
        StaticCall::InferDisplayRefresh { samples_json } => {
            crate::infer_display_refresh_json(&samples_json)
        }
        StaticCall::ResolveAdaptiveObsidian {
            luminance,
            current_obsidian,
            fallback_light_theme,
        } => to_json(&crate::resolve_adaptive_obsidian(
            luminance.unwrap_or(f64::NAN),
            current_obsidian,
            fallback_light_theme,
        )),
        StaticCall::ParsePdfPageRange { raw, max_pages } => {
            crate::parse_pdf_page_range_json(&raw, max_pages)
        }
        StaticCall::ClampMediaWorldSize {
            natural_w,
            natural_h,
        } => crate::clamp_media_world_size_json(
            natural_w.unwrap_or(f64::NAN),
            natural_h.unwrap_or(f64::NAN),
        ),
        StaticCall::ClampPdfPageSize {
            width_pt,
            height_pt,
        } => crate::clamp_pdf_page_size_json(
            width_pt.unwrap_or(f64::NAN),
            height_pt.unwrap_or(f64::NAN),
        ),
        StaticCall::ParseTagsInput { raw } => crate::parse_tags_input_json(&raw),
        StaticCall::QueryBoardSwitcher { request_json } => {
            crate::query_board_switcher_json(&request_json)
        }
        StaticCall::PickFallbackBoard {
            boards_json,
            deleted_id,
        } => crate::pick_fallback_board_json(&boards_json, &deleted_id),
        _ => "null".to_owned(),
    }
}
