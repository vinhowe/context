use super::critique::{CritiqueSeverity, SpatialCritiqueOutcome, SpatialCritiqueSpec};
use super::live_frame::{LiveFrameUpsertSpec, clamp_viewport_dim, is_allowed_live_frame_url};
use super::presence::AgentPresenceSpec;
use crate::hub::BoardHub;
use crate::store::BoardStore;
use canvas_math::{Rect, Vec2};
use canvas_schema::{AgentTurnId, BoardId, NodeId};
use canvas_sync::TextCrdt;
use std::sync::Arc;

fn temp_sqlite_path(tag: &str) -> std::path::PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    std::env::temp_dir().join(format!("canvas-collab-{tag}-{nanos}.sqlite"))
}

#[test]
fn live_frame_url_allowlist_blocks_unsafe_and_non_loopback_http() {
    assert!(is_allowed_live_frame_url("http://localhost:5175"));
    assert!(is_allowed_live_frame_url("http://127.0.0.1:3000/app"));
    assert!(is_allowed_live_frame_url("http://[::1]:8080/"));
    assert!(is_allowed_live_frame_url("https://canvas.example.test"));
    assert!(!is_allowed_live_frame_url("http://example.com"));
    assert!(!is_allowed_live_frame_url("file:///etc/passwd"));
    assert!(!is_allowed_live_frame_url("javascript:alert(1)"));
    assert!(!is_allowed_live_frame_url("https://user@example.com"));
}

#[test]
fn clamp_viewport_dim_guards_non_finite_and_bounds() {
    assert_eq!(clamp_viewport_dim(f64::NAN), 120);
    assert_eq!(clamp_viewport_dim(f64::INFINITY), 120);
    assert_eq!(clamp_viewport_dim(f64::NEG_INFINITY), 120);
    assert_eq!(clamp_viewport_dim(-50.0), 120);
    assert_eq!(clamp_viewport_dim(9999.0), 4096);
    assert_eq!(clamp_viewport_dim(390.4), 390);
}

async fn seed_frame_and_critique(
    hub: &BoardHub,
    board: &BoardId,
) -> (NodeId, SpatialCritiqueOutcome) {
    let (frame_id, _) = hub
        .upsert_live_frame(
            board,
            &LiveFrameUpsertSpec {
                node_id: None,
                url: "http://localhost:5175".to_owned(),
                title: Some("Local Preview".to_owned()),
                bounds: Rect::new(100.0, 100.0, 390.0, 844.0),
                agent_id: Some("critic-1".to_owned()),
                agent_turn: Some(AgentTurnId("turn-frame".to_owned())),
            },
        )
        .await
        .unwrap();
    let critique = hub
        .add_spatial_critique(
            board,
            &SpatialCritiqueSpec {
                body: "Header text overflows by 12px on 390px viewport.".to_owned(),
                severity: CritiqueSeverity::Warn,
                target_node_id: Some(frame_id.clone()),
                pos: None,
                anchor: None,
                author: "Design Critic".to_owned(),
                agent_id: Some("critic-1".to_owned()),
                agent_turn: AgentTurnId("turn-critique-1".to_owned()),
            },
        )
        .await
        .unwrap();
    (frame_id, critique)
}

#[tokio::test]
async fn agent_presence_live_frame_and_critique_atomic_undo() {
    let db_path = temp_sqlite_path("atomic-undo");
    let store = Arc::new(BoardStore::open(&db_path).unwrap());
    let hub = BoardHub::new(store);
    let board = BoardId("home".to_owned());
    hub.bootstrap_default_board(&board).await.unwrap();

    let active = hub
        .set_agent_presence(
            &board,
            &AgentPresenceSpec {
                agent_id: "critic-1".to_owned(),
                display_name: Some("Design Critic".to_owned()),
                cursor: Some(Vec2::new(220.0, 180.0)),
                tool: Some("critique".to_owned()),
                visible: true,
                ttl_secs: Some(60),
            },
        )
        .await
        .unwrap();
    assert_eq!(active, 1);

    let (frame_id, critique) = seed_frame_and_critique(&hub, &board).await;
    let connector_id = critique.connector_id.as_ref().unwrap();

    let room = hub.room(&board).await;
    {
        let state = room.state.lock().await;
        assert!(state.doc.nodes.contains_key(&critique.node_id));
        assert!(state.doc.nodes.contains_key(connector_id));
        assert!(
            state
                .text
                .get_text(&critique.node_id.0)
                .contains("Header text overflows")
        );
    }

    hub.undo_agent_turn(&board, &critique.agent_turn)
        .await
        .unwrap();
    {
        let state = room.state.lock().await;
        assert!(!state.doc.nodes.contains_key(&critique.node_id));
        assert!(!state.doc.nodes.contains_key(connector_id));
        assert!(state.doc.nodes.contains_key(&frame_id));
    }

    let remaining = hub
        .set_agent_presence(
            &board,
            &AgentPresenceSpec {
                agent_id: "critic-1".to_owned(),
                display_name: None,
                cursor: None,
                tool: None,
                visible: false,
                ttl_secs: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(remaining, 0);
}
