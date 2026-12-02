//! Lightweight local hitch-telemetry ingestion & commit-over-commit summary endpoints.
//! Appends idle-flushed client perf beacons to `<data_dir>/perf-telemetry.jsonl` (8 MiB rotation).

use crate::AppState;
use crate::store::now_unix_ms;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const PERF_LOG_FILENAME: &str = "perf-telemetry.jsonl";
const PERF_LOG_BACKUP: &str = "perf-telemetry.jsonl.1";
const MAX_LOG_BYTES: u64 = 8 * 1024 * 1024;
const MAX_TOP_HITCHES: usize = 5;
const DEFAULT_SUMMARY_LIMIT: usize = 200;
const MAX_SUMMARY_LIMIT: usize = 2000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfHitchSample {
    pub gap_ms: f64,
    #[serde(default)]
    pub input_ms: f64,
    #[serde(default)]
    pub cpu_ms: f64,
    #[serde(default)]
    pub wasm_ms: f64,
    #[serde(default)]
    pub gpu_ms: f64,
    #[serde(default)]
    pub gesture: String,
    #[serde(default)]
    pub zoom: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaf_script: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub render_phase: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfBeaconInput {
    pub platform: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_id: Option<String>,
    #[serde(default = "default_refresh_hz")]
    pub refresh_hz: u16,
    #[serde(default = "default_budget_ms")]
    pub budget_ms: f64,
    #[serde(default)]
    pub active_ms: f64,
    #[serde(default)]
    pub frames: u32,
    #[serde(default)]
    pub hitch_ms_per_sec: f64,
    #[serde(default)]
    pub worst_1s_hitch_ms_per_sec: f64,
    #[serde(default)]
    pub p50_frame_ms: f64,
    #[serde(default)]
    pub p95_frame_ms: f64,
    #[serde(default)]
    pub p99_frame_ms: f64,
    #[serde(default)]
    pub max_frame_ms: f64,
    #[serde(default)]
    pub p95_input_ms: f64,
    #[serde(default)]
    pub p95_cpu_ms: f64,
    #[serde(default)]
    pub p95_gpu_ms: f64,
    #[serde(default)]
    pub p95_gpu_exec_ms: f64,
    #[serde(default)]
    pub hitch_frames: u32,
    #[serde(default)]
    pub gpu_error_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_gpu_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_lost_reason: Option<String>,
    #[serde(default)]
    pub failed_live_uploads: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_pass_breakdown: Option<String>,
    #[serde(default)]
    pub top_hitches: Vec<PerfHitchSample>,
}

fn default_refresh_hz() -> u16 {
    60
}

fn default_budget_ms() -> f64 {
    16.67
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredPerfBeacon {
    pub received_at_ms: u64,
    #[serde(flatten)]
    pub beacon: PerfBeaconInput,
}

#[derive(Debug, Deserialize)]
pub struct PerfSummaryQuery {
    pub limit: Option<usize>,
    pub platform: Option<String>,
    pub commit: Option<String>,
    pub board_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PerfGroupSummary {
    pub commit: String,
    pub platform: String,
    pub beacons: usize,
    pub total_active_sec: f64,
    pub p50_hitch_ms_per_sec: f64,
    pub p95_hitch_ms_per_sec: f64,
    pub max_worst_1s_hitch_ms_per_sec: f64,
    pub p95_frame_ms: f64,
    pub p95_input_ms: f64,
    pub p95_cpu_ms: f64,
    pub p95_gpu_ms: f64,
    pub p95_gpu_exec_ms: f64,
    pub gpu_errors: u32,
    pub failed_live_uploads: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_gpu_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_pass_breakdown: Option<String>,
    pub worst_hitches: Vec<PerfHitchSample>,
}

#[derive(Debug, Serialize)]
pub struct PerfSummaryResponse {
    pub total_beacons: usize,
    pub groups: Vec<PerfGroupSummary>,
}

fn clamp_str(raw: String, max_len: usize) -> String {
    raw.trim().chars().take(max_len).collect()
}

fn sanitize_beacon(mut input: PerfBeaconInput) -> Result<PerfBeaconInput, &'static str> {
    input.platform = clamp_str(input.platform, 32);
    if input.platform.is_empty() {
        return Err("platform is required");
    }
    input.device = input.device.map(|s| clamp_str(s, 64)).filter(|s| !s.is_empty());
    input.commit = input.commit.map(|s| clamp_str(s, 40)).filter(|s| !s.is_empty());
    input.board_id = input.board_id.map(|s| clamp_str(s, 64)).filter(|s| !s.is_empty());
    input.last_gpu_error = input
        .last_gpu_error
        .map(|s| clamp_str(s, 160))
        .filter(|s| !s.is_empty());
    input.device_lost_reason = input
        .device_lost_reason
        .map(|s| clamp_str(s, 80))
        .filter(|s| !s.is_empty());
    input.gpu_pass_breakdown = input
        .gpu_pass_breakdown
        .map(|s| clamp_str(s, 160))
        .filter(|s| !s.is_empty());
    input.top_hitches.truncate(MAX_TOP_HITCHES);
    for h in &mut input.top_hitches {
        h.gesture = clamp_str(std::mem::take(&mut h.gesture), 32);
        h.loaf_script = h
            .loaf_script
            .take()
            .map(|s| clamp_str(s, 120))
            .filter(|s| !s.is_empty());
        h.render_phase = h
            .render_phase
            .take()
            .map(|s| clamp_str(s, 120))
            .filter(|s| !s.is_empty());
    }
    Ok(input)
}

fn perf_log_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PERF_LOG_FILENAME)
}

