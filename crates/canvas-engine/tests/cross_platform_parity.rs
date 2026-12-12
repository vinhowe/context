#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT,
    DoubleClickOutcome, GLYPH_FLOATS_PER_INSTANCE, IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED,
    IMAGE_FLOATS_PER_QUAD, INK_FLOATS_PER_SEGMENT, MOD_PRIMARY, RECT_FLOATS_PER_INSTANCE,
    SLUG_FLOATS_PER_CURVE, WidgetCreateSpec,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{ClientId, ClientKind, PeerPresence, SyncServerMsg};
use canvas_sync::{TextCrdt, Utf16Splice};
use common::{TestBoard, TestPair, VP};
use std::collections::BTreeSet;

fn web_ipad_pair(board: &str) -> TestPair {
    TestPair::with_kinds(
        board,
        ("web-1", "Web", ClientKind::Web),
        ("ipad-1", "iPad", ClientKind::Ipad),
    )
}

#[test]
fn web_and_ipad_engines_converge_over_sync_and_canv1_binary_hydration() {
    let mut pair = web_ipad_pair("parity-sync");

    let card_id = pair
        .a
        .add_card(Rect::new(40.0, 60.0, 240.0, 120.0), "Shared note");
    let widget_id = pair
        .a
        .create_widget(
            Rect::new(340.0, 60.0, 280.0, 180.0),
            WidgetCreateSpec {
                bundle_id: "ai.timer".to_owned(),
                title: Some("Timer".to_owned()),
                html: Some("<div>25:00</div>".to_owned()),
                state_json: r#"{"sec":1500}"#.to_owned(),
                summary: Some("25m".to_owned()),
            },
        )
        .unwrap();
    let frame_id = pair.a.add_widget(
        Rect::new(660.0, 60.0, 320.0, 200.0),
        "app.frame",
        r#"{"url":"http://localhost:5175"}"#,
    );
    pair.sync_both();

    assert_eq!(pair.a.doc().nodes, pair.b.doc().nodes);
    assert_eq!(pair.b.sync.text.get_text(&card_id.0), "Shared note");
    assert!(pair.b.doc().nodes.contains_key(&widget_id));
    assert!(pair.b.doc().nodes.contains_key(&frame_id));

    // Export CANV1 binary snapshot from iPad and hydrate a fresh 3rd engine identically.
    let bin = pair.b.export_snapshot_bin().unwrap();
    let mut hydrated = TestBoard::new("parity-sync");
    assert!(hydrated.receive_snapshot_bin(&bin).unwrap());
    assert_eq!(hydrated.last_seen_seq(), pair.b.last_seen_seq());
    assert_eq!(hydrated.doc().nodes, pair.b.doc().nodes);
    assert_eq!(hydrated.sync.text.get_text(&card_id.0), "Shared note");

    // Corrupt CANV1 bytes must fail cleanly without mutating hydrated board state.
    let before_seq = hydrated.last_seen_seq();
    let before_nodes = hydrated.doc().nodes.clone();
    assert!(
        hydrated
            .receive_snapshot_bin(b"CANV\x01\x00\x00\x00\x00")
            .is_err()
    );
    assert_eq!(hydrated.last_seen_seq(), before_seq);
    assert_eq!(hydrated.doc().nodes, before_nodes);
}

#[test]
fn remote_surrogate_pair_text_edit_preserves_caret_and_remote_delete_closes_edit_session() {
    let mut pair = web_ipad_pair("parity-edit");

    let card_id = pair.a.add_card(Rect::new(80.0, 80.0, 240.0, 120.0), "🚀hi");
    pair.sync_both();

    // Web opens editing with caret right after "🚀" (UTF-16 index 2).
    assert!(pair.a.begin_editing_node(&card_id).is_some());
    assert!(pair.a.apply_text_splice(
        &card_id,
        &Utf16Splice {
            utf16_start: 2,
            utf16_delete_len: 0,
            insert_text: String::new(),
        },
        2,
    ));

    // iPad prepends "🎉" (U+1F389, 2 UTF-16 code units) and syncs to Web.
    assert!(pair.b.apply_text_splice(
        &card_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "🎉".to_owned(),
        },
        2,
    ));
    pair.sync_both();

    let session = pair.a.active_edit_session().unwrap();
    assert_eq!(session.text, "🎉🚀hi");
    assert_eq!(session.caret_utf16, 4);

    // iPad deletes the card while Web is editing; Web's active edit session must close cleanly.
    let _ = pair.b.selection.insert(card_id);
    let _ = pair.b.press_key("Backspace", "Backspace", 0, 100, VP);
    pair.sync_both();

    assert!(pair.a.active_edit_session().is_none());
    assert!(pair.a.doc().nodes.is_empty());
}

#[test]
fn gpu_abi_strides_and_flag_bits_are_frozen() {
    assert_eq!(
        (
            RECT_FLOATS_PER_INSTANCE,
            INK_FLOATS_PER_SEGMENT,
            GLYPH_FLOATS_PER_INSTANCE,
            SLUG_FLOATS_PER_CURVE,
            IMAGE_FLOATS_PER_QUAD,
            DRAW_OP_FLOATS,
            IMAGE_FLAG_LOCKED,
            IMAGE_FLAG_BORDER,
        ),
        (12, 12, 16, 8, 16, 8, 4, 8),
    );
    assert_eq!(
        [
            DRAW_OP_RECT.to_bits(),
            DRAW_OP_INK.to_bits(),
            DRAW_OP_GLYPH.to_bits(),
            DRAW_OP_IMAGE.to_bits(),
        ],
        [
            0.0_f32.to_bits(),
            1.0_f32.to_bits(),
            2.0_f32.to_bits(),
            3.0_f32.to_bits(),
        ],
    );
}

