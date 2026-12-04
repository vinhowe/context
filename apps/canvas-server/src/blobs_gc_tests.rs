use super::test_support::{
    TestDirGuard, make_disk_state, post_blob_json, sample_media_node, sample_png_bytes,
    spawn_test_router, upload_test_blob,
};
use super::{blob_disk_path, run_blob_gc_once};
use crate::store::now_unix_ms;
use crate::{AppState, build_router};
use axum::http::StatusCode;
use canvas_schema::{AgentTurnId, BoardId, Command, NodeId};
use std::path::Path;
use std::sync::Arc;

fn unref_ts(state: &AppState, sha: &str) -> Option<u64> {
    state
        .store
        .get_blob(sha)
        .unwrap()
        .unwrap()
        .unreferenced_since_ms
}

async fn gc_once(state: &AppState, dir: &Path, grace_ms: u64, now_ms: u64) -> usize {
    run_blob_gc_once(&state.store, dir, &state.blob_io_lock, grace_ms, now_ms)
        .await
        .unwrap()
}

#[tokio::test]
async fn orphan_upload_gc_preserves_before_grace_and_purges_after_expiry() {
    let dir = TestDirGuard::new("gc-orphan");
    let grace_ms = 5_000_u64;
    let state = make_disk_state(&dir.0, grace_ms);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let orphan_sha =
        upload_test_blob(&client, &base, b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec()).await;
    let orphan_ts = unref_ts(&state, &orphan_sha).unwrap();
    assert_eq!(
        gc_once(&state, &dir.0, grace_ms, orphan_ts + grace_ms - 1).await,
        0
    );
    assert!(blob_disk_path(&dir.0, &orphan_sha).unwrap().exists());
    assert_eq!(
        gc_once(&state, &dir.0, grace_ms, orphan_ts + grace_ms).await,
        1
    );
    assert!(!blob_disk_path(&dir.0, &orphan_sha).unwrap().exists());
    assert!(state.store.get_blob(&orphan_sha).unwrap().is_none());
    server_task.abort();
}

#[tokio::test]
async fn delayed_refcount_gc_preserves_before_grace_and_undo_and_purges_after_expiry() {
    let dir = TestDirGuard::new("gc");
    let grace_ms = 5_000_u64;
    let state = make_disk_state(&dir.0, grace_ms);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let sha = upload_test_blob(&client, &base, sample_png_bytes()).await;
    let board = BoardId("board-gc".to_owned());
    state
        .hub
        .dispatch_agent_command(
            &board,
            &Command::CreateNode {
                node: sample_media_node("m1", &sha, false),
                agent_turn: Some(AgentTurnId("turn-media".to_owned())),
            },
        )
        .await
        .unwrap();
    assert!(state.store.board_references_blob(&board.0, &sha).unwrap());
    assert_eq!(unref_ts(&state, &sha), None);

    let del_turn = AgentTurnId("turn-del".to_owned());
    state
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
    let ts = unref_ts(&state, &sha).unwrap();
    assert_eq!(
        gc_once(&state, &dir.0, grace_ms, ts + grace_ms - 1).await,
        0
    );
    assert!(blob_disk_path(&dir.0, &sha).unwrap().exists());

    state.hub.undo_agent_turn(&board, &del_turn).await.unwrap();
    assert_eq!(unref_ts(&state, &sha), None);
    assert_eq!(
        gc_once(&state, &dir.0, grace_ms, ts + grace_ms + 10_000).await,
        0
    );
    assert!(blob_disk_path(&dir.0, &sha).unwrap().exists());

    assert!(state.hub.delete_board(&board).await.unwrap());
    let board_del_ts = unref_ts(&state, &sha).unwrap();
    assert_eq!(
        gc_once(&state, &dir.0, grace_ms, board_del_ts + grace_ms).await,
        1
    );
    assert!(!blob_disk_path(&dir.0, &sha).unwrap().exists());
    let res = client
        .get(format!("{base}/api/blobs/{sha}"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    server_task.abort();
}

struct BlobGcRaceCtx<'a> {
    state: &'a Arc<AppState>,
    dir_path: &'a Path,
    base: &'a str,
    client: &'a reqwest::Client,
    grace_ms: u64,
}

async fn race_commit_gc_and_upload(
    ctx: &BlobGcRaceCtx<'_>,
    server_state: canvas_sync::SyncServerState,
    idx: usize,
    sha: &str,
) -> canvas_sync::SyncServerState {
    use canvas_engine::resolve_command;
    use canvas_schema::{ClientId, OpId};
    use canvas_sync::PushOutcome;

    let mut next_state = server_state;
    let cmd = Command::CreateNode {
        node: sample_media_node(&format!("m-{idx}"), sha, false),
        agent_turn: None,
    };
    let patch = resolve_command(&next_state.doc, &cmd).unwrap();
    let op_id = OpId {
        client: ClientId("race".to_owned()),
        seq: (idx + 1) as u64,
    };
    assert!(matches!(
        next_state.handle_push(op_id, patch),
        PushOutcome::Broadcast(_)
    ));
    let entry = next_state.op_log().last().unwrap().clone();
    let store_ref = Arc::clone(&ctx.state.store);
    let st_clone = Arc::clone(ctx.state);
    let dir_owned = ctx.dir_path.to_path_buf();
    let grace_ms = ctx.grace_ms;
    let mut payload = sample_png_bytes();
    payload.push(u8::try_from(idx).unwrap());
    let upload_url = format!("{}/api/blobs", ctx.base);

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
    let upload_fut = post_blob_json(ctx.client, &upload_url, payload, None);
    let (returned_state, (), (up_status, _)) = tokio::join!(commit_fut, gc_fut, upload_fut);
    assert_eq!(up_status, StatusCode::OK);
    returned_state.unwrap()
}

#[tokio::test]
async fn concurrent_upload_gc_and_persist_commit_preserve_referenced_blobs() {
    use canvas_schema::{AtomicPatch, ClientId, OpId};
    use canvas_sync::{PushOutcome, SyncServerState};

    let dir = TestDirGuard::new("gc-race");
    let grace_ms = 1_000_u64;
    let state = make_disk_state(&dir.0, grace_ms);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let mut shas = Vec::new();
    for idx in 0..8_u8 {
        let mut payload = sample_png_bytes();
        payload.push(idx);
        shas.push(upload_test_blob(&client, &base, payload).await);
    }
    let board = BoardId("board-race".to_owned());
    state.store.ensure_board_row(&board, 1).unwrap();

    let ctx = BlobGcRaceCtx {
        state: &state,
        dir_path: &dir.0,
        base: &base,
        client: &client,
        grace_ms,
    };
    let mut server_state = SyncServerState::new(board.clone());
    for (idx, sha) in shas.iter().enumerate() {
        server_state = race_commit_gc_and_upload(&ctx, server_state, idx, sha).await;
    }

    let noop_patch = AtomicPatch {
        ops: Vec::new(),
        inverse: Vec::new(),
        agent_turn: None,
    };
    let final_op = OpId {
        client: ClientId("race".to_owned()),
        seq: 99,
    };
    assert!(matches!(
        server_state.handle_push(final_op, noop_patch),
        PushOutcome::Broadcast(_)
    ));
    let final_entry = server_state.op_log().last().unwrap();
    state
        .store
        .persist_commit(&server_state, final_entry)
        .unwrap();

    for sha in &shas {
        assert!(state.store.board_references_blob(&board.0, sha).unwrap());
        assert!(blob_disk_path(&dir.0, sha).unwrap().exists());
        let resp = client
            .get(format!("{base}/api/blobs/{sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }
    server_task.abort();
}