pub fn append_beacon(data_dir: &Path, input: PerfBeaconInput) -> Result<(), String> {
    let clean = sanitize_beacon(input).map_err(str::to_owned)?;
    fs::create_dir_all(data_dir).map_err(|e| format!("create data_dir: {e}"))?;
    let path = perf_log_path(data_dir);
    if let Ok(meta) = fs::metadata(&path)
        && meta.len() >= MAX_LOG_BYTES
    {
        let backup = data_dir.join(PERF_LOG_BACKUP);
        let _ = fs::rename(&path, &backup);
    }
    let record = StoredPerfBeacon {
        received_at_ms: now_unix_ms(),
        beacon: clean,
    };
    let line = serde_json::to_string(&record).map_err(|e| format!("serialize perf beacon: {e}"))?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("open perf log: {e}"))?;
    writeln!(file, "{line}").map_err(|e| format!("write perf log: {e}"))?;
    Ok(())
}

fn percentile_f64(values: &[f64], p: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let idx = ((sorted.len() as f64) * p).floor() as usize;
    let clamped = idx.min(sorted.len() - 1);
    (sorted[clamped] * 100.0).round() / 100.0
}

pub fn summarize_beacons(
    data_dir: &Path,
    limit: usize,
    platform_filter: Option<&str>,
    commit_filter: Option<&str>,
    board_filter: Option<&str>,
) -> PerfSummaryResponse {
    let path = perf_log_path(data_dir);
    let raw = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(_) => {
            return PerfSummaryResponse {
                total_beacons: 0,
                groups: Vec::new(),
            };
        }
    };
    let mut records: Vec<StoredPerfBeacon> = raw
        .lines()
        .filter_map(|line| serde_json::from_str::<StoredPerfBeacon>(line).ok())
        .filter(|r| {
            platform_filter.is_none_or(|p| r.beacon.platform.eq_ignore_ascii_case(p))
                && commit_filter.is_none_or(|c| {
                    r.beacon
                        .commit
                        .as_deref()
                        .is_some_and(|bc| bc.starts_with(c))
                })
                && board_filter.is_none_or(|b| r.beacon.board_id.as_deref() == Some(b))
        })
        .collect();
    if records.len() > limit {
        records = records.split_off(records.len() - limit);
    }

    let mut grouped: BTreeMap<(String, String), Vec<&PerfBeaconInput>> = BTreeMap::new();
    for rec in &records {
        let commit = rec
            .beacon
            .commit
            .clone()
            .unwrap_or_else(|| "unknown".to_owned());
        grouped
            .entry((commit, rec.beacon.platform.clone()))
            .or_default()
            .push(&rec.beacon);
    }

    let groups = grouped
        .into_iter()
        .map(|((commit, platform), items)| {
            let hitch_rates: Vec<f64> = items.iter().map(|b| b.hitch_ms_per_sec).collect();
            let p95_frames: Vec<f64> = items.iter().map(|b| b.p95_frame_ms).collect();
            let p95_inputs: Vec<f64> = items.iter().map(|b| b.p95_input_ms).collect();
            let p95_cpus: Vec<f64> = items.iter().map(|b| b.p95_cpu_ms).collect();
            let p95_gpus: Vec<f64> = items.iter().map(|b| b.p95_gpu_ms).collect();
            let p95_gpu_execs: Vec<f64> = items
                .iter()
                .map(|b| b.p95_gpu_exec_ms)
                .filter(|v| *v > 0.0)
                .collect();
            let total_active_sec =
                ((items.iter().map(|b| b.active_ms).sum::<f64>() / 1000.0) * 10.0).round() / 10.0;
            let max_worst_1s = items
                .iter()
                .map(|b| b.worst_1s_hitch_ms_per_sec)
                .fold(0.0_f64, f64::max);
            let mut worst_hitches: Vec<PerfHitchSample> = items
                .iter()
                .flat_map(|b| b.top_hitches.iter().cloned())
                .collect();
            worst_hitches.sort_by(|a, b| b.gap_ms.total_cmp(&a.gap_ms));
            worst_hitches.truncate(MAX_TOP_HITCHES);

            let gpu_errors = items.iter().map(|b| b.gpu_error_count).max().unwrap_or(0);
            let failed_live_uploads = items.iter().map(|b| b.failed_live_uploads).max().unwrap_or(0);
            let last_gpu_error = items
                .iter()
                .rev()
                .find_map(|b| b.last_gpu_error.clone().or_else(|| b.device_lost_reason.clone()));
            let gpu_pass_breakdown = items
                .iter()
                .rev()
                .find_map(|b| b.gpu_pass_breakdown.clone());

            PerfGroupSummary {
                commit,
                platform,
                beacons: items.len(),
                total_active_sec,
                p50_hitch_ms_per_sec: percentile_f64(&hitch_rates, 0.5),
                p95_hitch_ms_per_sec: percentile_f64(&hitch_rates, 0.95),
                max_worst_1s_hitch_ms_per_sec: (max_worst_1s * 100.0).round() / 100.0,
                p95_frame_ms: percentile_f64(&p95_frames, 0.95),
                p95_input_ms: percentile_f64(&p95_inputs, 0.95),
                p95_cpu_ms: percentile_f64(&p95_cpus, 0.95),
                p95_gpu_ms: percentile_f64(&p95_gpus, 0.95),
                p95_gpu_exec_ms: percentile_f64(&p95_gpu_execs, 0.95),
                gpu_errors,
                failed_live_uploads,
                last_gpu_error,
                gpu_pass_breakdown,
                worst_hitches,
            }
        })
        .collect();

    PerfSummaryResponse {
        total_beacons: records.len(),
        groups,
    }
}

