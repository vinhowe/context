use super::{blob_disk_path, run_blob_gc_once};
use crate::AppState;
use crate::store::now_unix_ms;
use crate::test_support::{TestApp, sample_media_node, sample_png_bytes};
use axum::http::StatusCode;
use canvas_schema::{AgentTurnId, AtomicPatch, BoardId, ClientId, Command, NodeId, OpId};
use canvas_sync::{PushOutcome, SyncServerState};
use std::sync::Arc;

fn unref_ts(state: &AppState, sha: &str) -> Option<u64> {
    state
        .store
        .get_blob(sha)
        .unwrap()
        .unwrap()
        .unreferenced_since_ms
}

async fn gc_once(app: &TestApp, grace_ms: u64, now_ms: u64) -> usize {
    run_blob_gc_once(
        &app.state.store,
        app.data_dir(),
        &app.state.blob_io_lock,
        grace_ms,
        now_ms,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn orphan_upload_gc_preserves_before_grace_and_purges_after_expiry() {
    let grace_ms = 5_000_u64;
    let app = TestApp::disk("gc-orphan", grace_ms, false).await;

    let orphan_sha = app
        .upload_blob(b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec())
        .await;
    let orphan_ts = unref_ts(&app.state, &orphan_sha).unwrap();
    assert_eq!(gc_once(&app, grace_ms, orphan_ts + grace_ms - 1).await, 0);
    assert!(
        blob_disk_path(app.data_dir(), &orphan_sha)
            .unwrap()
            .exists()
    );
    assert_eq!(gc_once(&app, grace_ms, orphan_ts + grace_ms).await, 1);
    assert!(
        !blob_disk_path(app.data_dir(), &orphan_sha)
            .unwrap()
            .exists()
    );
    assert!(app.state.store.get_blob(&orphan_sha).unwrap().is_none());
}

#[tokio::test]
async fn delayed_refcount_gc_preserves_before_grace_and_undo_and_purges_after_expiry() {
    let grace_ms = 5_000_u64;
    let app = TestApp::disk("gc", grace_ms, false).await;

    let sha = app.upload_blob(sample_png_bytes()).await;
    let board = BoardId("board-gc".to_owned());
    app.state
        .hub
        .dispatch_agent_command(
            &board,
            &Command::create(sample_media_node("m1", &sha, false))
                .with_agent_turn(Some(AgentTurnId("turn-media".to_owned()))),
        )
        .await
        .unwrap();
    assert!(
        app.state
            .store
            .board_references_blob(&board.0, &sha)
            .unwrap()
    );
    assert_eq!(unref_ts(&app.state, &sha), None);

    let del_turn = AgentTurnId("turn-del".to_owned());
    app.state
        .hub
        .dispatch_agent_command(
            &board,
            &Command::DeleteNodes {
                ids: vec![NodeId("m1".to_owned())],
                agent_turn: Some(del_turn.clone()),
            },
        )
        .await
        .unwrap();
    let ts = unref_ts(&app.state, &sha).unwrap();
    assert_eq!(gc_once(&app, grace_ms, ts + grace_ms - 1).await, 0);
    assert!(blob_disk_path(app.data_dir(), &sha).unwrap().exists());

    app.state
        .hub
        .undo_agent_turn(&board, &del_turn)
        .await
        .unwrap();
    assert_eq!(unref_ts(&app.state, &sha), None);
    assert_eq!(gc_once(&app, grace_ms, ts + grace_ms + 10_000).await, 0);
    assert!(blob_disk_path(app.data_dir(), &sha).unwrap().exists());

    assert!(app.state.hub.delete_board(&board).await.unwrap());
    let board_del_ts = unref_ts(&app.state, &sha).unwrap();
    assert_eq!(gc_once(&app, grace_ms, board_del_ts + grace_ms).await, 1);
    assert!(!blob_disk_path(app.data_dir(), &sha).unwrap().exists());
    assert_eq!(
        app.owner_get(&format!("/api/blobs/{sha}")).await.status(),
        StatusCode::NOT_FOUND
    );
}

async fn race_commit_gc_and_upload(
    app: &TestApp,
    mut next_state: SyncServerState,
    idx: usize,
    sha: &str,
    grace_ms: u64,
) -> SyncServerState {
    let cmd = Command::create(sample_media_node(&format!("m-{idx}"), sha, false));
    let patch = canvas_engine::resolve_command(&next_state.doc, &cmd).unwrap();
    let op_id = OpId {
        client: ClientId("race".to_owned()),
        seq: (idx + 1) as u64,
    };
    assert!(matches!(
        next_state.handle_push(op_id, patch),
        PushOutcome::Broadcast(_)
    ));
    let entry = next_state.op_log().last().unwrap().clone();
    let store_ref = Arc::clone(&app.state.store);
    let st_clone = Arc::clone(&app.state);
    let dir_owned = app.data_dir().to_path_buf();
    let mut payload = sample_png_bytes();
    payload.push(u8::try_from(idx).unwrap());

    let commit_fut = tokio::task::spawn_blocking(move || {
        store_ref.persist_commit(&next_state, &entry).unwrap();
        next_state
    });
    let gc_fut = async move {
        let now_future = now_unix_ms() + grace_ms + 50_000;
        let _ = run_blob_gc_once(
            &st_clone.store,
            &dir_owned,
            &st_clone.blob_io_lock,
            grace_ms,
            now_future,
        )
        .await
        .unwrap();
    };
    let (returned_state, (), (up_status, _)) =
        tokio::join!(commit_fut, gc_fut, app.post_blob(payload, None));
    assert_eq!(up_status, StatusCode::OK);
    returned_state.unwrap()
}

#[tokio::test]
async fn concurrent_upload_gc_and_persist_commit_preserve_referenced_blobs() {
    let grace_ms = 1_000_u64;
    let app = TestApp::disk("gc-race", grace_ms, false).await;

    let mut shas = Vec::new();
    for idx in 0..8_u8 {
        let mut payload = sample_png_bytes();
        payload.push(idx);
        shas.push(app.upload_blob(payload).await);
    }
    let board = BoardId("board-race".to_owned());
    app.state.store.ensure_board_row(&board, 1).unwrap();

    let mut server_state = SyncServerState::new(board.clone());
    for (idx, sha) in shas.iter().enumerate() {
        server_state = race_commit_gc_and_upload(&app, server_state, idx, sha, grace_ms).await;
    }

    let final_op = OpId {
        client: ClientId("race".to_owned()),
        seq: 99,
    };
    assert!(matches!(
        server_state.handle_push(final_op, AtomicPatch::new(Vec::new(), Vec::new(), None)),
        PushOutcome::Broadcast(_)
    ));
    let final_entry = server_state.op_log().last().unwrap();
    app.state
        .store
        .persist_commit(&server_state, final_entry)
        .unwrap();

    for sha in &shas {
        assert!(
            app.state
                .store
                .board_references_blob(&board.0, sha)
                .unwrap()
        );
        assert!(blob_disk_path(app.data_dir(), sha).unwrap().exists());
        assert_eq!(
            app.owner_get(&format!("/api/blobs/{sha}")).await.status(),
            StatusCode::OK
        );
    }
}
