use canvas_engine::{
    CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT,
    DoubleClickOutcome, GLYPH_FLOATS_PER_INSTANCE, IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED,
    IMAGE_FLOATS_PER_QUAD, INK_FLOATS_PER_SEGMENT, KeyPress, MOD_PRIMARY, RECT_FLOATS_PER_INSTANCE,
    SLUG_FLOATS_PER_CURVE, WidgetCreateSpec,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, ClientId, ClientKind, PeerPresence, SyncClientMsg, SyncServerMsg};
use canvas_sync::{PushOutcome, SyncServerState, TextCrdt, Utf16Splice};
use std::collections::BTreeSet;

fn make_peer_engine(board: &str, id: &str, name: &str, kind: ClientKind) -> CanvasEngine {
    let mut eng = CanvasEngine::new(BoardId(board.to_owned()));
    eng.set_client_identity(ClientId(id.to_owned()), name.to_owned(), kind);
    eng.sync_connected();
    eng
}

fn deliver_outbox(server: &mut SyncServerState, engines: &mut [CanvasEngine], sender_idx: usize) {
    let Some(sender) = engines.get_mut(sender_idx) else {
        return;
    };
    let cid = sender.sync.client_id.clone();
    let msgs = sender.drain_sync_outbox();
    for msg in msgs {
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                for reply in server.handle_hello(last_seen_seq) {
                    if let Some(e) = engines.get_mut(sender_idx) {
                        let _ = e.receive_sync_msg(reply);
                    }
                }
            }
            SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(b) => {
                    for eng in engines.iter_mut() {
                        let _ = eng.receive_sync_msg(b.clone());
                    }
                }
                PushOutcome::IdempotentAck(r) | PushOutcome::Rejected(r) => {
                    if let Some(e) = engines.get_mut(sender_idx) {
                        let _ = e.receive_sync_msg(r);
                    }
                }
            },
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if let Ok(Some(b)) = server.handle_text_update(cid.clone(), update_b64, agent_turn)
                {
                    for eng in engines.iter_mut() {
                        let _ = eng.receive_sync_msg(b.clone());
                    }
                }
            }
            SyncClientMsg::Presence { .. } => {}
        }
    }
}

fn sync_pair(server: &mut SyncServerState, engines: &mut [CanvasEngine; 2]) {
    for _ in 0..3 {
        deliver_outbox(server, engines, 0);
        deliver_outbox(server, engines, 1);
    }
}

#[test]
fn web_and_ipad_engines_converge_over_sync_and_canv1_binary_hydration() {
    let mut server = SyncServerState::new(BoardId("parity-sync".to_owned()));
    let mut engines = [
        make_peer_engine("parity-sync", "web-1", "Web", ClientKind::Web),
        make_peer_engine("parity-sync", "ipad-1", "iPad", ClientKind::Ipad),
    ];
    sync_pair(&mut server, &mut engines);

    let card_id = engines[0]
        .create_card(Rect::new(40.0, 60.0, 240.0, 120.0), "Shared note")
        .unwrap();
    let widget_id = engines[0]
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
    let frame_id = engines[0]
        .create_widget(
            Rect::new(660.0, 60.0, 320.0, 200.0),
            WidgetCreateSpec {
                bundle_id: "app.frame".to_owned(),
                title: Some("App".to_owned()),
                html: None,
                state_json: r#"{"url":"http://localhost:5175"}"#.to_owned(),
                summary: None,
            },
        )
        .unwrap();
    sync_pair(&mut server, &mut engines);

    assert_eq!(engines[0].doc().nodes, engines[1].doc().nodes);
    assert_eq!(engines[1].sync.text.get_text(&card_id.0), "Shared note");
    assert!(engines[1].doc().nodes.contains_key(&widget_id));
    assert!(engines[1].doc().nodes.contains_key(&frame_id));

    // Export CANV1 binary snapshot from iPad and hydrate a fresh 3rd engine identically.
    let bin = engines[1].export_snapshot_bin().unwrap();
    let mut hydrated = CanvasEngine::new(BoardId("parity-sync".to_owned()));
    assert!(hydrated.receive_snapshot_bin(&bin).unwrap());
    assert_eq!(hydrated.last_seen_seq(), engines[1].last_seen_seq());
    assert_eq!(hydrated.doc().nodes, engines[1].doc().nodes);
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
    let mut server = SyncServerState::new(BoardId("parity-edit".to_owned()));
    let mut engines = [
        make_peer_engine("parity-edit", "web-1", "Web", ClientKind::Web),
        make_peer_engine("parity-edit", "ipad-1", "iPad", ClientKind::Ipad),
    ];
    sync_pair(&mut server, &mut engines);

    let card_id = engines[0]
        .create_card(Rect::new(80.0, 80.0, 240.0, 120.0), "🚀hi")
        .unwrap();
    sync_pair(&mut server, &mut engines);

    // Web opens editing with caret right after "🚀" (UTF-16 index 2).
    assert!(engines[0].begin_editing_node(&card_id).is_some());
    assert!(engines[0].apply_text_splice(
        &card_id,
        &Utf16Splice {
            utf16_start: 2,
            utf16_delete_len: 0,
            insert_text: String::new(),
        },
        2,
    ));

    // iPad prepends "🎉" (U+1F389, 2 UTF-16 code units) and syncs to Web.
    assert!(engines[1].apply_text_splice(
        &card_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "🎉".to_owned(),
        },
        2,
    ));
    sync_pair(&mut server, &mut engines);

    let session = engines[0].active_edit_session().unwrap();
    assert_eq!(session.text, "🎉🚀hi");
    assert_eq!(session.caret_utf16, 4);

    // iPad deletes the card while Web is editing; Web's active edit session must close cleanly.
    let _ = engines[1].selection.insert(card_id);
    let _ = engines[1].handle_key_down(
        &KeyPress {
            key: "Backspace",
            code: "Backspace",
            mods: 0,
            now_ms: 100,
        },
        Vec2::new(1280.0, 800.0),
    );
    sync_pair(&mut server, &mut engines);

    assert!(engines[0].active_edit_session().is_none());
    assert!(engines[0].doc().nodes.is_empty());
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

