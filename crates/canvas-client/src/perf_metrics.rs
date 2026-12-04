//! Shared frame-pacing hitch metrics and display refresh-rate inference
//! used by both Web (`perf-telemetry.ts`) and iPad (`PerfTelemetry.swift`).

use serde::{Deserialize, Serialize};

/// Frame gap tolerance above nominal refresh budget before counting as a hitch (ms).
pub const HITCH_TOLERANCE_MS: f64 = 1.5;

/// Inferred display refresh rate and per-frame time budget.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DisplayRefreshBudget {
    pub refresh_hz: u32,
    pub budget_ms: f64,
}

/// Apple-style hitch time ratio (`ms/s`) and Chromium-style worst 1-second sliding window.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct HitchMetrics {
    pub active_ms: f64,
    pub hitch_ms_per_sec: f64,
    pub worst_1s_hitch_ms_per_sec: f64,
    pub hitch_frames: usize,
}

fn round_decimals(v: f64, scale: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v * scale).round() / scale
}

fn hitch_overrun(gap_ms: f64, budget_ms: f64) -> f64 {
    if gap_ms.is_finite() && budget_ms.is_finite() && gap_ms > budget_ms + HITCH_TOLERANCE_MS {
        gap_ms - budget_ms
    } else {
        0.0
    }
}

/// Infer display refresh rate (`120Hz` / `90Hz` / `60Hz`) from the low tail (p15) of active frame gaps.
#[must_use]
pub fn infer_display_refresh(samples: &[f64]) -> DisplayRefreshBudget {
    let mut valid: Vec<f64> = samples
        .iter()
        .copied()
        .filter(|g| g.is_finite() && *g >= 3.0 && *g <= 100.0)
        .collect();
    if valid.len() < 4 {
        return DisplayRefreshBudget {
            refresh_hz: 60,
            budget_ms: 16.67,
        };
    }
    valid.sort_by(f64::total_cmp);
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "percentile index over bounded frame-sample slice"
    )]
    let idx = ((valid.len() as f64) * 0.15).floor() as usize;
    let q15 = valid.get(idx).copied().unwrap_or(16.67);
    if q15 <= 10.2 {
        DisplayRefreshBudget {
            refresh_hz: 120,
            budget_ms: 8.33,
        }
    } else if q15 <= 13.0 {
        DisplayRefreshBudget {
            refresh_hz: 90,
            budget_ms: 11.11,
        }
    } else {
        DisplayRefreshBudget {
            refresh_hz: 60,
            budget_ms: 16.67,
        }
    }
}

/// Compute active duration, hitch rate (`ms/s`), worst 1-second hitch window, and hitch frame count.
#[must_use]
pub fn compute_hitch_metrics(samples: &[f64], budget_ms: f64) -> HitchMetrics {
    let safe_budget = if budget_ms.is_finite() && budget_ms > 0.0 {
        budget_ms
    } else {
        16.67
    };
    let mut active_ms = 0.0;
    let mut total_overrun = 0.0;
    let mut hitch_frames = 0usize;
    let mut win_dur = 0.0;
    let mut win_overrun = 0.0;
    let mut worst_1s = 0.0;
    let mut left = 0usize;

    for (right, &gap) in samples.iter().enumerate() {
        if !gap.is_finite() || gap <= 0.0 {
            continue;
        }
        let overrun = hitch_overrun(gap, safe_budget);
        active_ms += gap;
        total_overrun += overrun;
        if overrun > 0.0 {
            hitch_frames += 1;
        }
        win_dur += gap;
        win_overrun += overrun;
        while win_dur > 1000.0 && left < right {
            let lg = samples.get(left).copied().unwrap_or(0.0);
            if lg.is_finite() && lg > 0.0 {
                win_dur -= lg;
                win_overrun -= hitch_overrun(lg, safe_budget);
            }
            left += 1;
        }
        let rate = win_overrun / (win_dur / 1000.0).max(1.0);
        if rate > worst_1s {
            worst_1s = rate;
        }
    }

    let hitch_rate = if active_ms > 0.0 {
        total_overrun / (active_ms / 1000.0)
    } else {
        0.0
    };
    HitchMetrics {
        active_ms: round_decimals(active_ms, 10.0),
        hitch_ms_per_sec: round_decimals(hitch_rate, 100.0),
        worst_1s_hitch_ms_per_sec: round_decimals(worst_1s, 100.0),
        hitch_frames,
    }
}

/// JSON FFI/WASM entrypoint for [`compute_hitch_metrics`].
#[must_use]
pub fn compute_hitch_metrics_json(samples_json: &str, budget_ms: f64) -> String {
    let samples = serde_json::from_str::<Vec<f64>>(samples_json).unwrap_or_default();
    serde_json::to_string(&compute_hitch_metrics(&samples, budget_ms)).unwrap_or_else(|_| {
        "{\"active_ms\":0,\"hitch_ms_per_sec\":0,\"worst_1s_hitch_ms_per_sec\":0,\"hitch_frames\":0}"
            .to_owned()
    })
}

/// JSON FFI/WASM entrypoint for [`infer_display_refresh`].
#[must_use]
pub fn infer_display_refresh_json(samples_json: &str) -> String {
    let samples = serde_json::from_str::<Vec<f64>>(samples_json).unwrap_or_default();
    serde_json::to_string(&infer_display_refresh(&samples))
        .unwrap_or_else(|_| "{\"refresh_hz\":60,\"budget_ms\":16.67}".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_120hz_90hz_and_60hz_budgets() {
        let hz120 = infer_display_refresh(&[8.2, 8.3, 8.4, 8.3, 16.5, 8.4]);
        assert_eq!(hz120.refresh_hz, 120);
        assert!((hz120.budget_ms - 8.33).abs() < 1e-6);

        let hz90 = infer_display_refresh(&[11.0, 11.2, 11.1, 11.3, 11.2]);
        assert_eq!(hz90.refresh_hz, 90);

        let hz60 = infer_display_refresh(&[16.6, 16.7, 16.5, 16.8]);
        assert_eq!(hz60.refresh_hz, 60);
    }

    #[test]
    fn computes_hitch_ratio_and_worst_1s_window() {
        let mut samples = vec![8.33; 100];
        samples[10] = 38.33; // 30ms overrun
        samples[11] = 28.33; // 20ms overrun
        let m = compute_hitch_metrics(&samples, 8.33);
        assert_eq!(m.hitch_frames, 2);
        assert!((m.worst_1s_hitch_ms_per_sec - 50.0).abs() < 0.05);
        assert!(m.hitch_ms_per_sec > 40.0);
    }
}
