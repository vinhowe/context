//! Shared live-widget eligibility, LOD hysteresis, security gates, and LRU pool reconciliation
//! used by both Web (`widget-live-budget.ts`) and iPad (`LiveWidgetTilePool.swift`).

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

/// Minimum canvas zoom at which resting HTML widgets promote to live.
pub const LIVE_WIDGET_PROMOTE_MIN_ZOOM: f64 = 0.45;
/// Lower hysteresis zoom threshold below which already-live resting widgets evict cleanly.
pub const LIVE_WIDGET_EVICT_MIN_ZOOM: f64 = 0.38;
/// Deep-zoom promotion threshold for resting widgets that already have a crisp cached snapshot.
pub const LIVE_WIDGET_DEEP_ZOOM_PROMOTE_MIN_ZOOM: f64 = 1.35;
/// Deep-zoom eviction threshold for resting widgets that already have a crisp cached snapshot.
pub const LIVE_WIDGET_DEEP_ZOOM_EVICT_MIN_ZOOM: f64 = 1.20;
/// Minimum screen width (CSS px / points) for resting live promotion.
pub const LIVE_WIDGET_PROMOTE_MIN_W: f64 = 140.0;
/// Minimum screen height (CSS px / points) for resting live promotion.
pub const LIVE_WIDGET_PROMOTE_MIN_H: f64 = 100.0;
/// Lower hysteresis screen width below which already-live widgets evict.
pub const LIVE_WIDGET_EVICT_MIN_W: f64 = 115.0;
/// Lower hysteresis screen height below which already-live widgets evict.
pub const LIVE_WIDGET_EVICT_MIN_H: f64 = 82.0;

/// Minimal per-widget metadata required to evaluate live-pool eligibility and priority.
#[expect(
    clippy::struct_excessive_bools,
    reason = "JSON wire DTO mirroring VisibleWidget boolean state flags"
)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetCandidate {
    pub node_id: String,
    pub bundle_id: String,
    pub has_html: bool,
    #[serde(default)]
    pub has_error: bool,
    #[serde(default)]
    pub has_snapshot: bool,
    #[serde(default)]
    pub is_selected: bool,
    #[serde(default)]
    pub is_interacting: bool,
    #[serde(default)]
    pub is_paused: bool,
    #[serde(default)]
    pub untrusted: bool,
    pub zoom: f64,
    pub screen_width: f64,
    pub screen_height: f64,
}

/// Request payload for [`is_widget_live_eligible_json`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetEligibilityRequest {
    pub widget: LiveWidgetCandidate,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub already_live: bool,
    #[serde(default)]
    pub use_deep_zoom_for_snapshot: bool,
}

/// Pool selection policy mode shared between Web LRU DOM pool and iPad ephemeral tile rasterizer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveWidgetPoolMode {
    #[default]
    WebLru,
    IpadRestingTiles,
}

/// Request payload for [`reconcile_live_widget_pool_json`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetPoolReconcileRequest {
    pub max_count: usize,
    #[serde(default)]
    pub mode: LiveWidgetPoolMode,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub defer_new_mounts: bool,
    #[serde(default)]
    pub active_id: Option<String>,
    #[serde(default)]
    pub current_live: Vec<String>,
    #[serde(default)]
    pub widgets: Vec<LiveWidgetCandidate>,
}

/// Result payload returned by [`reconcile_live_widget_pool_json`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveWidgetPoolReconcileResult {
    pub live_ids: Vec<String>,
    pub evicted_ids: Vec<String>,
    pub deferred_newcomers: bool,
}

fn meets_live_lod_threshold(
    w: &LiveWidgetCandidate,
    already_live: bool,
    use_deep_zoom_for_snapshot: bool,
) -> bool {
    if !(w.zoom.is_finite() && w.screen_width.is_finite() && w.screen_height.is_finite()) {
        return false;
    }
    let use_deep = use_deep_zoom_for_snapshot && w.has_snapshot;
    let min_zoom = match (already_live, use_deep) {
        (true, true) => LIVE_WIDGET_DEEP_ZOOM_EVICT_MIN_ZOOM,
        (true, false) => LIVE_WIDGET_EVICT_MIN_ZOOM,
        (false, true) => LIVE_WIDGET_DEEP_ZOOM_PROMOTE_MIN_ZOOM,
        (false, false) => LIVE_WIDGET_PROMOTE_MIN_ZOOM,
    };
    let (min_w, min_h) = if already_live {
        (LIVE_WIDGET_EVICT_MIN_W, LIVE_WIDGET_EVICT_MIN_H)
    } else {
        (LIVE_WIDGET_PROMOTE_MIN_W, LIVE_WIDGET_PROMOTE_MIN_H)
    };
    w.zoom >= min_zoom && w.screen_width >= min_w && w.screen_height >= min_h
}

/// Canonical eligibility & security gate shared by Web and iPad live widget pools.
#[must_use]
pub fn is_widget_live_eligible(
    w: &LiveWidgetCandidate,
    read_only: bool,
    already_live: bool,
    use_deep_zoom_for_snapshot: bool,
) -> bool {
    if read_only || w.bundle_id == "app.frame" || !w.has_html || w.has_error {
        return false;
    }
    if w.is_paused && !w.is_interacting {
        return false;
    }
    if w.untrusted {
        return w.is_interacting;
    }
    w.is_interacting || meets_live_lod_threshold(w, already_live, use_deep_zoom_for_snapshot)
}

fn widget_area(w: &LiveWidgetCandidate) -> f64 {
    let area = w.screen_width * w.screen_height;
    if area.is_finite() { area } else { 0.0 }
}

fn widget_priority(w: &LiveWidgetCandidate, active_id: Option<&str>) -> u8 {
    if active_id == Some(w.node_id.as_str()) {
        2
    } else {
        u8::from(w.is_selected)
    }
}

