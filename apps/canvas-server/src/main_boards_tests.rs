use crate::hub::BoardHub;
use crate::test_support::{
    TempDirGuard, TestApp, TestStateBuilder, connect_owner_ws, sample_card_node, ws_upgrade_status,
};
use axum::http::StatusCode;
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, BoardId, Command};
use serde_json::{Value, json};

#[tokio::test]
async fn folder_crud_and_cycle_rejection_http_roundtrip() {
    let app = TestApp::owner(TestStateBuilder::new().build()).await;

    let (st, f1) = app
        .post_json(
            "/api/folders",
            json!({ "id": "f1", "name": "Work", "sort_order": 1 }),
        )
        .await;
    assert_eq!(
        (st, &f1["folder"]["id"]),
        (StatusCode::CREATED, &json!("f1"))
    );

    let (st, f2) = app
        .post_json(
            "/api/folders",
            json!({ "id": "f2", "name": "Sub", "parent_folder_id": "f1" }),
        )
        .await;
    assert_eq!(
        (st, &f2["folder"]["parent_folder_id"]),
        (StatusCode::CREATED, &json!("f1"))
    );

    let (st, _) = app
        .patch_json("/api/folders/f1", json!({ "parent_folder_id": "f2" }))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, list) = app.get_json("/api/folders").await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list["folders"].as_array().unwrap().len(), 2);

    let (st, _) = app.delete_json("/api/folders/f1").await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn board_crud_move_and_null_parent_http_roundtrip() {
    let app = TestApp::owner(TestStateBuilder::new().build()).await;

    let _ = app
        .post_json("/api/folders", json!({ "id": "f2", "name": "Sub" }))
        .await;
    let (st, b) = app
        .post_json(
            "/api/boards",
            json!({ "id": "b1", "title": "Spec", "parent_folder_id": "f2", "tags": ["m1"] }),
        )
        .await;
    assert_eq!(
        (st, &b["board"]["parent_folder_id"]),
        (StatusCode::CREATED, &json!("f2"))
    );

    for (body, expected) in [
        (json!({ "id": "b1", "title": "Dup" }), StatusCode::CONFLICT),
        (
            json!({ "title": "Bad", "parent_folder_id": "missing" }),
            StatusCode::NOT_FOUND,
        ),
    ] {
        assert_eq!(app.post_json("/api/boards", body).await.0, expected);
    }

    let (st, patched) = app
        .patch_json("/api/boards/b1", json!({ "title": "Spec v2" }))
        .await;
    assert_eq!(
        (st, &patched["board"]["parent_folder_id"]),
        (StatusCode::OK, &json!("f2"))
    );

    let (st, unfiled) = app
        .patch_json("/api/boards/b1", json!({ "parent_folder_id": null }))
        .await;
    assert_eq!(
        (st, &unfiled["board"]["parent_folder_id"]),
        (StatusCode::OK, &Value::Null)
    );
}

