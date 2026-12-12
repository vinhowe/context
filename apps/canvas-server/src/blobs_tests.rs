use super::{
    BLOB_CACHE_CONTROL_GUEST, BLOB_CACHE_CONTROL_OWNER, DEFAULT_BLOB_GC_GRACE_MS, MAX_BLOB_BYTES,
    blob_disk_path,
};
use crate::test_support::{
    GuestHeadersBuilder, TestApp, has_temp_part_files, sample_media_node, sample_png_bytes,
};
use axum::http::StatusCode;
use canvas_schema::{BoardId, Command, NodeId, detect_media_mime};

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
    let app = TestApp::disk("owner-cap", DEFAULT_BLOB_GC_GRACE_MS, false).await;

    for payload in [
        b"<svg/>".as_slice(),
        b"hello world".as_slice(),
        b"".as_slice(),
    ] {
        let res = app
            .client
            .post(app.owner_url("/api/blobs"))
            .body(payload.to_vec())
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }
    assert!(!has_temp_part_files(app.data_dir()));

    let mut exact_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
    exact_cap.resize(MAX_BLOB_BYTES, 0x42);
    let (ok_status, ok_json) = app.post_blob(exact_cap, None).await;
    assert_eq!(ok_status, StatusCode::OK);
    assert_eq!(ok_json["mime"], "image/jpeg");
    assert_eq!(ok_json["byte_len"], MAX_BLOB_BYTES);

    let mut over_cap = vec![0xFF_u8, 0xD8, 0xFF, 0xE0];
    over_cap.resize(MAX_BLOB_BYTES + 1, 0x42);
    let fail_cap = app
        .client
        .post(app.owner_url("/api/blobs"))
        .body(over_cap)
        .send()
        .await
        .unwrap();
    assert_eq!(fail_cap.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(!has_temp_part_files(app.data_dir()));
}

#[tokio::test]
async fn owner_blob_upload_deduplicates_and_streams_get_head_with_cache_headers() {
    let app = TestApp::disk("owner-get", DEFAULT_BLOB_GC_GRACE_MS, false).await;
    let png = sample_png_bytes();

    let (s1, up1) = app.post_blob(png.clone(), Some("text/html")).await;
    let (s2, up2) = app.post_blob(png.clone(), None).await;
    assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK));
    assert_eq!(up1["sha256"], up2["sha256"]);
    assert_eq!(up1["mime"], "image/png");
    assert_eq!(up1["byte_len"], png.len());
    let sha = up1["sha256"].as_str().unwrap();
    assert!(blob_disk_path(app.data_dir(), sha).unwrap().exists());

    for (path, expected) in [
        ("/api/blobs/not-a-hash".to_owned(), StatusCode::BAD_REQUEST),
        (
            format!("/api/blobs/{}", "0".repeat(64)),
            StatusCode::NOT_FOUND,
        ),
    ] {
        assert_eq!(app.owner_get(&path).await.status(), expected);
    }

    let get_res = app.owner_get(&format!("/api/blobs/{sha}")).await;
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

    let head_res = app
        .client
        .head(app.owner_url(&format!("/api/blobs/{sha}")))
        .send()
        .await
        .unwrap();
    assert_eq!(head_res.status(), StatusCode::OK);
    assert_eq!(
        head_res.headers().get("content-length").unwrap(),
        &png.len().to_string()
    );
    assert!(head_res.bytes().await.unwrap().is_empty());
}

