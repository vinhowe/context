use crate::hub::BoardHub;
use crate::store;
use crate::test_support::{
    TempDirGuard, call_json, connect_owner_ws, make_disk_test_state, make_test_state, spawn_owner,
    ws_upgrade_status,
};
use axum::http::StatusCode;
use canvas_math::{Oklch, Rect};
use canvas_schema::{AgentTurnId, BoardId, Command, Node, NodeId, NodeKind};
use std::collections::BTreeMap;
use std::sync::Arc;

#[tokio::test]
async fn folder_crud_and_cycle_rejection_http_roundtrip() {
    let state = make_test_state(false);
    let (addr, server_task) = spawn_owner(state).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let (st, f1) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/folders"),
        Some(serde_json::json!({ "id": "f1", "name": "Work", "sort_order": 1 })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(f1["folder"]["id"], "f1");

    let (st, f2) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/folders"),
        Some(serde_json::json!({ "id": "f2", "name": "Sub", "parent_folder_id": "f1" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(f2["folder"]["parent_folder_id"], "f1");

    let (st, _) = call_json(
        &client,
        reqwest::Method::PATCH,
        &format!("{base}/api/folders/f1"),
        Some(serde_json::json!({ "parent_folder_id": "f2" })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, list) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("{base}/api/folders"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list["folders"].as_array().unwrap().len(), 2);

    let (st, _) = call_json(
        &client,
        reqwest::Method::DELETE,
        &format!("{base}/api/folders/f1"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    server_task.abort();
}

#[tokio::test]
async fn board_crud_move_and_null_parent_http_roundtrip() {
    let state = make_test_state(false);
    let (addr, server_task) = spawn_owner(state).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let _ = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/folders"),
        Some(serde_json::json!({ "id": "f2", "name": "Sub" })),
    )
    .await;
    let (st, b) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/boards"),
        Some(serde_json::json!({
            "id": "b1", "title": "Spec", "parent_folder_id": "f2", "tags": ["m1"]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(b["board"]["parent_folder_id"], "f2");

    let (st, _) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/boards"),
        Some(serde_json::json!({ "id": "b1", "title": "Dup" })),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, _) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/boards"),
        Some(serde_json::json!({ "title": "Bad", "parent_folder_id": "missing" })),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, patched) = call_json(
        &client,
        reqwest::Method::PATCH,
        &format!("{base}/api/boards/b1"),
        Some(serde_json::json!({ "title": "Spec v2" })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(patched["board"]["parent_folder_id"], "f2");

    let (st, unfiled) = call_json(
        &client,
        reqwest::Method::PATCH,
        &format!("{base}/api/boards/b1"),
        Some(serde_json::json!({ "parent_folder_id": null })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        unfiled["board"]["parent_folder_id"],
        serde_json::Value::Null
    );
    server_task.abort();
}

async fn seed_physics_card(hub: &BoardHub, board_id: &str) {
    let node = Node {
        id: NodeId("c1".to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
        rotation_rad: 0.0,
        z_order: "a0".to_owned(),
        kind: NodeKind::Card {
            text_key: "k1".to_owned(),
            fill: Oklch::new(0.9, 0.02, 0.0, 1.0),
            style: canvas_schema::CardStyle::card(),
        },
        extra: BTreeMap::new(),
    };
    let bid = BoardId(board_id.to_owned());
    hub.dispatch_agent_command(
        &bid,
        &Command::CreateNode {
            node,
            agent_turn: None,
        },
    )
    .await
    .unwrap();
    hub.edit_agent_card_text(
        &bid,
        "c1",
        &canvas_sync::Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Hamiltonian energy conservation".to_owned(),
        },
        None,
    )
    .await
    .unwrap();
    hub.refresh_fts(&bid).await.unwrap();
}

#[tokio::test]
async fn fts5_indexes_commits_snapshots_and_search_http_roundtrip() {
    let state = make_test_state(false);
    state
        .hub
        .bootstrap_default_board(&state.default_board_id)
        .await
        .unwrap();
    let (addr, server_task) = spawn_owner(Arc::clone(&state)).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let (st, created) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/boards"),
        Some(serde_json::json!({ "title": "Physics Notes", "tags": ["relativity"] })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let board_id = created["board"]["id"].as_str().unwrap().to_owned();
    seed_physics_card(&state.hub, &board_id).await;

    let (st, res) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("{base}/api/search?q=Hamiltonian"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["results"][0]["board_id"], board_id);

    let (st, _) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("{base}/api/search?q=%24E%3Dmc%5E2%24"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let _ = call_json(
        &client,
        reqwest::Method::PATCH,
        &format!("{base}/api/boards/{board_id}"),
        Some(serde_json::json!({ "archived": true })),
    )
    .await;
    let (_, active) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("{base}/api/search?q=Hamiltonian"),
        None,
    )
    .await;
    assert!(active["results"].as_array().unwrap().is_empty());
    let (_, all) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("{base}/api/search?q=Hamiltonian&include_archived=true"),
        None,
    )
    .await;
    assert_eq!(all["results"].as_array().unwrap().len(), 1);
    server_task.abort();
}

#[tokio::test]
async fn delete_board_evicts_ws_revokes_shares_and_blocks_resurrection() {
    use tokio::io::AsyncReadExt;
    let state = make_test_state(true);
    let (addr, server_task) = spawn_owner(Arc::clone(&state)).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let (st, _) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/boards"),
        Some(serde_json::json!({ "id": "b-del", "title": "Ephemeral" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let (_, share_res) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/share"),
        Some(serde_json::json!({ "board_id": "b-del", "role": "view" })),
    )
    .await;
    let jti = share_res["jti"].as_str().unwrap().to_owned();
    let mut ws_stream = connect_owner_ws(addr, "b-del").await;

    let (st, del_body) = call_json(
        &client,
        reqwest::Method::DELETE,
        &format!("{base}/api/boards/b-del"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(del_body["ok"], true);
    assert!(state.store.is_share_revoked(&jti));

    let mut frame_buf = [0_u8; 64];
    let fn_len = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        ws_stream.read(&mut frame_buf),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(fn_len >= 4);
    assert_eq!(frame_buf[0], 0x88);
    assert_eq!(u16::from_be_bytes([frame_buf[2], frame_buf[3]]), 4004);

    assert_eq!(
        ws_upgrade_status(&client, addr, "b-del").await,
        StatusCode::NOT_FOUND
    );
    assert!(
        state
            .hub
            .undo_agent_turn(&BoardId("b-del".to_owned()), &AgentTurnId("t1".to_owned()))
            .await
            .is_err()
    );
    assert!(!state.store.board_exists(&BoardId("b-del".to_owned())));
    server_task.abort();
}

#[tokio::test]
async fn deleted_board_tombstone_persists_across_server_restart() {
    let dir = std::env::temp_dir().join(format!(
        "canvas-h2-restart-{}-{}",
        std::process::id(),
        store::now_unix_ms()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let _guard = TempDirGuard(dir.clone());
    let db_path = dir.join("canvas.sqlite");
    let client = reqwest::Client::new();

    let state1 = make_disk_test_state(&db_path);
    state1
        .hub
        .bootstrap_default_board(&state1.default_board_id)
        .await
        .unwrap();
    let (addr1, task1) = spawn_owner(Arc::clone(&state1)).await;
    let (st, _) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("http://{addr1}/api/boards"),
        Some(serde_json::json!({ "id": "b-restart-del", "title": "Doomed" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let (st, _) = call_json(
        &client,
        reqwest::Method::DELETE,
        &format!("http://{addr1}/api/boards/b-restart-del"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    task1.abort();
    drop(state1);

    let state2 = make_disk_test_state(&db_path);
    state2
        .hub
        .bootstrap_default_board(&state2.default_board_id)
        .await
        .unwrap();
    let deleted_id = BoardId("b-restart-del".to_owned());
    assert!(state2.hub.is_deleted(&deleted_id).await);
    assert!(
        state2
            .hub
            .room(&deleted_id)
            .await
            .deleted
            .load(std::sync::atomic::Ordering::Acquire)
    );
    assert!(!state2.store.board_exists(&deleted_id));
    assert!(state2.store.board_exists(&BoardId("home".to_owned())));

    let (addr2, task2) = spawn_owner(Arc::clone(&state2)).await;
    assert_eq!(
        ws_upgrade_status(&client, addr2, "b-restart-del").await,
        StatusCode::NOT_FOUND
    );
    let (st, boards_res) = call_json(
        &client,
        reqwest::Method::GET,
        &format!("http://{addr2}/api/boards"),
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let ids: Vec<&str> = boards_res["boards"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| b["id"].as_str())
        .collect();
    assert_eq!(ids, vec!["home"]);

    let (st, _) = call_json(
        &client,
        reqwest::Method::POST,
        &format!("http://{addr2}/api/boards"),
        Some(serde_json::json!({ "id": "b-restart-del", "title": "Reborn" })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert!(!state2.hub.is_deleted(&deleted_id).await);
    drop(connect_owner_ws(addr2, "b-restart-del").await);
    task2.abort();
}

#[tokio::test]
async fn deleted_home_board_does_not_resurrect_across_restart() {
    let dir = std::env::temp_dir().join(format!(
        "canvas-h2-home-{}-{}",
        std::process::id(),
        store::now_unix_ms()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let _guard = TempDirGuard(dir.clone());
    let db_path = dir.join("canvas.sqlite");

    let state1 = make_disk_test_state(&db_path);
    state1
        .hub
        .bootstrap_default_board(&state1.default_board_id)
        .await
        .unwrap();
    assert!(
        state1
            .hub
            .delete_board(&BoardId("home".to_owned()))
            .await
            .unwrap()
    );
    drop(state1);

    let state2 = make_disk_test_state(&db_path);
    state2
        .hub
        .bootstrap_default_board(&state2.default_board_id)
        .await
        .unwrap();
    let home = BoardId("home".to_owned());
    assert!(state2.hub.is_deleted(&home).await);
    assert!(!state2.store.board_exists(&home));
    assert!(
        state2
            .hub
            .room(&home)
            .await
            .deleted
            .load(std::sync::atomic::Ordering::Acquire)
    );
}
