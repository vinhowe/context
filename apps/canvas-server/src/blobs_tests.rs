use super::storage::detect_media_mime;
use super::test_support::{
    TestDirGuard, guest_get_status, has_temp_part_files, make_disk_state, post_blob_json,
    sample_media_node, sample_png_bytes, spawn_test_router, upload_test_blob,
};
use super::{
    BLOB_CACHE_CONTROL_GUEST, BLOB_CACHE_CONTROL_OWNER, DEFAULT_BLOB_GC_GRACE_MS, MAX_BLOB_BYTES,
    blob_disk_path,
};
use crate::share::now_unix_secs;
use crate::{build_guest_router, build_router};
use axum::http::StatusCode;
use canvas_schema::{BoardId, Command, NodeId};
use std::sync::Arc;

#[test]
fn magic_byte_detection_accepts_media_and_rejects_unsafe_payloads() {
    let png = sample_png_bytes();
    let accepted: &[(&[u8], &str)] = &[
        (&png, "image/png"),
        (&[0xFF, 0xD8, 0xFF, 0xE0, 0x00], "image/jpeg"),
        (b"RIFF\x24\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"%PDF-1.7\n", "application/pdf"),
        (
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00mif1avifMA1B",
            "image/avif",
        ),
        (
            b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00miafavifMA1B",
            "image/avif",
        ),
    ];
    for &(bytes, mime) in accepted {
        assert_eq!(detect_media_mime(bytes), Some(mime));
    }

    let rejected: &[&[u8]] = &[
        b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom",
        b"",
        b"\x89PNG",
        b"<svg xmlns='http://www.w3.org/2000/svg'/>",
        b"<!doctype html><script>1</script>",
        b"RIFF\x00\x00\x00\x00WAVEfmt ",
        b"plain text",
    ];
    for bytes in rejected {
        assert_eq!(detect_media_mime(bytes), None);
    }
}

#[tokio::test]
async fn owner_blob_upload_rejects_invalid_magic_and_enforces_25mb_cap() {
    let dir = TestDirGuard::new("owner-cap");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    for payload in [
        b"<svg/>".as_slice(),
        b"hello world".as_slice(),
        b"".as_slice(),
    ] {
        let res = client
            .post(format!("{base}/api/blobs"))
            .body(payload.to_vec())
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }
    assert!(!has_temp_part_files(&dir.0));

    let mut exact_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
    exact_cap.resize(MAX_BLOB_BYTES, 0x42);
    let (ok_status, ok_json) =
        post_blob_json(&client, &format!("{base}/api/blobs"), exact_cap, None).await;
    assert_eq!(ok_status, StatusCode::OK);
    assert_eq!(ok_json["mime"], "image/jpeg");
    assert_eq!(ok_json["byte_len"], MAX_BLOB_BYTES);

    let mut over_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
    over_cap.resize(MAX_BLOB_BYTES + 1, 0x42);
    let fail_cap = client
        .post(format!("{base}/api/blobs"))
        .body(over_cap)
        .send()
        .await
        .unwrap();
    assert_eq!(fail_cap.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(!has_temp_part_files(&dir.0));
    server_task.abort();
}

#[tokio::test]
async fn owner_blob_upload_deduplicates_and_streams_get_head_with_cache_headers() {
    let dir = TestDirGuard::new("owner-get");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let png = sample_png_bytes();
    let (s1, up1) = post_blob_json(
        &client,
        &format!("{base}/api/blobs"),
        png.clone(),
        Some("text/html"),
    )
    .await;
    assert_eq!(s1, StatusCode::OK);
    let (s2, up2) = post_blob_json(&client, &format!("{base}/api/blobs"), png.clone(), None).await;
    assert_eq!(s2, StatusCode::OK);
    assert_eq!(up1["sha256"], up2["sha256"]);
    assert_eq!(up1["mime"], "image/png");
    assert_eq!(up1["byte_len"], png.len());
    let sha = up1["sha256"].as_str().unwrap();
    assert!(blob_disk_path(&dir.0, sha).unwrap().exists());

    assert_eq!(
        client
            .get(format!("{base}/api/blobs/not-a-hash"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        client
            .get(format!("{base}/api/blobs/{}", "0".repeat(64)))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );

    let get_res = client
        .get(format!("{base}/api/blobs/{sha}"))
        .send()
        .await
        .unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    assert_eq!(get_res.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(
        get_res.headers().get("cache-control").unwrap(),
        BLOB_CACHE_CONTROL_OWNER
    );
    assert_eq!(
        get_res.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        get_res.headers().get("content-length").unwrap(),
        &png.len().to_string()
    );
    assert_eq!(get_res.bytes().await.unwrap().as_ref(), png.as_slice());

    let head_res = client
        .head(format!("{base}/api/blobs/{sha}"))
        .send()
        .await
        .unwrap();
    assert_eq!(head_res.status(), StatusCode::OK);
    assert_eq!(
        head_res.headers().get("content-length").unwrap(),
        &png.len().to_string()
    );
    assert!(head_res.bytes().await.unwrap().is_empty());
    server_task.abort();
}

async fn assert_guest_pdf_ok(
    client: &reqwest::Client,
    url: &str,
    secret: &str,
    expected_bytes: &[u8],
) {
    let exp = (now_unix_secs() + 3600).to_string();
    let ok_res = client
        .get(url)
        .header("x-canvas-origin-secret", secret)
        .header("x-canvas-guest", "1")
        .header("x-canvas-board-id", "board-a")
        .header("x-canvas-role", "view")
        .header("x-canvas-share-exp", exp)
        .header("x-canvas-share-jti", "jti_test_ok")
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status(), StatusCode::OK);
    assert_eq!(
        ok_res.headers().get("cache-control").unwrap(),
        BLOB_CACHE_CONTROL_GUEST
    );
    assert_eq!(
        ok_res.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        ok_res.headers().get("content-type").unwrap(),
        "application/pdf"
    );
    assert_eq!(ok_res.bytes().await.unwrap().as_ref(), expected_bytes);
}

#[tokio::test]
async fn guest_router_isolates_cross_board_unreferenced_deleted_node_and_deleted_board_blobs() {
    let dir = TestDirGuard::new("guest");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    let (owner_addr, owner_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let (guest_addr, guest_task) = spawn_test_router(build_guest_router(Arc::clone(&state))).await;
    let owner_base = format!("http://{owner_addr}");
    let guest_base = format!("http://{guest_addr}");
    let client = reqwest::Client::new();

    let pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec();
    let pdf_sha = upload_test_blob(&client, &owner_base, pdf_bytes.clone()).await;
    let orphan_sha = upload_test_blob(&client, &owner_base, sample_png_bytes()).await;

    let board_a = BoardId("board-a".to_owned());
    state
        .store
        .ensure_board_row(&BoardId("board-b".to_owned()), 100)
        .unwrap();
    state
        .hub
        .dispatch_agent_command(
            &board_a,
            &Command::CreateNode {
                node: sample_media_node("pdf-1", &pdf_sha, true),
                agent_turn: None,
            },
        )
        .await
        .unwrap();

    let secret = state.config.origin_secret.as_deref().unwrap();
    let url_a = format!("{guest_base}/api/blobs/{pdf_sha}?board=board-a");
    let url_b = format!("{guest_base}/api/blobs/{pdf_sha}?board=board-b");
    let url_orphan = format!("{guest_base}/api/blobs/{orphan_sha}?board=board-a");
    assert_guest_pdf_ok(&client, &url_a, secret, &pdf_bytes).await;
    assert_eq!(
        guest_get_status(&client, &url_b, "board-b", secret).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        guest_get_status(&client, &url_orphan, "board-a", secret).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        guest_get_status(&client, &url_b, "board-a", secret).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        client.get(&url_a).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );

    state
        .hub
        .dispatch_agent_command(
            &board_a,
            &Command::DeleteNodes {
                ids: vec![NodeId("pdf-1".to_owned())],
                agent_turn: None,
            },
        )
        .await
        .unwrap();
    assert!(blob_disk_path(&dir.0, &pdf_sha).unwrap().exists());
    assert_eq!(
        guest_get_status(&client, &url_a, "board-a", secret).await,
        StatusCode::FORBIDDEN
    );

    state.hub.delete_board(&board_a).await.unwrap();
    assert_eq!(
        guest_get_status(&client, &url_a, "board-a", secret).await,
        StatusCode::NOT_FOUND
    );
    owner_task.abort();
    guest_task.abort();
}

#[tokio::test]
async fn upload_ignores_spoofed_content_type_across_jpeg_webp_and_pdf() {
    let dir = TestDirGuard::new("mime-spoof");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let cases: &[(&str, Vec<u8>, &str)] = &[
        (
            "text/html",
            vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10],
            "image/jpeg",
        ),
        (
            "application/javascript",
            b"RIFF\x18\x00\x00\x00WEBPVP8 ".to_vec(),
            "image/webp",
        ),
        (
            "image/svg+xml",
            b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec(),
            "application/pdf",
        ),
    ];

    for (spoof_ct, payload, expected_mime) in cases {
        let (status, json) = post_blob_json(
            &client,
            &format!("{base}/api/blobs"),
            payload.clone(),
            Some(spoof_ct),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["mime"], *expected_mime);
        let sha = json["sha256"].as_str().unwrap();
        let get_res = client
            .get(format!("{base}/api/blobs/{sha}"))
            .send()
            .await
            .unwrap();
        assert_eq!(get_res.status(), StatusCode::OK);
        assert_eq!(
            get_res.headers().get("content-type").unwrap(),
            *expected_mime
        );
        assert_eq!(
            get_res.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
    }
    server_task.abort();
}

#[tokio::test]
async fn blob_routes_reject_path_traversal_encoded_slash_and_uppercase_hash() {
    let dir = TestDirGuard::new("path-traversal");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    state
        .store
        .ensure_board_row(&BoardId("board-a".to_owned()), 100)
        .unwrap();
    let (owner_addr, owner_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let (guest_addr, guest_task) = spawn_test_router(build_guest_router(Arc::clone(&state))).await;
    let owner_base = format!("http://{owner_addr}");
    let guest_base = format!("http://{guest_addr}");
    let client = reqwest::Client::new();

    let sha = upload_test_blob(&client, &owner_base, sample_png_bytes()).await;
    let upper_sha = sha.to_ascii_uppercase();
    let secret = state.config.origin_secret.as_deref().unwrap();

    for bad in ["..%2F..%2Fetc%2Fpasswd", "..%2F", "not-a-sha256"] {
        let owner_status = client
            .get(format!("{owner_base}/api/blobs/{bad}"))
            .send()
            .await
            .unwrap()
            .status();
        assert!(
            owner_status == StatusCode::BAD_REQUEST || owner_status == StatusCode::NOT_FOUND,
            "unexpected owner status {owner_status} for {bad}"
        );

        let guest_status = guest_get_status(
            &client,
            &format!("{guest_base}/api/blobs/{bad}?board=board-a"),
            "board-a",
            secret,
        )
        .await;
        assert!(
            guest_status == StatusCode::BAD_REQUEST || guest_status == StatusCode::NOT_FOUND,
            "unexpected guest status {guest_status} for {bad}"
        );
    }

    let upper_missing = "A".repeat(64);
    assert_eq!(
        client
            .get(format!("{owner_base}/api/blobs/{upper_missing}"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        guest_get_status(
            &client,
            &format!("{guest_base}/api/blobs/{upper_missing}?board=board-a"),
            "board-a",
            secret,
        )
        .await,
        StatusCode::FORBIDDEN
    );

    let upper_hit = client
        .get(format!("{owner_base}/api/blobs/{upper_sha}"))
        .send()
        .await
        .unwrap();
    assert_eq!(upper_hit.status(), StatusCode::OK);
    assert_eq!(
        upper_hit.bytes().await.unwrap().as_ref(),
        sample_png_bytes().as_slice()
    );
    assert_eq!(
        guest_get_status(
            &client,
            &format!("{guest_base}/api/blobs/{upper_sha}?board=board-a"),
            "board-a",
            secret,
        )
        .await,
        StatusCode::FORBIDDEN
    );
    owner_task.abort();
    guest_task.abort();
}

#[tokio::test]
async fn owner_get_blob_with_range_header_streams_valid_bytes_cleanly() {
    let dir = TestDirGuard::new("range-header");
    let state = make_disk_state(&dir.0, DEFAULT_BLOB_GC_GRACE_MS);
    let (addr, server_task) = spawn_test_router(build_router(Arc::clone(&state))).await;
    let base = format!("http://{addr}");
    let client = reqwest::Client::new();

    let png = sample_png_bytes();
    let sha = upload_test_blob(&client, &base, png.clone()).await;
    let resp = client
        .get(format!("{base}/api/blobs/{sha}"))
        .header("range", "bytes=0-7")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(resp.bytes().await.unwrap().as_ref(), png.as_slice());
    server_task.abort();
}
