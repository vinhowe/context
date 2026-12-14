mod common;

use canvas_engine::{ActionEffect, ActionId, CanvasEngine, KeyPress, MOD_SHIFT, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BoardId, CardStyle, ClientId, Command, CommentAnchor, NodeId, NodeKind, SemanticRole,
    SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{PushOutcome, SyncServerState};

fn make_engine(id: &str, name: &str) -> CanvasEngine {
    CanvasEngine::with_client(
        BoardId("comments-test".to_owned()),
        ClientId(id.to_owned()),
        name.to_owned(),
        false,
    )
}

fn sync_pair(server: &mut SyncServerState, a: &mut CanvasEngine, b: &mut CanvasEngine) {
    let mut pending: Vec<SyncServerMsg> = Vec::new();
    for msg in a.drain_sync_outbox() {
        if let SyncClientMsg::PushPatch { op_id, patch } = msg {
            match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(m) | PushOutcome::IdempotentAck(m) => pending.push(m),
                PushOutcome::Rejected(m) => {
                    let _ = a.receive_sync_msg(m);
                }
            }
        }
    }
    for msg in b.drain_sync_outbox() {
        if let SyncClientMsg::PushPatch { op_id, patch } = msg {
            match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(m) | PushOutcome::IdempotentAck(m) => pending.push(m),
                PushOutcome::Rejected(m) => {
                    let _ = b.receive_sync_msg(m);
                }
            }
        }
    }
    for msg in pending {
        let _ = a.receive_sync_msg(msg.clone());
        let _ = b.receive_sync_msg(msg);
    }
}

#[test]
fn node_anchored_comment_follows_drag_and_detaches_on_delete() {
    let mut engine = make_engine("alice", "Alice");
    let vp = Vec2::new(1200.0, 800.0);

    // No comments initially -> overlay flag bit 3 (8) must be clear.
    assert_eq!(engine.frame_overlay_flags() & 8, 0);

    let card_id = engine
        .create_styled_card(
            Rect::new(100.0, 100.0, 200.0, 120.0),
            "Design card",
            CardStyle::card(),
        )
        .expect("create card");
    let comment_id_str = engine
        .create_comment_at(Vec2::new(200.0, 160.0), "Check contrast here", 1000)
        .expect("create comment");
    let comment_id = NodeId(comment_id_str);

    // Bit 3 (8) must now be set.
    assert_ne!(engine.frame_overlay_flags() & 8, 0);

    // Comment must be anchored to the card at normalized (0.5, 0.5).
    let thread = engine.comment_thread(&comment_id).expect("thread view");
    assert!((thread.world_x - 200.0).abs() < 1e-6);
    assert!((thread.world_y - 160.0).abs() < 1e-6);
    assert!(matches!(
        thread.anchor,
        canvas_engine::CommentAnchorView::Node { ref node_id, .. } if node_id == &card_id.0
    ));

    // Comment creation must NOT pollute drawing undo stack: only card creation is undoable.
    assert!(engine.undo.can_undo());

    // Translate the card by (+150, +80) -> comment must follow automatically!
    engine
        .dispatch(&Command::TranslateNodes {
            ids: vec![card_id.clone()],
            delta: Vec2::new(150.0, 80.0),
            agent_turn: None,
        })
        .expect("translate card");
    let moved = engine.comment_thread(&comment_id).expect("moved thread");
    assert!((moved.world_x - 350.0).abs() < 1e-6);
    assert!((moved.world_y - 240.0).abs() < 1e-6);

    // Deleting the card must detach the comment cleanly to World at (350, 240), never deleting it.
    engine
        .dispatch(&Command::DeleteNodes {
            ids: vec![card_id],
            agent_turn: None,
        })
        .expect("delete card");
    engine
        .check_invariants()
        .expect("invariants valid after detach");
    let detached = engine.comment_thread(&comment_id).expect("detached thread");
    assert!((detached.world_x - 350.0).abs() < 1e-6);
    assert!((detached.world_y - 240.0).abs() < 1e-6);
    assert!(matches!(
        detached.anchor,
        canvas_engine::CommentAnchorView::World { .. }
    ));

    // Comments are excluded from SelectAll and GPU rect/glyph draw ops.
    let _ = engine.run_action(ActionId::SelectAll, vp);
    assert!(engine.selection.is_empty());
    let frame = engine.prepare_frame(vp);
    assert!(frame.rect_floats.is_empty());
}

