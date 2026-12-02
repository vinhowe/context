use super::schema::init_schema;
use super::*;
use canvas_math::{Oklch, Rect};
use canvas_schema::{
    BoardId, CardStyle, ClientId, Command, FolderId, MediaSource, Node, NodeId, NodeKind, OpId,
};
use canvas_sync::{SyncServerState, Utf16Splice};
use rusqlite::{Connection, params};
use std::sync::Mutex;

fn make_card(id: &str, text_key: &str) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
        rotation_rad: 0.0,
        z_order: "a0".to_owned(),
        kind: NodeKind::Card {
            text_key: text_key.to_owned(),
            fill: Oklch::new(0.95, 0.01, 0.0, 1.0),
            style: CardStyle::default(),
        },
        extra: std::collections::BTreeMap::new(),
    }
}

fn make_section(id: &str, title: &str) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 400.0, 400.0),
        rotation_rad: 0.0,
        z_order: "a0".to_owned(),
        kind: NodeKind::Section {
            title: title.to_owned(),
            fill: Oklch::new(0.9, 0.02, 200.0, 0.5),
        },
        extra: std::collections::BTreeMap::new(),
    }
}

#[test]
fn stale_dev_schema_is_reset_cleanly_on_init() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE boards (
            board_id TEXT PRIMARY KEY,
            server_seq INTEGER NOT NULL,
            nodes_json TEXT NOT NULL,
            text_snapshot BLOB
        );
        INSERT INTO boards (board_id, server_seq, nodes_json) VALUES ('old', 1, '[]');",
    )
    .unwrap();

    init_schema(&conn).unwrap();
    let store = BoardStore {
        conn: Mutex::new(conn),
    };
    assert!(
        store
            .list_persisted_boards(&BoardListFilter::default())
            .is_empty()
    );
    store
        .ensure_default_board(&BoardId("home".to_owned()), "Home", 100)
        .unwrap();
    let boards = store.list_persisted_boards(&BoardListFilter::default());
    assert_eq!(boards.len(), 1);
    assert_eq!(boards[0].id, "home");
    assert_eq!(boards[0].title, "Home");
}

#[test]
fn default_board_seeding_only_triggers_when_empty() {
    let store = BoardStore::open_in_memory().unwrap();
    store
        .ensure_default_board(&BoardId("home".to_owned()), "Home", 100)
        .unwrap();
    assert!(store.board_exists(&BoardId("home".to_owned())));

    store
        .create_board(
            &CreateBoardInput {
                board_id: BoardId("second".to_owned()),
                title: "Second".to_owned(),
                parent_folder_id: None,
                tags: vec![],
            },
            200,
        )
        .unwrap();
    assert!(store.delete_board(&BoardId("home".to_owned())).unwrap());
    store
        .ensure_default_board(&BoardId("home".to_owned()), "Home", 300)
        .unwrap();
    assert!(!store.board_exists(&BoardId("home".to_owned())));
}

fn seed_folder(store: &BoardStore, id: &str, name: &str, parent: Option<&str>) -> FolderSummary {
    store
        .create_folder(
            &CreateFolderInput {
                folder_id: FolderId(id.to_owned()),
                name: name.to_owned(),
                parent_folder_id: parent.map(|p| FolderId(p.to_owned())),
                sort_order: 0,
            },
            100,
        )
        .unwrap()
}

fn seed_board(store: &BoardStore, id: &str, title: &str, parent: Option<&str>, tags: Vec<&str>) {
    store
        .create_board(
            &CreateBoardInput {
                board_id: BoardId(id.to_owned()),
                title: title.to_owned(),
                parent_folder_id: parent.map(|p| FolderId(p.to_owned())),
                tags: tags.into_iter().map(str::to_owned).collect(),
            },
            100,
        )
        .unwrap();
}