#[expect(clippy::unwrap_used, reason = "integration test contract assertion")]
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
    let mut eng = CanvasEngine::new(BoardId("parity-wire".to_owned()));
    let vp = Vec2::new(1280.0, 800.0);
    let card_id = eng
        .create_card(Rect::new(40.0, 40.0, 220.0, 120.0), "Contract")
        .unwrap();
    let wid = eng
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
    let _ = eng.selection.insert(wid.clone());
    let _ = eng.prepare_frame(vp);
    assert_widget_and_semantic_wire_json(&eng, vp);

    let overlay_json = serde_json::to_value(eng.selection_overlay()).unwrap();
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
    let _ = eng.receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![peer] });
    let peers_json = serde_json::to_value(eng.remote_peers_screen()).unwrap();
    let p0 = peers_json.as_array().unwrap().first().unwrap();
    assert_eq!(p0["client_kind"].as_str(), Some("ipad"));
    assert!(p0["selected_ids"].is_array());

    let dc = eng.resolve_double_click_at(Vec2::new(400.0, 180.0));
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
    let mut eng = CanvasEngine::new(BoardId("parity-keys".to_owned()));
    let vp = Vec2::new(1280.0, 800.0);

    let apple_ids: BTreeSet<String> = eng
        .search_actions("", true)
        .into_iter()
        .map(|a| a.id)
        .collect();
    let non_apple_ids: BTreeSet<String> = eng
        .search_actions("", false)
        .into_iter()
        .map(|a| a.id)
        .collect();
    assert_eq!(apple_ids, non_apple_ids);
    assert!(apple_ids.contains("edit.undo"));
    assert!(apple_ids.contains("edit.redo"));
    assert!(apple_ids.contains("ui.command_palette"));

    // Mod+K, Mod+/, and Mod+\ resolve consistently.
    let pal_k = eng.handle_key_down(
        &KeyPress {
            key: "k",
            code: "KeyK",
            mods: MOD_PRIMARY,
            now_ms: 10,
        },
        vp,
    );
    assert_eq!(pal_k.effect, "open_palette");

    let pal_slash = eng.handle_key_down(
        &KeyPress {
            key: "/",
            code: "Slash",
            mods: MOD_PRIMARY,
            now_ms: 20,
        },
        vp,
    );
    assert_eq!(pal_slash.effect, "open_palette");

    let ui_toggle = eng.handle_key_down(
        &KeyPress {
            key: "\\",
            code: "Backslash",
            mods: MOD_PRIMARY,
            now_ms: 30,
        },
        vp,
    );
    assert_eq!(ui_toggle.effect, "toggle_ui");

    // Spring-loaded Space pan activates on down and releases on up.
    let sp_down = eng.handle_key_down(
        &KeyPress {
            key: " ",
            code: "Space",
            mods: 0,
            now_ms: 40,
        },
        vp,
    );
    assert_eq!(sp_down.space_pan, Some(true));
    let sp_up = eng.handle_key_up("Space", 140);
    assert_eq!(sp_up.space_pan, Some(false));

    // Read-only mode blocks double-click activation/editing.
    let _ = eng
        .create_card(Rect::new(40.0, 40.0, 200.0, 100.0), "ReadOnly")
        .unwrap();
    eng.set_read_only(true);
    assert_eq!(
        eng.resolve_double_click_at(Vec2::new(100.0, 80.0)),
        DoubleClickOutcome::None
    );
}