fn assert_widget_and_semantic_wire_json(eng: &CanvasEngine, vp: Vec2) {
    let widgets_json = serde_json::to_value(eng.visible_widgets(vp)).unwrap();
    let w0 = widgets_json.as_array().unwrap().first().unwrap();
    for key in [
        "node_id",
        "bundle_id",
        "state_json",
        "screen_x",
        "screen_y",
        "screen_width",
        "screen_height",
        "rotation_rad",
        "zoom",
        "is_selected",
        "is_interacting",
        "has_snapshot",
    ] {
        assert!(w0.get(key).is_some(), "VisibleWidget missing key {key}");
    }

    let sem_json = serde_json::to_value(eng.semantic_tree()).unwrap();
    let reading = sem_json.get("reading_order").unwrap().as_array().unwrap();
    assert!(reading.len() >= 2);
    assert!(reading.iter().all(|n| {
        n.get("children")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|arr| arr.iter().all(serde_json::Value::is_string))
    }));
}

#[test]
fn wire_json_contracts_match_web_and_ipad_decoders() {
    let mut board = TestBoard::new("parity-wire");
    let card_id = board.add_card(Rect::new(40.0, 40.0, 220.0, 120.0), "Contract");
    let wid = board
        .create_widget(
            Rect::new(320.0, 100.0, 280.0, 180.0),
            WidgetCreateSpec {
                bundle_id: "ai.widget".to_owned(),
                title: Some("Title".to_owned()),
                html: Some("<div>ok</div>".to_owned()),
                state_json: r#"{"ok":true}"#.to_owned(),
                summary: None,
            },
        )
        .unwrap();
    let _ = board.selection.insert(wid.clone());
    let _ = board.prepare_frame(VP);
    assert_widget_and_semantic_wire_json(&board, VP);

    let overlay_json = serde_json::to_value(board.selection_overlay()).unwrap();
    assert_eq!(
        overlay_json["selected_ids"][0].as_str(),
        Some(wid.0.as_str())
    );
    assert!(overlay_json["context_actions"].is_array());

    let mut peer = PeerPresence::resting(
        ClientId("ipad-peer".to_owned()),
        "iPad".to_owned(),
        ClientKind::Ipad,
        180.0,
    );
    peer.cursor = Some(Vec2::new(100.0, 100.0));
    peer.selected = vec![card_id.clone()];
    peer.focused = Some(card_id);
    let _ = board.receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![peer] });
    let peers_json = serde_json::to_value(board.remote_peers_screen()).unwrap();
    let p0 = peers_json.as_array().unwrap().first().unwrap();
    assert_eq!(p0["client_kind"].as_str(), Some("ipad"));
    assert!(p0["selected_ids"].is_array());

    let dc = board.resolve_double_click_at(Vec2::new(400.0, 180.0));
    assert_eq!(
        dc,
        DoubleClickOutcome::ActivateWidget {
            node_id: wid.0.clone()
        }
    );
    let dc_json = serde_json::to_value(&dc).unwrap();
    assert_eq!(dc_json["kind"].as_str(), Some("activate_widget"));
    assert_eq!(dc_json["node_id"].as_str(), Some(wid.0.as_str()));
}

#[test]
fn keymap_apple_vs_non_apple_shortcuts_space_pan_and_read_only_parity() {
    let mut board = TestBoard::new("parity-keys");

    let apple_ids: BTreeSet<String> = board
        .search_actions("", true)
        .into_iter()
        .map(|a| a.id)
        .collect();
    let non_apple_ids: BTreeSet<String> = board
        .search_actions("", false)
        .into_iter()
        .map(|a| a.id)
        .collect();
    assert_eq!(apple_ids, non_apple_ids);
    assert!(apple_ids.contains("edit.undo"));
    assert!(apple_ids.contains("edit.redo"));
    assert!(apple_ids.contains("ui.command_palette"));

    // Mod+K, Mod+/, and Mod+\ resolve consistently.
    assert_eq!(
        board.press_key("k", "KeyK", MOD_PRIMARY, 10, VP).effect,
        "open_palette"
    );
    assert_eq!(
        board.press_key("/", "Slash", MOD_PRIMARY, 20, VP).effect,
        "open_palette"
    );
    assert_eq!(
        board
            .press_key("\\", "Backslash", MOD_PRIMARY, 30, VP)
            .effect,
        "toggle_ui"
    );

    // Spring-loaded Space pan activates on down and releases on up.
    assert_eq!(
        board.press_key(" ", "Space", 0, 40, VP).space_pan,
        Some(true)
    );
    assert_eq!(board.handle_key_up("Space", 140).space_pan, Some(false));

    // Read-only mode blocks double-click activation/editing.
    let _ = board.add_card(Rect::new(40.0, 40.0, 200.0, 100.0), "ReadOnly");
    board.set_read_only(true);
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(100.0, 80.0)),
        DoubleClickOutcome::None
    );
}
