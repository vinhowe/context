use canvas_client::CanvasClientCore;
use canvas_client::media_create::{alloc_monotonic_z_orders, parse_z_suffix};
use canvas_engine::CanvasEngine;
use canvas_math::Rect;
use canvas_schema::{BlobHash, BoardId, Command, MediaSource, Node, NodeId, NodeKind};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn call(core: &mut CanvasClientCore, req: &Value) -> Value {
    let raw = core.call_json(&req.to_string());
    let parsed = serde_json::from_str(&raw);
    assert!(parsed.is_ok(), "invalid JSON response: {raw}");
    parsed.unwrap_or(Value::Null)
}

fn create_pdf_pages(core: &mut CanvasClientCore, sha_char: char, page_count: u32) -> Vec<String> {
    let hex = sha_char.to_string().repeat(64);
    let items: Vec<String> = (0..page_count)
        .map(|p| format!(r#"{{"source":{{"kind":"pdf_page","blob":"{hex}","page_index":{p}}},"width":600,"height":800,"is_locked":false}}"#))
        .collect();
    let spec = format!(
        r#"{{"items":[{}],"screen_x":600,"screen_y":400,"gap":24}}"#,
        items.join(",")
    );
    let raw = core.call_json(&json!({"op":"create_media","spec_json":spec}).to_string());
    let parsed = serde_json::from_str(&raw);
    assert!(parsed.is_ok(), "invalid PDF media response: {raw}");
    parsed.unwrap_or_default()
}

#[test]
fn create_media_json_rejects_invalid_inputs() {
    let mut c = CanvasClientCore::new("media-bad".to_owned());
    assert_eq!(
        call(
            &mut c,
            &json!({"op":"create_media","spec_json":"{not json}"})
        ),
        Value::Null
    );
    let bad_hex = "a".repeat(63);
    let bad = format!(
        r#"{{"items":[{{"source":{{"kind":"image","blob":"{bad_hex}","mime":"image/png"}},"width":200,"height":150}}]}}"#
    );
    assert_eq!(
        call(&mut c, &json!({"op":"create_media","spec_json":bad})),
        Value::Null
    );
}

#[test]
fn create_media_json_single_and_pdf_column() {
    let mut c = CanvasClientCore::new("media-column".to_owned());
    let img_spec = format!(
        r#"{{"source":{{"kind":"image","blob":"{}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#,
        "b".repeat(64)
    );
    let img_ids = call(&mut c, &json!({"op":"create_media","spec_json":img_spec}));
    assert_eq!(img_ids.as_array().unwrap().len(), 1);

    let pdf_hex = "c".repeat(64);
    assert_eq!(create_pdf_pages(&mut c, 'c', 3).len(), 3);

    let _ = c.prepare_frame(1200.0, 4000.0);
    let insp = call(&mut c, &json!({"op":"inspect_viewport"}));
    let pdf_pages: Vec<&Value> = insp["media"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["sha256"] == pdf_hex.as_str())
        .collect();
    assert_eq!(pdf_pages.len(), 3);
    let (top0, top1, top2) = (
        pdf_pages[0]["top"].as_f64().unwrap(),
        pdf_pages[1]["top"].as_f64().unwrap(),
        pdf_pages[2]["top"].as_f64().unwrap(),
    );
    assert!((top1 - (top0 + 824.0)).abs() < 0.01 && (top2 - (top1 + 824.0)).abs() < 0.01);

    assert_eq!(call(&mut c, &json!({"op":"undo"})), json!(true));
    let _ = c.prepare_frame(1200.0, 4000.0);
    assert_eq!(
        call(&mut c, &json!({"op":"inspect_viewport"}))["media"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn pdf_lock_then_ink_and_sequential_imports_keep_monotonic_z_order() {
    let mut c = CanvasClientCore::new("pdf-ink-z".to_owned());
    call(&mut c, &json!({"op":"sync_connected"}));

    let pdf1_ids = create_pdf_pages(&mut c, 'a', 5);
    let pdf2_ids = create_pdf_pages(&mut c, 'b', 3);
    assert_ne!(
        call(
            &mut c,
            &json!({"op":"run_action","action_id":"arrange.toggle_lock","viewport_w":1024.0,"viewport_h":768.0})
        ),
        json!("ignored")
    );
    call(&mut c, &json!({"op":"set_tool_mode","mode":1}));
    c.pointer_down_unified((100.0, 100.0), 100.0, 0.5, (0, false));
    c.pointer_move_unified_batch(&[140.0, 120.0, 110.0, 0.6], 0);
    c.pointer_up_unified(180.0, 140.0, 120.0, 0.5);

    let pdf3_ids = create_pdf_pages(&mut c, 'c', 2);
    assert!(
        call(
            &mut c,
            &json!({"op":"create_card_centered","viewport_w":240.0,"viewport_h":140.0})
        )
        .is_string()
    );

    let nodes = &c.engine.doc().nodes;
    let z_of = |id: &String| nodes.get(&NodeId(id.clone())).unwrap().z_order.as_str();
    let pdf1_zs: Vec<&str> = pdf1_ids.iter().map(z_of).collect();
    let pdf2_zs: Vec<&str> = pdf2_ids.iter().map(z_of).collect();
    let pdf3_zs: Vec<&str> = pdf3_ids.iter().map(z_of).collect();
    assert_eq!(
        pdf1_zs,
        vec![
            "a000000z000001",
            "a000000z000002",
            "a000000z000003",
            "a000000z000004",
            "a000000z000005"
        ]
    );
    assert_eq!(
        pdf2_zs,
        vec!["a000000z000006", "a000000z000007", "a000000z000008"]
    );
    let ink_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Ink(_)))
        .unwrap()
        .z_order
        .as_str();
    let card_z = nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Card { .. }))
        .unwrap()
        .z_order
        .as_str();
    assert!(pdf1_zs.iter().chain(pdf2_zs.iter()).all(|z| ink_z > *z));
    assert!(pdf3_zs.iter().all(|z| *z > ink_z && card_z > *z));
}

#[test]
fn alloc_monotonic_z_orders_edge_cases() {
    for seed in [
        "a999998",
        "a999999",
        "a000000z999998",
        "a000005z000002",
        "b000001",
        "z",
        "",
        "a10",
        "0a000001",
        "~",
    ] {
        let mut eng = CanvasEngine::new(BoardId("z-edge".to_owned()));
        let _ = eng.dispatch(&Command::CreateNode {
            node: Node {
                id: NodeId("seed-node".to_owned()),
                parent: None,
                bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                rotation_rad: 0.0,
                z_order: seed.to_owned(),
                kind: NodeKind::Media {
                    source: MediaSource::Image {
                        blob: BlobHash("d".repeat(64)),
                        mime: "image/png".to_owned(),
                    },
                    is_locked: false,
                },
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        });
        let batch = alloc_monotonic_z_orders(&eng, 3);
        assert_eq!(batch.len(), 3);
        assert!(batch[0].as_str() > seed && batch[1] > batch[0] && batch[2] > batch[1]);
    }
}

#[test]
fn create_media_json_handles_long_z_suffix_without_overflow() {
    assert!(parse_z_suffix("a000000z99999999999999999999").is_none());
    let mut c = CanvasClientCore::new("media-z-overflow".to_owned());
    let seed_cmd = r#"{"cmd":"create_node","node":{"id":"seed-long-z","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000000z99999999999999999999","kind":{"type":"card","text_key":"seed-long-z","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#;
    assert_eq!(
        call(&mut c, &json!({"op":"dispatch","command_json":seed_cmd})),
        json!(true)
    );

    let img_spec = format!(
        r#"{{"source":{{"kind":"image","blob":"{}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#,
        "e".repeat(64)
    );
    let ids: Vec<String> = serde_json::from_str(
        &c.call_json(&json!({"op":"create_media","spec_json":img_spec}).to_string()),
    )
    .unwrap();
    assert_eq!(ids.len(), 1);
    assert_eq!(
        c.engine
            .doc()
            .nodes
            .get(&NodeId(ids[0].clone()))
            .unwrap()
            .z_order
            .as_str(),
        "a000000z99999999999999999999z000001"
    );
}