async fn seed_physics_card(hub: &BoardHub, board_id: &str) {
    let bid = BoardId(board_id.to_owned());
    let node = sample_card_node("c1", "k1", Rect::new(0.0, 0.0, 200.0, 120.0), "a0");
    hub.dispatch_agent_command(&bid, &Command::create(node))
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
    let app = TestApp::owner(TestStateBuilder::new().build_bootstrapped().await).await;

    let (st, created) = app
        .post_json(
            "/api/boards",
            json!({ "title": "Physics Notes", "tags": ["relativity"] }),
        )
        .await;
    assert_eq!(st, StatusCode::CREATED);
    let board_id = created["board"]["id"].as_str().unwrap().to_owned();
    seed_physics_card(&app.state.hub, &board_id).await;

    let (st, res) = app.get_json("/api/search?q=Hamiltonian").await;
    assert_eq!(
        (st, res["results"][0]["board_id"].as_str()),
        (StatusCode::OK, Some(board_id.as_str()))
    );

    assert_eq!(
        app.get_json("/api/search?q=%24E%3Dmc%5E2%24").await.0,
        StatusCode::OK
    );

    let _ = app
        .patch_json(
            &format!("/api/boards/{board_id}"),
            json!({ "archived": true }),
        )
        .await;
    assert!(
        app.get_json("/api/search?q=Hamiltonian").await.1["results"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let (_, all) = app
        .get_json("/api/search?q=Hamiltonian&include_archived=true")
        .await;
    assert_eq!(all["results"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn delete_board_evicts_ws_revokes_shares_and_blocks_resurrection() {
    use tokio::io::AsyncReadExt;
    let app = TestApp::owner(TestStateBuilder::new().allow_local_shares(true).build()).await;
    let addr = app.owner_addr.unwrap();

    assert_eq!(
        app.post_json(
            "/api/boards",
            json!({ "id": "b-del", "title": "Ephemeral" })
        )
        .await
        .0,
        StatusCode::CREATED
    );
    let (_, share_res) = app
        .post_json("/api/share", json!({ "board_id": "b-del", "role": "view" }))
        .await;
    let jti = share_res["jti"].as_str().unwrap().to_owned();
    let mut ws_stream = connect_owner_ws(addr, "b-del").await;

    let (st, del_body) = app.delete_json("/api/boards/b-del").await;
    assert_eq!((st, &del_body["ok"]), (StatusCode::OK, &json!(true)));
    assert!(app.state.store.is_share_revoked(&jti));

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
        ws_upgrade_status(&app.client, addr, "b-del").await,
        StatusCode::NOT_FOUND
    );
    assert!(
        app.state
            .hub
            .undo_agent_turn(&BoardId("b-del".to_owned()), &AgentTurnId("t1".to_owned()))
            .await
            .is_err()
    );
    assert!(!app.state.store.board_exists(&BoardId("b-del".to_owned())));
}

#[tokio::test]
async fn deleted_board_tombstone_persists_across_server_restart() {
    let dir = TempDirGuard::new("h2-restart");

    {
        let app1 = TestApp::owner(
            TestStateBuilder::new()
                .disk(&dir.0)
                .build_bootstrapped()
                .await,
        )
        .await;
        assert_eq!(
            app1.post_json(
                "/api/boards",
                json!({ "id": "b-restart-del", "title": "Doomed" })
            )
            .await
            .0,
            StatusCode::CREATED
        );
        assert_eq!(
            app1.delete_json("/api/boards/b-restart-del").await.0,
            StatusCode::OK
        );
    }

    let app2 = TestApp::owner(
        TestStateBuilder::new()
            .disk(&dir.0)
            .build_bootstrapped()
            .await,
    )
    .await;
    let addr2 = app2.owner_addr.unwrap();
    let deleted_id = BoardId("b-restart-del".to_owned());
    assert!(app2.state.hub.is_deleted(&deleted_id).await);
    assert!(
        app2.state
            .hub
            .room(&deleted_id)
            .await
            .deleted
            .load(std::sync::atomic::Ordering::Acquire)
    );
    assert!(!app2.state.store.board_exists(&deleted_id));
    assert!(app2.state.store.board_exists(&BoardId("home".to_owned())));

    assert_eq!(
        ws_upgrade_status(&app2.client, addr2, "b-restart-del").await,
        StatusCode::NOT_FOUND
    );
    let (st, boards_res) = app2.get_json("/api/boards").await;
    assert_eq!(st, StatusCode::OK);
    let ids: Vec<&str> = boards_res["boards"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|b| b["id"].as_str())
        .collect();
    assert_eq!(ids, vec!["home"]);

    assert_eq!(
        app2.post_json(
            "/api/boards",
            json!({ "id": "b-restart-del", "title": "Reborn" })
        )
        .await
        .0,
        StatusCode::CREATED
    );
    assert!(!app2.state.hub.is_deleted(&deleted_id).await);
    drop(connect_owner_ws(addr2, "b-restart-del").await);
}

#[tokio::test]
async fn deleted_home_board_does_not_resurrect_across_restart() {
    let dir = TempDirGuard::new("h2-home");

    let state1 = TestStateBuilder::new()
        .disk(&dir.0)
        .build_bootstrapped()
        .await;
    assert!(
        state1
            .hub
            .delete_board(&BoardId("home".to_owned()))
            .await
            .unwrap()
    );
    drop(state1);

    let state2 = TestStateBuilder::new()
        .disk(&dir.0)
        .build_bootstrapped()
        .await;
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
