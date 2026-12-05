use canvas_client::{
    CanvasClientCore, LiveWidgetPose, LiveWidgetSliceRequest, LiveWidgetUvRect, Toolbar3DPointer,
    Toolbar3DSlotInput, ToolbarIconSpring, build_dev_stress_scene_json, compute_live_widget_slice,
    inject_png_cicp_chunk, is_safe_widget_snapshot_url, pq_byte_from_sdr_mult,
    remap_quad_uvs_for_slice, static_call_json, step_and_pack_toolbar_icon, uv_rect_covers,
};

fn count_kind(nodes: &[serde_json::Value], kind: &str) -> usize {
    nodes
        .iter()
        .filter(|n| {
            n.get("kind")
                .and_then(|k| k.get("type"))
                .and_then(serde_json::Value::as_str)
                == Some(kind)
        })
        .count()
}

#[test]
fn dev_stress_standard_counts_match_contract() {
    let hashes = format!(
        r#"["{}","{}","{}"]"#,
        "a".repeat(64),
        "b".repeat(64),
        "c".repeat(64)
    );
    let std_val: serde_json::Value =
        serde_json::from_str(&build_dev_stress_scene_json("standard", &hashes)).unwrap();
    assert_eq!(std_val["board_id"], "dev:perf-stress");
    assert_eq!(std_val["texts"].as_array().unwrap().len(), 72);
    let std_nodes = std_val["nodes"].as_array().unwrap();
    assert_eq!(std_nodes.len(), 4 + 72 + 8 + 60 + 24 + 4);
    assert_eq!(count_kind(std_nodes, "media"), 8);
    assert_eq!(count_kind(std_nodes, "widget"), 4);
    assert_eq!(
        std_nodes
            .iter()
            .filter(|n| n["kind"]["source"]["blob"] == "c".repeat(64))
            .count(),
        2
    );

    // Empty blob hashes omits media nodes cleanly without failing.
    let no_media: serde_json::Value =
        serde_json::from_str(&build_dev_stress_scene_json("standard", "[]")).unwrap();
    assert_eq!(
        no_media["nodes"].as_array().unwrap().len(),
        4 + 72 + 60 + 24 + 4
    );
}

#[test]
fn dev_stress_mega_counts_match_contract() {
    let hashes = format!(
        r#"["{}","{}","{}"]"#,
        "a".repeat(64),
        "b".repeat(64),
        "c".repeat(64)
    );
    let mega_val: serde_json::Value =
        serde_json::from_str(&build_dev_stress_scene_json("mega", &hashes)).unwrap();
    assert_eq!(mega_val["board_id"], "dev:perf-stress-mega");
    assert_eq!(mega_val["texts"].as_array().unwrap().len(), 576);
    let mega_nodes = mega_val["nodes"].as_array().unwrap();
    assert_eq!(mega_nodes.len(), 4 + 576 + 24 + 300 + 160 + 8);
    assert_eq!(count_kind(mega_nodes, "media"), 24);
    assert_eq!(count_kind(mega_nodes, "ink"), 300);
    assert_eq!(count_kind(mega_nodes, "connector"), 160);
    assert_eq!(count_kind(mega_nodes, "widget"), 8);
    assert_eq!(
        mega_nodes
            .iter()
            .filter(|n| n["kind"]["source"]["blob"] == "c".repeat(64))
            .count(),
        6
    );
}

