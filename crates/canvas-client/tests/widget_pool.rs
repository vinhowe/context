use canvas_client::{
    LiveWidgetCandidate, LiveWidgetPoolMode, LiveWidgetPoolReconcileRequest,
    is_widget_live_eligible, reconcile_live_widget_pool, static_call_json,
};

fn candidate(id: &str) -> LiveWidgetCandidate {
    LiveWidgetCandidate {
        node_id: id.to_owned(),
        bundle_id: "ai.widget".to_owned(),
        has_html: true,
        has_error: false,
        has_snapshot: false,
        is_selected: false,
        is_interacting: false,
        is_paused: false,
        untrusted: false,
        zoom: 1.0,
        screen_width: 320.0,
        screen_height: 220.0,
    }
}

#[test]
fn enforces_security_readonly_and_paused_gates() {
    assert!(is_widget_live_eligible(
        &candidate("ok"),
        false,
        false,
        false
    ));
    assert!(!is_widget_live_eligible(
        &candidate("ro"),
        true,
        false,
        false
    ));

    let mut frame = candidate("frame");
    frame.bundle_id = "app.frame".to_owned();
    assert!(!is_widget_live_eligible(&frame, false, false, false));

    let mut untrusted = candidate("u1");
    untrusted.untrusted = true;
    assert!(!is_widget_live_eligible(&untrusted, false, false, false));
    untrusted.is_interacting = true;
    assert!(is_widget_live_eligible(&untrusted, false, false, false));
    assert!(!is_widget_live_eligible(&untrusted, true, false, false));

    let mut paused = candidate("p1");
    paused.is_paused = true;
    assert!(!is_widget_live_eligible(&paused, false, false, false));
}

#[test]
fn enforces_lod_and_deep_zoom_hysteresis() {
    let mut w = candidate("lod");
    w.zoom = 0.44;
    assert!(!is_widget_live_eligible(&w, false, false, false));
    assert!(is_widget_live_eligible(&w, false, true, false));
    w.zoom = 0.37;
    assert!(!is_widget_live_eligible(&w, false, true, false));

    let mut snapped = candidate("snap");
    snapped.has_snapshot = true;
    snapped.zoom = 1.25;
    assert!(!is_widget_live_eligible(&snapped, false, false, true));
    assert!(is_widget_live_eligible(&snapped, false, true, true));
    snapped.zoom = 1.35;
    assert!(is_widget_live_eligible(&snapped, false, false, true));
}

#[test]
fn reconciles_web_lru_and_ipad_top_n_modes() {
    let widgets: Vec<LiveWidgetCandidate> = ["w1", "w2", "w3", "w4", "w5"]
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let step = f64::from(u32::try_from(i).unwrap());
            let mut w = candidate(id);
            w.screen_width = 400.0 - step * 20.0;
            w.screen_height = 300.0 - step * 20.0;
            w
        })
        .collect();

    let r1 = reconcile_live_widget_pool(&LiveWidgetPoolReconcileRequest {
        max_count: 4,
        mode: LiveWidgetPoolMode::WebLru,
        read_only: false,
        defer_new_mounts: false,
        active_id: None,
        current_live: Vec::new(),
        widgets: widgets.clone(),
    });
    assert_eq!(r1.live_ids, vec!["w1", "w2", "w3", "w4"]);
    assert!(r1.evicted_ids.is_empty());

    let mut w_sel = widgets.clone();
    w_sel[4].is_selected = true;
    let r2 = reconcile_live_widget_pool(&LiveWidgetPoolReconcileRequest {
        max_count: 4,
        mode: LiveWidgetPoolMode::WebLru,
        read_only: false,
        defer_new_mounts: false,
        active_id: None,
        current_live: vec!["w2".into(), "w3".into(), "w4".into(), "w1".into()],
        widgets: w_sel,
    });
    assert_eq!(r2.live_ids, vec!["w3", "w4", "w1", "w5"]);
    assert_eq!(r2.evicted_ids, vec!["w2"]);

    let req_json = serde_json::to_string(&LiveWidgetPoolReconcileRequest {
        max_count: 2,
        mode: LiveWidgetPoolMode::IpadRestingTiles,
        read_only: false,
        defer_new_mounts: false,
        active_id: Some("w1".into()),
        current_live: vec!["w1".into(), "w5".into()],
        widgets,
    })
    .unwrap();
    let r_ipad_json = static_call_json(
        &serde_json::json!({"op":"reconcile_live_widget_pool","request_json":req_json}).to_string(),
    );
    let r_ipad: canvas_client::LiveWidgetPoolReconcileResult =
        serde_json::from_str(&r_ipad_json).unwrap();
    assert_eq!(r_ipad.live_ids, vec!["w2", "w3"]);
    assert_eq!(r_ipad.evicted_ids, vec!["w1", "w5"]);
}