#[test]
fn concurrent_replies_reactions_and_resolve_merge_cleanly() {
    let mut server = SyncServerState::new(BoardId("comments-test".to_owned()));
    let mut alice = make_engine("alice", "Alice");
    let mut bob = make_engine("bob", "Bob");
    alice.sync_connected();
    bob.sync_connected();

    let cid_str = alice
        .create_comment_at(Vec2::new(300.0, 220.0), "Root comment", 1_000)
        .expect("root");
    let cid = NodeId(cid_str);
    sync_pair(&mut server, &mut alice, &mut bob);

    let root_msg_id = alice
        .comment_thread(&cid)
        .expect("alice thread")
        .messages
        .first()
        .expect("root msg")
        .id
        .clone();

    // Concurrently: Alice replies + resolves, Bob replies + reacts on root!
    let _ = alice.reply_comment(&cid, "Alice follow-up", 2_000);
    assert!(alice.set_comment_resolved(&cid, true, 2_100));
    let _ = bob.reply_comment(&cid, "Bob concurrent reply", 2_050);
    assert!(bob.toggle_comment_reaction(&cid, &root_msg_id, "👍"));

    sync_pair(&mut server, &mut alice, &mut bob);

    // Both clients and server must converge to the exact same canonical hash with ALL concurrent edits preserved!
    assert_eq!(alice.doc().canonical_hash(), server.doc.canonical_hash());
    assert_eq!(bob.doc().canonical_hash(), server.doc.canonical_hash());
    server.doc.check_invariants().expect("server invariants");

    let final_thread = alice.comment_thread(&cid).expect("merged thread");
    assert!(final_thread.resolved);
    assert_eq!(final_thread.messages.len(), 3);
    assert_eq!(final_thread.messages[1].body, "Alice follow-up");
    assert_eq!(final_thread.messages[2].body, "Bob concurrent reply");
    assert_eq!(final_thread.messages[0].reactions.len(), 1);
    assert_eq!(final_thread.messages[0].reactions[0].emoji, "👍");
    assert_eq!(final_thread.messages[0].reactions[0].count, 1);

    // Deleting a message tombstones it so stale updates cannot resurrect it.
    let alice_reply_id = final_thread.messages[1].id.clone();
    assert!(alice.delete_comment_message(&cid, &alice_reply_id));
    sync_pair(&mut server, &mut alice, &mut bob);
    let after_del = bob.comment_thread(&cid).expect("after delete");
    assert_eq!(after_del.messages.len(), 2);
}

#[test]
fn screen_space_clustering_and_shortcuts_work() {
    let mut engine = make_engine("alice", "Alice");
    let vp = Vec2::new(1200.0, 800.0);

    // Press C -> Comment tool; Shift+C -> toggle visibility.
    let key_c = engine.handle_key_down(
        &KeyPress {
            key: "c",
            code: "KeyC",
            mods: 0,
            now_ms: 10,
        },
        vp,
    );
    assert!(key_c.handled);
    assert_eq!(engine.tool_mode, ToolMode::Comment);

    let c1 = NodeId(
        engine
            .create_comment_at(Vec2::new(400.0, 300.0), "Pin one", 100)
            .expect("c1"),
    );
    let c2 = NodeId(
        engine
            .create_comment_at(Vec2::new(412.0, 308.0), "Pin two", 200)
            .expect("c2"),
    );

    // Within 36px -> clustered into 1 cluster of 2 when none active.
    let clustered = engine.visible_comments(vp, false, None);
    assert_eq!(clustered.open_count, 2);
    assert_eq!(clustered.clusters.len(), 1);
    assert_eq!(clustered.clusters[0].count, 2);

    // When c1 is active, it stays unclustered so its popover remains anchored accurately.
    let with_active = engine.visible_comments(vp, false, Some(&c1));
    assert_eq!(with_active.clusters.len(), 2);

    // Semantic tree projects both comments with SemanticRole::Comment.
    let tree = engine.semantic_tree();
    let comment_sem: Vec<_> = tree
        .reading_order
        .iter()
        .filter(|n| n.role == SemanticRole::Comment)
        .collect();
    assert_eq!(comment_sem.len(), 2);

    // Shift+C hides pins cleanly.
    let shift_c = engine.handle_key_down(
        &KeyPress {
            key: "C",
            code: "KeyC",
            mods: MOD_SHIFT,
            now_ms: 20,
        },
        vp,
    );
    assert!(shift_c.handled);
    assert!(!engine.comments_visible());
    let hidden = engine.visible_comments(vp, false, None);
    assert!(!hidden.comments_visible);
    assert!(hidden.clusters.is_empty());
    assert_eq!(hidden.open_count, 2);

    // Focus comment restores visibility and centers camera.
    assert!(engine.focus_comment(&c2, vp));
    assert!(engine.comments_visible());

    // ToggleCommentsPanel returns ToggleCommentsPanel effect.
    assert_eq!(
        engine.run_action(ActionId::ToggleCommentsPanel, vp),
        ActionEffect::ToggleCommentsPanel
    );
}

#[test]
fn move_comment_anchor_rebinds_to_node_or_world() {
    let mut engine = make_engine("alice", "Alice");
    let card_id = engine
        .create_styled_card(
            Rect::new(400.0, 200.0, 200.0, 120.0),
            "Target",
            CardStyle::card(),
        )
        .expect("card");
    let cid = NodeId(
        engine
            .create_comment_at(Vec2::new(80.0, 80.0), "Floating pin", 100)
            .expect("comment"),
    );

    // Initially world-anchored.
    if let NodeKind::Comment(thread) = &engine.doc().nodes[&cid].kind {
        assert!(matches!(thread.anchor, CommentAnchor::World { .. }));
    }

    // Move onto the card -> binds to card.
    assert!(engine.move_comment_anchor(&cid, Vec2::new(500.0, 260.0)));
    if let NodeKind::Comment(thread) = &engine.doc().nodes[&cid].kind {
        assert!(matches!(
            &thread.anchor,
            CommentAnchor::Node { node_id, .. } if node_id == &card_id
        ));
    }

    // Move back into empty space -> detaches to world.
    assert!(engine.move_comment_anchor(&cid, Vec2::new(50.0, 50.0)));
    if let NodeKind::Comment(thread) = &engine.doc().nodes[&cid].kind {
        assert!(matches!(thread.anchor, CommentAnchor::World { .. }));
    }
}