/// `POST /api/perf` — append one idle-flushed client hitch-telemetry beacon.
pub async fn ingest_perf_handler(
    State(state): State<Arc<AppState>>,
    Json(input): Json<PerfBeaconInput>,
) -> Result<StatusCode, (StatusCode, Json<serde_json::Value>)> {
    let data_dir = state.config.data_dir.clone();
    tokio::task::spawn_blocking(move || append_beacon(&data_dir, input))
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("perf task failed: {e}") })),
            )
        })?
        .map_err(|msg| {
            let status = if msg.contains("required") {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            (status, Json(serde_json::json!({ "error": msg })))
        })?;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/perf/summary` — aggregate hitch rates & slow-frame breakdowns by `(commit, platform)`.
pub async fn perf_summary_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PerfSummaryQuery>,
) -> Json<PerfSummaryResponse> {
    let data_dir = state.config.data_dir.clone();
    let limit = query
        .limit
        .unwrap_or(DEFAULT_SUMMARY_LIMIT)
        .clamp(1, MAX_SUMMARY_LIMIT);
    let summary = tokio::task::spawn_blocking(move || {
        summarize_beacons(
            &data_dir,
            limit,
            query.platform.as_deref(),
            query.commit.as_deref(),
            query.board_id.as_deref(),
        )
    })
    .await
    .unwrap_or(PerfSummaryResponse {
        total_beacons: 0,
        groups: Vec::new(),
    });
    Json(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("canvas-perf-{name}-{nanos}"))
    }

    #[test]
    fn appends_and_summarizes_beacons_by_commit_and_platform() {
        let dir = temp_dir("summary");
        append_beacon(
            &dir,
            PerfBeaconInput {
                platform: "ipad".into(),
                device: Some("muon".into()),
                commit: Some("abc12345".into()),
                board_id: Some("home".into()),
                refresh_hz: 120,
                budget_ms: 8.33,
                active_ms: 4000.0,
                frames: 480,
                hitch_ms_per_sec: 4.5,
                worst_1s_hitch_ms_per_sec: 14.0,
                p50_frame_ms: 8.3,
                p95_frame_ms: 9.2,
                p99_frame_ms: 14.1,
                max_frame_ms: 21.0,
                p95_input_ms: 3.1,
                p95_cpu_ms: 1.8,
                p95_gpu_ms: 2.4,
                p95_gpu_exec_ms: 14.2,
                hitch_frames: 2,
                gpu_error_count: 1,
                last_gpu_error: Some("validation error".into()),
                device_lost_reason: None,
                failed_live_uploads: 0,
                gpu_pass_breakdown: Some("pass: slug=31.2ms image=4.0ms".into()),
                top_hitches: vec![PerfHitchSample {
                    gap_ms: 21.0,
                    input_ms: 3.5,
                    cpu_ms: 2.0,
                    wasm_ms: 1.4,
                    gpu_ms: 8.9,
                    gesture: "pan_zoom".into(),
                    zoom: 1.5,
                    loaf_script: None,
                    render_phase: Some("acq=7ms enc=2ms".into()),
                }],
            },
        )
        .unwrap();

        let summary = summarize_beacons(&dir, 50, Some("ipad"), Some("abc"), Some("home"));
        assert_eq!(summary.total_beacons, 1);
        assert_eq!(summary.groups.len(), 1);
        let g = &summary.groups[0];
        assert_eq!(g.commit, "abc12345");
        assert_eq!(g.platform, "ipad");
        assert_eq!(g.p50_hitch_ms_per_sec, 4.5);
        assert_eq!(g.p95_gpu_exec_ms, 14.2);
        assert_eq!(g.max_worst_1s_hitch_ms_per_sec, 14.0);
        assert_eq!(g.worst_hitches.len(), 1);
        assert_eq!(g.worst_hitches[0].gpu_ms, 8.9);
        assert_eq!(
            g.worst_hitches[0].render_phase.as_deref(),
            Some("acq=7ms enc=2ms")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