#[tokio::test]
async fn guest_router_isolates_cross_board_unreferenced_deleted_node_and_deleted_board_blobs() {
    let app = TestApp::disk("guest", DEFAULT_BLOB_GC_GRACE_MS, true).await;
    let pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec();
    let pdf_sha = app.upload_blob(pdf_bytes.clone()).await;
    let orphan_sha = app.upload_blob(sample_png_bytes()).await;

    let board_a = BoardId("board-a".to_owned());
    app.state
        .store
        .ensure_board_row(&BoardId("board-b".to_owned()), 100)
        .unwrap();
    app.state
        .hub
        .dispatch_agent_command(
            &board_a,
            &Command::create(sample_media_node("pdf-1", &pdf_sha, true)),
        )
        .await
        .unwrap();

    let path_a = format!("/api/blobs/{pdf_sha}?board=board-a");
    let path_b = format!("/api/blobs/{pdf_sha}?board=board-b");
    let path_orphan = format!("/api/blobs/{orphan_sha}?board=board-a");

    let ok_res = app
        .guest_get(
            &path_a,
            GuestHeadersBuilder::new("board-a")
                .jti("jti_test_ok")
                .build(),
        )
        .await;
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
    assert_eq!(ok_res.bytes().await.unwrap().as_ref(), pdf_bytes.as_slice());

    for (path, hdr_board) in [
        (&path_b, "board-b"),
        (&path_orphan, "board-a"),
        (&path_b, "board-a"),
    ] {
        assert_eq!(
            app.guest_get_status(path, hdr_board).await,
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        app.client
            .get(app.guest_url(&path_a))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );

    app.state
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
    assert!(blob_disk_path(app.data_dir(), &pdf_sha).unwrap().exists());
    assert_eq!(
        app.guest_get_status(&path_a, "board-a").await,
        StatusCode::FORBIDDEN
    );

    app.state.hub.delete_board(&board_a).await.unwrap();
    assert_eq!(
        app.guest_get_status(&path_a, "board-a").await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn upload_ignores_spoofed_content_type_across_jpeg_webp_and_pdf() {
    let app = TestApp::disk("mime-spoof", DEFAULT_BLOB_GC_GRACE_MS, false).await;

    let cases: &[(&str, &[u8], &str)] = &[
        (
            "text/html",
            &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10],
            "image/jpeg",
        ),
        (
            "application/javascript",
            b"RIFF\x18\x00\x00\x00WEBPVP8 ",
            "image/webp",
        ),
        (
            "image/svg+xml",
            b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n",
            "application/pdf",
        ),
    ];

    for &(spoof_ct, payload, expected_mime) in cases {
        let (status, json) = app.post_blob(payload.to_vec(), Some(spoof_ct)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["mime"], expected_mime);
        let sha = json["sha256"].as_str().unwrap();
        let get_res = app.owner_get(&format!("/api/blobs/{sha}")).await;
        assert_eq!(get_res.status(), StatusCode::OK);
        assert_eq!(
            get_res.headers().get("content-type").unwrap(),
            expected_mime
        );
        assert_eq!(
            get_res.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
    }
}

#[tokio::test]
async fn blob_routes_reject_path_traversal_encoded_slash_and_uppercase_hash() {
    let app = TestApp::disk("path-traversal", DEFAULT_BLOB_GC_GRACE_MS, true).await;
    app.state
        .store
        .ensure_board_row(&BoardId("board-a".to_owned()), 100)
        .unwrap();

    let sha = app.upload_blob(sample_png_bytes()).await;
    let upper_sha = sha.to_ascii_uppercase();

    for bad in ["..%2F..%2Fetc%2Fpasswd", "..%2F", "not-a-sha256"] {
        let owner_status = app.owner_get(&format!("/api/blobs/{bad}")).await.status();
        assert!(
            owner_status == StatusCode::BAD_REQUEST || owner_status == StatusCode::NOT_FOUND,
            "unexpected owner status {owner_status} for {bad}"
        );
        let guest_status = app
            .guest_get_status(&format!("/api/blobs/{bad}?board=board-a"), "board-a")
            .await;
        assert!(
            guest_status == StatusCode::BAD_REQUEST || guest_status == StatusCode::NOT_FOUND,
            "unexpected guest status {guest_status} for {bad}"
        );
    }

    let upper_missing = "A".repeat(64);
    assert_eq!(
        app.owner_get(&format!("/api/blobs/{upper_missing}"))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        app.guest_get_status(
            &format!("/api/blobs/{upper_missing}?board=board-a"),
            "board-a"
        )
        .await,
        StatusCode::FORBIDDEN
    );

    let upper_hit = app.owner_get(&format!("/api/blobs/{upper_sha}")).await;
    assert_eq!(upper_hit.status(), StatusCode::OK);
    assert_eq!(
        upper_hit.bytes().await.unwrap().as_ref(),
        sample_png_bytes().as_slice()
    );
    assert_eq!(
        app.guest_get_status(&format!("/api/blobs/{upper_sha}?board=board-a"), "board-a")
            .await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn owner_get_blob_with_range_header_streams_valid_bytes_cleanly() {
    let app = TestApp::disk("range-header", DEFAULT_BLOB_GC_GRACE_MS, false).await;
    let png = sample_png_bytes();
    let sha = app.upload_blob(png.clone()).await;

    let resp = app
        .client
        .get(app.owner_url(&format!("/api/blobs/{sha}")))
        .header("range", "bytes=0-7")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(resp.bytes().await.unwrap().as_ref(), png.as_slice());
}