#[test]
fn folder_crud_cycle_rejection_and_delete_reparenting() {
    let store = BoardStore::open_in_memory().unwrap();
    let root_f = seed_folder(&store, "f_root", "Work", None);
    let child_f = seed_folder(&store, "f_child", "Q4", Some("f_root"));
    assert_eq!(
        child_f.parent_folder_id,
        Some(FolderId("f_root".to_owned()))
    );

    let self_cycle = store.update_folder_meta(
        &root_f.id,
        &FolderMetaPatch {
            parent_folder_id: FolderRefPatch::Set(root_f.id.clone()),
            ..Default::default()
        },
        120,
    );
    assert!(matches!(self_cycle, Err(StoreError::Invalid(_))));
    let deep_cycle = store.update_folder_meta(
        &root_f.id,
        &FolderMetaPatch {
            parent_folder_id: FolderRefPatch::Set(child_f.id.clone()),
            ..Default::default()
        },
        120,
    );
    assert!(matches!(deep_cycle, Err(StoreError::Invalid(_))));

    let grandchild_f = seed_folder(&store, "f_grand", "Nested", Some("f_child"));
    seed_board(&store, "b1", "Plan", Some("f_child"), vec![]);

    assert!(store.delete_folder(&child_f.id, 140).unwrap());
    let b1 = store
        .get_board_summary(&BoardId("b1".to_owned()))
        .unwrap()
        .unwrap();
    assert_eq!(b1.parent_folder_id, Some(FolderId("f_root".to_owned())));
    let folders = store.list_folders();
    let gf = folders.iter().find(|f| f.id == grandchild_f.id).unwrap();
    assert_eq!(gf.parent_folder_id, Some(FolderId("f_root".to_owned())));

    assert!(store.delete_folder(&root_f.id, 150).unwrap());
    let b1_root = store
        .get_board_summary(&BoardId("b1".to_owned()))
        .unwrap()
        .unwrap();
    assert_eq!(b1_root.parent_folder_id, None);
}

#[test]
fn board_crud_move_tags_and_archive_filtering() {
    let store = BoardStore::open_in_memory().unwrap();
    seed_folder(&store, "f1", "Design", None);
    let created = store
        .create_board(
            &CreateBoardInput {
                board_id: BoardId("b_one".to_owned()),
                title: "Initial".to_owned(),
                parent_folder_id: Some(FolderId("f1".to_owned())),
                tags: vec!["ux".to_owned(), "ux".to_owned(), " specs ".to_owned()],
            },
            110,
        )
        .unwrap();
    assert_eq!(created.tags, vec!["ux", "specs"]);

    let updated = store
        .update_board_meta(
            &BoardId("b_one".to_owned()),
            &BoardMetaPatch {
                title: Some("Renamed".to_owned()),
                parent_folder_id: FolderRefPatch::Clear,
                tags: Some(vec!["arch".to_owned()]),
                archived: Some(true),
            },
            120,
        )
        .unwrap()
        .unwrap();
    assert_eq!(updated.title, "Renamed");
    assert_eq!(updated.parent_folder_id, None);
    assert_eq!(updated.tags, vec!["arch"]);
    assert!(updated.archived);

    assert!(
        store
            .list_persisted_boards(&BoardListFilter::default())
            .is_empty()
    );
    let with_archived = store.list_persisted_boards(&BoardListFilter {
        include_archived: true,
        ..Default::default()
    });
    assert_eq!(with_archived.len(), 1);
}

#[test]
fn fts5_commit_snapshot_reindex_ranking_and_sanitization() {
    let store = BoardStore::open_in_memory().unwrap();
    seed_board(&store, "b_title", "Quantum Mechanics", None, vec![]);
    seed_board(&store, "b_tag", "Notes", None, vec!["quantum"]);
    seed_board(&store, "b_body", "Scratchpad", None, vec!["misc"]);

    let mut state = SyncServerState::new(BoardId("b_body".to_owned()));
    let cmd = Command::CreateNode {
        node: make_card("c1", "k1"),
        agent_turn: None,
    };
    let patch = canvas_engine::resolve_command(&state.doc, &cmd).unwrap();
    let outcome = state.handle_push(
        OpId {
            client: ClientId("c".to_owned()),
            seq: 1,
        },
        patch,
    );
    assert!(matches!(outcome, canvas_sync::PushOutcome::Broadcast(_)));
    let last = state.op_log().last().unwrap().clone();
    store.persist_commit(&state, &last).unwrap();

    let _ = state.apply_agent_text_splice(
        "k1",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Quantum tunneling derivation".to_owned(),
        },
        None,
    );
    store.persist_text_snapshot(&state).unwrap();

    let meta = store
        .get_board_summary(&BoardId("b_body".to_owned()))
        .unwrap()
        .unwrap();
    assert_eq!(meta.title, "Scratchpad");
    assert_eq!(meta.tags, vec!["misc"]);

    let hits = store
        .search_boards("quantum", false, &FolderFilter::All, 10)
        .unwrap();
    let ids: Vec<&str> = hits.iter().map(|h| h.board_id.as_str()).collect();
    assert_eq!(ids, vec!["b_title", "b_tag", "b_body"]);

    for q in ["C++", "\"unclosed", "AND OR NOT", "$E=mc^2$", "---", "   "] {
        assert!(
            store
                .search_boards(q, false, &FolderFilter::All, 10)
                .is_ok()
        );
    }
    assert!(
        store
            .search_boards("---", false, &FolderFilter::All, 10)
            .unwrap()
            .is_empty()
    );

    store
        .update_board_meta(
            &BoardId("b_body".to_owned()),
            &BoardMetaPatch {
                archived: Some(true),
                ..Default::default()
            },
            200,
        )
        .unwrap();
    assert!(
        store
            .search_boards("tunneling", false, &FolderFilter::All, 10)
            .unwrap()
            .is_empty()
    );
    let all_hits = store
        .search_boards("tunneling", true, &FolderFilter::All, 10)
        .unwrap();
    assert_eq!(all_hits.len(), 1);
    assert_eq!(all_hits[0].board_id, "b_body");
}