fn compare_desc_priority_area(
    a: &LiveWidgetCandidate,
    b: &LiveWidgetCandidate,
    active_id: Option<&str>,
) -> Ordering {
    widget_priority(b, active_id)
        .cmp(&widget_priority(a, active_id))
        .then_with(|| widget_area(b).total_cmp(&widget_area(a)))
}

fn reconcile_top_n_resting(
    req: &LiveWidgetPoolReconcileRequest,
    eligible: &[&LiveWidgetCandidate],
) -> LiveWidgetPoolReconcileResult {
    let max_count = req.max_count.max(1);
    let mut ranked: Vec<&LiveWidgetCandidate> = eligible.to_vec();
    ranked.sort_by(|a, b| compare_desc_priority_area(a, b, None));
    let live_ids: Vec<String> = ranked
        .into_iter()
        .take(max_count)
        .map(|w| w.node_id.clone())
        .collect();
    let wanted: HashSet<&str> = live_ids.iter().map(String::as_str).collect();
    let evicted_ids = req
        .current_live
        .iter()
        .filter(|id| !wanted.contains(id.as_str()))
        .cloned()
        .collect();
    LiveWidgetPoolReconcileResult {
        live_ids,
        evicted_ids,
        deferred_newcomers: false,
    }
}

fn reconcile_lru_pool(
    req: &LiveWidgetPoolReconcileRequest,
    eligible_map: &HashMap<&str, &LiveWidgetCandidate>,
) -> LiveWidgetPoolReconcileResult {
    let max_count = req.max_count.max(1);
    let active_id = req.active_id.as_deref();
    let mut lru: Vec<String> = Vec::with_capacity(req.current_live.len());
    let mut evicted_ids: Vec<String> = Vec::new();
    for id in &req.current_live {
        if eligible_map.contains_key(id.as_str()) {
            lru.push(id.clone());
        } else {
            evicted_ids.push(id.clone());
        }
    }

    let kept: HashSet<&str> = lru.iter().map(String::as_str).collect();
    let mut newcomers: Vec<&LiveWidgetCandidate> = eligible_map
        .values()
        .copied()
        .filter(|w| !kept.contains(w.node_id.as_str()))
        .collect();
    newcomers.sort_by(|a, b| compare_desc_priority_area(a, b, active_id));

    let mut deferred_newcomers = false;
    for w in newcomers {
        let is_active = active_id == Some(w.node_id.as_str());
        let wants_slot = lru.len() < max_count || is_active || w.is_selected;
        if !wants_slot {
            continue;
        }
        if req.defer_new_mounts && !is_active {
            deferred_newcomers = true;
            continue;
        }
        lru.push(w.node_id.clone());
    }

    if let Some(aid) = active_id
        && eligible_map.contains_key(aid)
        && let Some(pos) = lru.iter().position(|id| id == aid)
        && pos + 1 < lru.len()
    {
        let moved = lru.remove(pos);
        lru.push(moved);
    }

    while lru.len() > max_count {
        let idx = lru
            .iter()
            .position(|id| active_id != Some(id.as_str()))
            .unwrap_or(0);
        evicted_ids.push(lru.remove(idx));
    }

    LiveWidgetPoolReconcileResult {
        live_ids: lru,
        evicted_ids,
        deferred_newcomers,
    }
}

/// Reconcile the live widget pool according to canonical LOD, security, and LRU eviction policy.
#[must_use]
pub fn reconcile_live_widget_pool(
    req: &LiveWidgetPoolReconcileRequest,
) -> LiveWidgetPoolReconcileResult {
    let is_ipad_tiles = req.mode == LiveWidgetPoolMode::IpadRestingTiles;
    let current_set: HashSet<&str> = req.current_live.iter().map(String::as_str).collect();
    let active_id = req.active_id.as_deref();
    let mut eligible: Vec<&LiveWidgetCandidate> = Vec::new();
    let mut eligible_map: HashMap<&str, &LiveWidgetCandidate> = HashMap::new();
    for w in &req.widgets {
        if is_ipad_tiles && active_id == Some(w.node_id.as_str()) {
            continue;
        }
        let already_live = current_set.contains(w.node_id.as_str());
        if is_widget_live_eligible(w, req.read_only, already_live, is_ipad_tiles)
            && eligible_map.insert(w.node_id.as_str(), w).is_none()
        {
            eligible.push(w);
        }
    }
    if is_ipad_tiles {
        reconcile_top_n_resting(req, &eligible)
    } else {
        reconcile_lru_pool(req, &eligible_map)
    }
}

/// JSON FFI/WASM entrypoint for [`is_widget_live_eligible`].
#[must_use]
pub fn is_widget_live_eligible_json(request_json: &str) -> bool {
    let Ok(req) = serde_json::from_str::<LiveWidgetEligibilityRequest>(request_json) else {
        return false;
    };
    is_widget_live_eligible(
        &req.widget,
        req.read_only,
        req.already_live,
        req.use_deep_zoom_for_snapshot,
    )
}

/// JSON FFI/WASM entrypoint for [`reconcile_live_widget_pool`].
#[must_use]
pub fn reconcile_live_widget_pool_json(request_json: &str) -> String {
    let Ok(req) = serde_json::from_str::<LiveWidgetPoolReconcileRequest>(request_json) else {
        return "{\"live_ids\":[],\"evicted_ids\":[],\"deferred_newcomers\":false}".to_owned();
    };
    serde_json::to_string(&reconcile_live_widget_pool(&req)).unwrap_or_else(|_| {
        "{\"live_ids\":[],\"evicted_ids\":[],\"deferred_newcomers\":false}".to_owned()
    })
}
