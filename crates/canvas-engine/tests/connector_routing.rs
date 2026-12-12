mod common;

use canvas_engine::{PropertyState, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{ConnectorCap, ConnectorEndpoint, ConnectorRouting, Node, NodeId, NodeKind};
use common::TestBoard;

fn make_routed_connector(id: &str, start: Vec2, end: Vec2, routing: ConnectorRouting) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 500.0, 400.0),
        format!("z_{id}"),
        NodeKind::Connector {
            start: ConnectorEndpoint::free(start),
            end: ConnectorEndpoint::free(end),
            color: Oklch::new(0.5, 0.0, 0.0, 1.0),
            width: 3.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing,
            label: None,
        },
    )
}

#[test]
fn straight_routing_hits_direct_diagonal_and_skips_elbow_bend() {
    let mut board = TestBoard::new("routing-hit");
    let straight_id = board.insert(make_routed_connector(
        "c_straight",
        Vec2::new(100.0, 100.0),
        Vec2::new(400.0, 300.0),
        ConnectorRouting::Straight,
    ));

    // Exact midpoint on straight line (250, 200) selects it; elbow bend point (250, 100) misses.
    board.set_tool_mode(ToolMode::Select);
    board.select_pointer_down(Vec2::new(250.0, 200.0), false);
    assert!(board.selection.contains(&straight_id));
    board.select_pointer_up(Vec2::new(250.0, 200.0));

    board.select_pointer_down(Vec2::new(250.0, 100.0), false);
    assert!(!board.selection.contains(&straight_id));
    board.select_pointer_up(Vec2::new(250.0, 100.0));

    // Switching to Elbow routes through the orthogonal legs instead of the straight diagonal.
    board.selection.insert(straight_id.clone());
    board.set_selection_connector_routing(ConnectorRouting::Elbow);
    board.selection.clear();
    board.select_pointer_down(Vec2::new(200.0, 100.0), false);
    let hit_h = board.selection.contains(&straight_id);
    board.select_pointer_up(Vec2::new(200.0, 100.0));
    board.selection.clear();
    board.select_pointer_down(Vec2::new(100.0, 200.0), false);
    let hit_v = board.selection.contains(&straight_id);
    board.select_pointer_up(Vec2::new(100.0, 200.0));
    assert!(
        hit_h || hit_v,
        "elbow connector should route along orthogonal legs"
    );
}

#[test]
fn selection_routing_projection_mutation_and_undo() {
    let mut board = TestBoard::new("routing-sel");
    let c1 = board.insert(make_routed_connector(
        "c1",
        Vec2::new(0.0, 0.0),
        Vec2::new(200.0, 120.0),
        ConnectorRouting::Elbow,
    ));
    let c2 = board.insert(make_routed_connector(
        "c2",
        Vec2::new(0.0, 200.0),
        Vec2::new(200.0, 320.0),
        ConnectorRouting::Straight,
    ));

    board.selection.insert(c1);
    board.selection.insert(c2);
    assert_eq!(
        board
            .selection_overlay()
            .active_connector_style
            .unwrap()
            .routing,
        PropertyState::Mixed
    );

    board.set_selection_connector_routing(ConnectorRouting::Straight);
    assert_eq!(
        board
            .selection_overlay()
            .active_connector_style
            .unwrap()
            .routing,
        PropertyState::Same(ConnectorRouting::Straight)
    );

    assert!(board.undo());
    assert_eq!(
        board
            .selection_overlay()
            .active_connector_style
            .unwrap()
            .routing,
        PropertyState::Mixed
    );
}

#[test]
fn legacy_connector_json_defaults_to_elbow_routing() {
    let legacy = r#"{
        "type": "connector",
        "start": { "kind": "free", "pos": { "x": 0.0, "y": 0.0 } },
        "end": { "kind": "free", "pos": { "x": 100.0, "y": 50.0 } },
        "color": { "l": 0.5, "c": 0.0, "h": 0.0, "a": 1.0 },
        "width": 2.5
    }"#;
    let parsed: NodeKind = serde_json::from_str(legacy).unwrap();
    match parsed {
        NodeKind::Connector { routing, .. } => assert_eq!(routing, ConnectorRouting::Elbow),
        other => panic!("expected Connector, got {other:?}"),
    }
}
