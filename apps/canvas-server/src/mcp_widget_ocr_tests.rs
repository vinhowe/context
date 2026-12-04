use super::tests::{call_tool, search_api_board_ids, seed_ink_stroke, test_state};
use crate::AppState;
use crate::hub::{InkOcrWriteback, WidgetUpdateSpec};
use crate::store::{CreateBoardInput, FolderFilter};
use canvas_schema::BoardId;
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn mcp_widget_create_update_and_snapshot_round_trip() {
    let state = test_state();
    state
        .hub
        .bootstrap_default_board(&BoardId("home".to_owned()))
        .await
        .unwrap();
    let created = call_tool(
        &state,
        "canvas_create_widget",
        json!({
            "board_id": "home",
            "bundle_id": "ai.budget",
            "title": "Q4 Budget",
            "html": "<div>$10k</div>",
            "state_json": { "total": 10000 },
            "summary": "$10k allocated",
            "bounds": { "x": 10.0, "y": 20.0, "width": 320.0, "height": 220.0 },
            "agent_turn": "turn-w1"
        }),
    )
    .await;
    let widget_id = created["structuredContent"]["node_id"]
        .as_str()
        .unwrap()
        .to_owned();

    let bad_update = call_tool(
        &state,
        "canvas_update_widget",
        json!({
            "board_id": "home",
            "node_id": widget_id,
            "snapshot_data_url": "data:text/html,<script>evil()</script>"
        }),
    )
    .await;
    assert_eq!(bad_update["isError"], json!(true));

    let ok_update = call_tool(
        &state,
        "canvas_update_widget",
        json!({
            "board_id": "home",
            "node_id": widget_id,
            "state_json": { "total": 12500 },
            "summary": "$12.5k allocated",
            "snapshot_data_url": "data:image/png;base64,iVBORw0KGgo="
        }),
    )
    .await;
    assert!(ok_update.get("isError").is_none());

    let snap = call_tool(
        &state,
        "canvas_get_widget_snapshot",
        json!({ "board_id": "home", "node_id": widget_id }),
    )
    .await;
    let sc = &snap["structuredContent"];
    assert_eq!(
        sc["widgets"][0]["snapshot_data_url"],
        json!("data:image/png;base64,iVBORw0KGgo=")
    );
    let tree_str = serde_json::to_string(&sc["semantic_tree"]).unwrap();
    assert!(tree_str.contains("Q4 Budget: $12.5k allocated"));
}

#[tokio::test]
async fn mcp_write_ink_ocr_projects_into_semantic_tree() {
    let state = test_state();
    seed_ink_stroke(&state, "home", "ink-1").await;

    let ocr_resp = call_tool(
        &state,
        "canvas_write_ink_ocr",
        json!({
            "board_id": "home",
            "node_id": "ink-1",
            "ocr_text": "Approve budget",
            "ocr_confidence": 0.96,
            "ocr_lang": "en-US",
            "ocr_updated_at_ms": 500
        }),
    )
    .await;
    assert_eq!(ocr_resp["structuredContent"]["updated_count"], json!(1));

    let snap = call_tool(
        &state,
        "canvas_get_widget_snapshot",
        json!({ "board_id": "home" }),
    )
    .await;
    let tree_str = serde_json::to_string(&snap["structuredContent"]["semantic_tree"]).unwrap();
    assert!(tree_str.contains("Handwriting: Approve budget"));
}

async fn assert_deleted_board_rejects_widget_and_ocr(
    state: &Arc<AppState>,
    board_id: &str,
    widget_id: String,
) {
    assert!(
        state
            .hub
            .delete_board(&BoardId(board_id.to_owned()))
            .await
            .unwrap()
    );
    let deleted_create = call_tool(
        state,
        "canvas_create_widget",
        json!({ "board_id": board_id, "bundle_id": "ai.x" }),
    )
    .await;
    assert_eq!(deleted_create["isError"], json!(true));
    let deleted_snap = call_tool(
        state,
        "canvas_get_widget_snapshot",
        json!({ "board_id": board_id }),
    )
    .await;
    assert_eq!(deleted_snap["isError"], json!(true));
    assert!(
        state
            .hub
            .update_agent_widget(
                &BoardId(board_id.to_owned()),
                &WidgetUpdateSpec {
                    node_id: widget_id,
                    title: Some("Ghost".to_owned()),
                    html: None,
                    state_json: None,
                    summary: None,
                    snapshot_data_url: None,
                    error_message: None,
                    agent_turn: None,
                    mark_untrusted: false,
                },
            )
            .await
            .is_err()
    );
    assert!(
        state
            .hub
            .write_ink_ocr(
                &BoardId(board_id.to_owned()),
                &[InkOcrWriteback {
                    node_id: "ink-fts-1".to_owned(),
                    ocr_text: "Ghost".to_owned(),
                    ocr_confidence: Some(0.5),
                    ocr_lang: None,
                    ocr_updated_at_ms: None,
                }],
                None,
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn mcp_widget_and_ocr_updates_index_into_fts5_and_respect_deleted_boards() {
    let state = test_state();
    state
        .hub
        .create_board(&CreateBoardInput {
            board_id: BoardId("b-fts-w".to_owned()),
            title: "Q4 Planning".to_owned(),
            parent_folder_id: None,
            tags: vec!["widgets".to_owned()],
        })
        .await
        .unwrap();

    let created = call_tool(
        &state,
        "canvas_create_widget",
        json!({
            "board_id": "b-fts-w",
            "bundle_id": "ai.tracker",
            "title": "Launch Tracker",
            "summary": "Milestone Alpha Ready",
            "state_json": { "phase": "alpha" },
            "bounds": { "x": 10.0, "y": 20.0, "width": 300.0, "height": 200.0 }
        }),
    )
    .await;
    let widget_id = created["structuredContent"]["node_id"]
        .as_str()
        .unwrap()
        .to_owned();

    let hits = state
        .store
        .search_boards("Milestone", false, &FolderFilter::All, 10)
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].board_id, "b-fts-w");

    let updated = call_tool(
        &state,
        "canvas_update_widget",
        json!({
            "board_id": "b-fts-w",
            "node_id": widget_id,
            "summary": "Zeta Shipped",
            "state_json": { "phase": "zeta" }
        }),
    )
    .await;
    assert!(updated.get("isError").is_none());
    assert_eq!(search_api_board_ids(&state, "Zeta").await, vec!["b-fts-w"]);

    seed_ink_stroke(&state, "b-fts-w", "ink-fts-1").await;
    let ocr_resp = call_tool(
        &state,
        "canvas_write_ink_ocr",
        json!({
            "board_id": "b-fts-w",
            "node_id": "ink-fts-1",
            "ocr_text": "Quantum Telemetry Note",
            "ocr_confidence": 0.94,
            "ocr_lang": "en-US",
            "ocr_updated_at_ms": 600
        }),
    )
    .await;
    assert_eq!(ocr_resp["structuredContent"]["updated_count"], json!(1));
    assert_eq!(
        search_api_board_ids(&state, "Telemetry").await,
        vec!["b-fts-w"]
    );

    assert_deleted_board_rejects_widget_and_ocr(&state, "b-fts-w", widget_id).await;
}
