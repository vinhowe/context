use canvas_client::{
    clamp_media_world_size, clamp_pdf_page_size, detect_media_mime, parse_pdf_page_range,
    parse_tags_input, static_call_json,
};

#[test]
fn detect_media_mime_handles_all_supported_formats() {
    assert_eq!(
        detect_media_mime(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0]),
        Some("image/png")
    );
    assert_eq!(
        detect_media_mime(&[0xFF, 0xD8, 0xFF, 0xE0]),
        Some("image/jpeg")
    );
    assert_eq!(
        detect_media_mime(b"RIFF\x00\x00\x00\x00WEBP"),
        Some("image/webp")
    );
    assert_eq!(detect_media_mime(b"%PDF-1.7"), Some("application/pdf"));
    assert_eq!(
        detect_media_mime(b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00avif"),
        Some("image/avif")
    );
    assert_eq!(detect_media_mime(b"not-a-media-file"), None);
}

#[test]
fn pdf_page_range_and_sizing_match_web_and_ipad_contract() {
    assert_eq!(parse_pdf_page_range("all", 3), Some(vec![0, 1, 2]));
    assert_eq!(
        parse_pdf_page_range(" 4 - 6 , 2 , 3-4 ", 8),
        Some(vec![1, 2, 3, 4, 5])
    );
    assert_eq!(parse_pdf_page_range("0-2", 5), None);
    assert_eq!(parse_pdf_page_range("1-6", 5), None);
    assert_eq!(parse_pdf_page_range("1", 0), None);

    let big = clamp_media_world_size(1280.0, 720.0);
    assert!((big.width - 640.0).abs() < 1e-6);
    assert!((big.height - 360.0).abs() < 1e-6);

    let tiny = clamp_media_world_size(12.0, 8.0);
    assert!((tiny.width - 36.0).abs() < 1e-6);
    assert!((tiny.height - 24.0).abs() < 1e-6);

    let pdf_default = clamp_pdf_page_size(1000.0, -50.0);
    assert!((pdf_default.width - 459.0).abs() < 1e-6);
    assert!((pdf_default.height - 594.0).abs() < 1e-6);
}

#[test]
fn board_switcher_treats_orphaned_folder_boards_as_unfiled_and_dedups_tags() {
    assert_eq!(
        parse_tags_input(" design, dev, design , , roadmap "),
        vec!["design", "dev", "roadmap"]
    );
    let req = r#"{
      "boards": [
        {"id":"b1","title":"Active","parent_folder_id":"f1","tags":["ux"],"archived":false},
        {"id":"b2","title":"Orphan","parent_folder_id":"deleted-folder","tags":[],"archived":false},
        {"id":"b3","title":"Archived Unfiled","parent_folder_id":null,"tags":[],"archived":true},
        {"id":"b4","title":"Archived Work","parent_folder_id":"f1","tags":[],"archived":true}
      ],
      "folders": [{"id":"f1","name":"Work","parent_folder_id":null}],
      "query": "",
      "folderFilter": {"kind":"unfiled"}
    }"#;
    let out = static_call_json(
        &serde_json::json!({"op":"query_board_switcher","request_json":req}).to_string(),
    );
    let parsed: serde_json::Value = serde_json::from_str(&out).expect("valid switcher json");
    let active_ids: Vec<&str> = parsed["filtered"]
        .as_array()
        .expect("filtered array")
        .iter()
        .filter_map(|v| v["id"].as_str())
        .collect();
    let archived_ids: Vec<&str> = parsed["archivedBoards"]
        .as_array()
        .expect("archivedBoards array")
        .iter()
        .filter_map(|v| v["id"].as_str())
        .collect();
    assert_eq!(active_ids, vec!["b2"]);
    assert_eq!(archived_ids, vec!["b3"]);

    let fallback = static_call_json(
        &serde_json::json!({
            "op": "pick_fallback_board",
            "boards_json": r#"[{"id":"b1","title":"A","parent_folder_id":null,"tags":[],"archived":false},{"id":"b2","title":"B","parent_folder_id":null,"tags":[],"archived":false}]"#,
            "deleted_id": "b1"
        })
        .to_string(),
    );
    assert!(fallback.contains(r#""id":"b2""#));
}