#[test]
fn pq_and_png_cicp_injection_handles_valid_and_invalid_inputs() {
    assert_eq!(pq_byte_from_sdr_mult(1.0), 148);
    assert!(pq_byte_from_sdr_mult(0.5) < pq_byte_from_sdr_mult(1.0));
    assert!(pq_byte_from_sdr_mult(1.0) < pq_byte_from_sdr_mult(2.0));
    assert!(pq_byte_from_sdr_mult(2.0) < pq_byte_from_sdr_mult(4.0));

    let mut minimal_png = vec![0_u8; 8 + 25 + 12];
    minimal_png[..8].copy_from_slice(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    minimal_png[8..16].copy_from_slice(&[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    minimal_png[33..41].copy_from_slice(&[0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44]);

    let hdr = inject_png_cicp_chunk(&minimal_png, 12, 16);
    assert_eq!(hdr.len(), minimal_png.len() + 16);
    assert_eq!(&hdr[37..41], b"cICP");
    assert_eq!(hdr[41], 12);
    assert_eq!(hdr[42], 16);

    // Truncated or non-PNG bytes pass through unchanged.
    assert_eq!(inject_png_cicp_chunk(b"not-a-png", 12, 16), b"not-a-png");
}

#[test]
fn live_widget_slice_deep_zoom_rotation_and_uv_remap() {
    let deep_pose = LiveWidgetPose {
        screen_x: -1800.0,
        screen_y: -1200.0,
        screen_width: 4800.0,
        screen_height: 3200.0,
        zoom: 16.0,
        rotation_rad: 0.25,
    };
    let req = LiveWidgetSliceRequest {
        widget: deep_pose,
        viewport_w: 1024.0,
        viewport_h: 768.0,
        dpr: 2.0,
        camera_moving: false,
        previous: None,
        max_backing_edge_px: Some(3072.0),
    };
    let slice = compute_live_widget_slice(&req);
    assert!(!slice.is_full);
    assert!(f64::from(slice.host_w) * 2.0 <= 3076.0);
    assert!(f64::from(slice.host_h) * 2.0 <= 3076.0);

    let remap = remap_quad_uvs_for_slice(slice.uv_rect);
    let at_u0 = remap.u_min + slice.uv_rect.u0 * (remap.u_max - remap.u_min);
    let at_u1 = remap.u_min + slice.uv_rect.u1 * (remap.u_max - remap.u_min);
    assert!(at_u0.abs() < 1e-6);
    assert!((at_u1 - 1.0).abs() < 1e-6);

    // Camera moving keeps previous slice when it still covers the viewport.
    let moving_req = LiveWidgetSliceRequest {
        widget: LiveWidgetPose {
            screen_x: deep_pose.screen_x + 12.0,
            ..deep_pose
        },
        camera_moving: true,
        previous: Some(slice),
        ..req
    };
    assert_eq!(compute_live_widget_slice(&moving_req), slice);
    assert!(uv_rect_covers(LiveWidgetUvRect::FULL, slice.uv_rect, 0.002));
    assert_eq!(
        static_call_json(r#"{"op":"compute_live_widget_slice","request_json":"not-json"}"#),
        "null"
    );
}

#[derive(serde::Deserialize)]
struct SliceVectorCase {
    name: String,
    request: LiveWidgetSliceRequest,
    expected: canvas_client::LiveWidgetSlice,
}

#[derive(serde::Deserialize)]
struct UvRemapVectorCase {
    name: String,
    uv: LiveWidgetUvRect,
    expected: canvas_client::QuadUvRemap,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SliceVectorFixture {
    slice_cases: Vec<SliceVectorCase>,
    uv_remap_cases: Vec<UvRemapVectorCase>,
}

fn assert_slice_eq(
    name: &str,
    actual: canvas_client::LiveWidgetSlice,
    expected: canvas_client::LiveWidgetSlice,
) {
    assert_eq!(
        (
            actual.world_w,
            actual.world_h,
            actual.crop_x,
            actual.crop_y,
            actual.crop_w,
            actual.crop_h,
            actual.host_w,
            actual.host_h,
            actual.is_full,
        ),
        (
            expected.world_w,
            expected.world_h,
            expected.crop_x,
            expected.crop_y,
            expected.crop_w,
            expected.crop_h,
            expected.host_w,
            expected.host_h,
            expected.is_full,
        ),
        "{name}"
    );
    let pairs = [
        (actual.raster_scale, expected.raster_scale),
        (actual.uv_rect.u0, expected.uv_rect.u0),
        (actual.uv_rect.v0, expected.uv_rect.v0),
        (actual.uv_rect.u1, expected.uv_rect.u1),
        (actual.uv_rect.v1, expected.uv_rect.v1),
    ];
    for (a, e) in pairs {
        assert!((a - e).abs() < 1e-12, "{name}: {a} != {e}");
    }
}

#[test]
fn live_widget_slice_matches_shared_golden_vectors() {
    let fixture: SliceVectorFixture =
        serde_json::from_str(include_str!("live_widget_slice_vectors.json")).unwrap();
    assert!(fixture.slice_cases.len() >= 10);
    for case in &fixture.slice_cases {
        assert_slice_eq(
            &case.name,
            compute_live_widget_slice(&case.request),
            case.expected,
        );
    }
    for case in &fixture.uv_remap_cases {
        let actual = remap_quad_uvs_for_slice(case.uv);
        assert!(
            (actual.u_min - case.expected.u_min).abs() < 1e-12,
            "{}",
            case.name
        );
        assert!(
            (actual.v_min - case.expected.v_min).abs() < 1e-12,
            "{}",
            case.name
        );
        assert!(
            (actual.u_max - case.expected.u_max).abs() < 1e-12,
            "{}",
            case.name
        );
        assert!(
            (actual.v_max - case.expected.v_max).abs() < 1e-12,
            "{}",
            case.name
        );
    }
}

#[test]
fn toolbar3d_step_and_pack_respects_reduce_motion_and_hover() {
    let mut spring = ToolbarIconSpring::default();
    let slot = Toolbar3DSlotInput {
        index: 1,
        cx: 100.0,
        cy: 40.0,
        quad_sz: 52.0,
        dock_cx: 100.0,
        dock_cy: 40.0,
        size: 36.0,
        chunk_start: 4.0,
        chunk_count: 8.0,
        r_est: 0.9,
    };
    let ptr = Toolbar3DPointer {
        pointer_x: 112.0,
        pointer_y: 44.0,
        pointer_near: true,
        active_idx: 1,
        hover_idx: 1,
        canvas_pt_w: 400.0,
        canvas_pt_h: 80.0,
        canvas_px_w: 800.0,
        reduce_motion: false,
    };
    let (moving, packed) = step_and_pack_toolbar_icon(&mut spring, slot, ptr, 1.0 / 60.0);
    assert!(moving);
    assert!((packed[19] - 1.0).abs() < 1e-6);
    assert!(packed[20] > 0.0);

    spring.pressed = true;
    let reduced = Toolbar3DPointer {
        reduce_motion: true,
        ..ptr
    };
    let (still_moving, reduced_packed) =
        step_and_pack_toolbar_icon(&mut spring, slot, reduced, 1.0 / 60.0);
    assert!(!still_moving);
    assert!(reduced_packed[4].abs() < 1e-6);
    assert!(reduced_packed[5].abs() < 1e-6);
    assert!((reduced_packed[7] - 0.5).abs() < 1e-6);
    assert!((reduced_packed[20] - 1.0).abs() < 1e-6);
}

#[test]
fn facade_widget_media_and_snapshot_safety_roundtrip() {
    assert!(is_safe_widget_snapshot_url(
        "data:image/png;base64,iVBORw0KGgo="
    ));
    assert!(!is_safe_widget_snapshot_url("javascript:alert(1)"));
    assert!(!is_safe_widget_snapshot_url(
        "data:image/svg+xml,<svg><script>alert(1)</script></svg>"
    ));

    let mut core = CanvasClientCore::new("test-board".to_owned());
    let widget_id: String = serde_json::from_str(
        &core.call_json(
            &serde_json::json!({
                "op": "create_widget",
                "spec_json": r#"{"bundle_id":"ai.demo","title":"Demo","html":"<p>hi</p>"}"#
            })
            .to_string(),
        ),
    )
    .unwrap();
    assert!(!widget_id.is_empty());
    assert_eq!(
        serde_json::from_str::<Option<String>>(
            &core.call_json(
                &serde_json::json!({"op":"widget_html","node_id":widget_id}).to_string()
            )
        )
        .unwrap()
        .as_deref(),
        Some("<p>hi</p>")
    );
    assert_eq!(
        core.call_json(
            &serde_json::json!({"op":"set_widget_title","node_id":widget_id,"title":"Renamed"})
                .to_string()
        ),
        "true"
    );
    assert_eq!(
        core.call_json(
            &serde_json::json!({"op":"toggle_widget_paused","node_id":widget_id}).to_string()
        ),
        "true"
    );

    let media_spec = format!(
        r#"{{"kind":"image","sha256":"{}","mime":"image/png","width":320,"height":200}}"#,
        "a".repeat(64)
    );
    let media_ids_json = core
        .call_json(&serde_json::json!({"op":"create_media","spec_json":media_spec}).to_string());
    let ids: Vec<String> = serde_json::from_str(&media_ids_json).unwrap();
    assert_eq!(ids.len(), 1);

    let _ = core
        .call_json(&serde_json::json!({"op":"set_editing_widget","node_id":widget_id}).to_string());
    let _ = core.engine.take_needs_redraw();
    let _ =
        core.call_json(&serde_json::json!({"op":"set_editing_widget","node_id":""}).to_string());
    assert!(core.engine.take_needs_redraw());
    let _ =
        core.call_json(&serde_json::json!({"op":"set_editing_widget","node_id":null}).to_string());
    assert!(!core.engine.take_needs_redraw());
}

#[test]
fn non_finite_inputs_never_panic_in_slice_hdr_or_toolbar() {
    let nan_slice = compute_live_widget_slice(&LiveWidgetSliceRequest {
        widget: LiveWidgetPose {
            screen_x: f64::NAN,
            screen_y: f64::INFINITY,
            screen_width: f64::NAN,
            screen_height: -10.0,
            zoom: f64::NAN,
            rotation_rad: f64::NAN,
        },
        viewport_w: f64::NAN,
        viewport_h: -1.0,
        dpr: f64::NAN,
        camera_moving: true,
        previous: Some(canvas_client::LiveWidgetSlice {
            world_w: 1,
            world_h: 1,
            crop_x: 0,
            crop_y: 0,
            crop_w: 1,
            crop_h: 1,
            host_w: 1,
            host_h: 1,
            raster_scale: 0.0,
            uv_rect: LiveWidgetUvRect::FULL,
            is_full: true,
        }),
        max_backing_edge_px: Some(f64::NAN),
    });
    assert!(nan_slice.world_w >= 1);
    assert!(nan_slice.world_h >= 1);
    assert!(nan_slice.raster_scale.is_finite() && nan_slice.raster_scale >= 1.0);

    let uv = canvas_client::compute_visible_quad_uv_rect(
        (f64::NAN, f64::INFINITY, f64::NAN, -5.0, f64::NAN),
        (f64::NAN, f64::NAN, f64::NEG_INFINITY),
    );
    assert!(uv.u0.is_finite() && uv.v0.is_finite() && uv.u1.is_finite() && uv.v1.is_finite());
    assert!(uv.u0 <= uv.u1 && uv.v0 <= uv.v1);

    assert_eq!(pq_byte_from_sdr_mult(f64::NAN), 0);
    assert_eq!(pq_byte_from_sdr_mult(f64::NEG_INFINITY), 0);
    assert_eq!(pq_byte_from_sdr_mult(f64::INFINITY), 255);

    let mut spring = ToolbarIconSpring::default();
    let slot = Toolbar3DSlotInput {
        index: 0,
        cx: 24.0,
        cy: 24.0,
        quad_sz: 48.0,
        dock_cx: 24.0,
        dock_cy: 24.0,
        size: 36.0,
        chunk_start: 0.0,
        chunk_count: 1.0,
        r_est: 0.5,
    };
    let ptr = Toolbar3DPointer {
        pointer_x: 24.0,
        pointer_y: 24.0,
        pointer_near: true,
        active_idx: 0,
        hover_idx: 0,
        canvas_pt_w: 200.0,
        canvas_pt_h: 50.0,
        canvas_px_w: 400.0,
        reduce_motion: false,
    };
    for bad_dt in [f32::NAN, -0.5, f32::INFINITY] {
        let (_, packed) = step_and_pack_toolbar_icon(&mut spring, slot, ptr, bad_dt);
        assert!(packed.iter().all(|v| v.is_finite()));
        assert!(spring.rx.v.is_finite() && spring.scale.v.is_finite());
    }
}