#[test]
fn semantic_extraction_skips_placeholders_and_indexes_sections() {
    let store = BoardStore::open_in_memory().unwrap();
    seed_board(&store, "b_sec", "Architecture", None, vec![]);

    let mut state = SyncServerState::new(BoardId("b_sec".to_owned()));
    for (idx, node) in [
        make_card("empty-card", "unused"),
        make_section("empty-sec", "   "),
        make_section("real-sec", "Distributed Sync"),
    ]
    .into_iter()
    .enumerate()
    {
        let patch = canvas_engine::resolve_command(
            &state.doc,
            &Command::CreateNode {
                node,
                agent_turn: None,
            },
        )
        .unwrap();
        let _ = state.handle_push(
            OpId {
                client: ClientId("c".to_owned()),
                seq: u64::try_from(idx + 1).unwrap(),
            },
            patch,
        );
    }
    store.reindex_board_fts(&state).unwrap();

    assert!(
        store
            .search_boards("Empty card", false, &FolderFilter::All, 10)
            .unwrap()
            .is_empty()
    );
    assert!(
        store
            .search_boards("Untitled", false, &FolderFilter::All, 10)
            .unwrap()
            .is_empty()
    );
    let hits = store
        .search_boards("Distributed", false, &FolderFilter::All, 10)
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].board_id, "b_sec");
}

#[test]
fn persist_commit_and_text_snapshot_never_resurrect_deleted_board() {
    let store = BoardStore::open_in_memory().unwrap();
    let board_id = BoardId("b_tombstone".to_owned());
    seed_board(&store, &board_id.0, "Ephemeral", None, vec![]);

    let mut state = SyncServerState::new(board_id.clone());
    let patch = canvas_engine::resolve_command(
        &state.doc,
        &Command::CreateNode {
            node: make_card("c1", "k1"),
            agent_turn: None,
        },
    )
    .unwrap();
    let _ = state.handle_push(
        OpId {
            client: ClientId("c".to_owned()),
            seq: 1,
        },
        patch,
    );
    let entry = state.op_log().last().unwrap().clone();
    let _ = state.apply_agent_text_splice(
        "k1",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Secret deleted note".to_owned(),
        },
        None,
    );

    assert!(store.delete_board(&board_id).unwrap());
    assert!(store.is_board_deleted(&board_id));

    store.persist_commit(&state, &entry).unwrap();
    store.persist_text_snapshot(&state).unwrap();

    assert!(!store.board_exists(&board_id));
    assert!(
        store
            .list_persisted_boards(&BoardListFilter {
                include_archived: true,
                ..Default::default()
            })
            .is_empty()
    );
    assert!(
        store
            .search_boards("Secret", true, &FolderFilter::All, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn schema_init_backfills_board_blobs_for_existing_media_nodes() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    init_schema(&conn).unwrap();

    let sha = "b".repeat(64);
    let media_node = Node {
        id: NodeId("media-1".to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 320.0, 240.0),
        rotation_rad: 0.0,
        z_order: "a0".to_owned(),
        kind: NodeKind::Media {
            source: MediaSource::PdfPage {
                blob: canvas_schema::BlobHash(sha.clone()),
                page_index: 0,
            },
            is_locked: false,
        },
        extra: std::collections::BTreeMap::new(),
    };
    let nodes_json = serde_json::to_string(&vec![media_node]).unwrap();
    conn.execute(
        "INSERT INTO boards (board_id, title, created_at_ms, updated_at_ms, server_seq, nodes_json)
         VALUES ('legacy-board', 'Legacy', 100, 100, 1, ?1)",
        params![nodes_json],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO blobs (sha256, mime, byte_len, created_at_ms, unreferenced_since_ms)
         VALUES (?1, 'application/pdf', 1024, 100, 100)",
        params![&sha],
    )
    .unwrap();

    init_schema(&conn).unwrap();
    let store = BoardStore {
        conn: Mutex::new(conn),
    };
    assert!(store.board_references_blob("legacy-board", &sha).unwrap());
    assert_eq!(
        store.get_blob(&sha).unwrap().unwrap().unreferenced_since_ms,
        None
    );
}
