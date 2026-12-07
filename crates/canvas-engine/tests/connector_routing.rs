use canvas_engine::{CanvasEngine, PropertyState};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, Command, ConnectorCap, ConnectorEndpoint, ConnectorRouting, Node, NodeId, NodeKind,
};
use std::collections::BTreeMap;

fn make_connector(id: &str, start: Vec2, end: Vec2, routing: ConnectorRouting) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 500.0, 400.0),
        rotation_rad: 0.0,
        z_order: format!("z_{id}"),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::Free { pos: start },
            end: ConnectorEndpoint::Free { pos: end },
            color: Oklch::new(0.5, 0.0, 0.0, 1.0),
            width: 3.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing,
            label: None,
        },
        extra: BTreeMap::new(),
    }
}

#[test]
fn straight_routing_hits_direct_diagonal_and_skips_elbow_bend() {
    let mut engine = CanvasEngine::new(BoardId("routing-hit".to_owned()));
    let start = Vec2::new(100.0, 100.0);
    let end = Vec2::new(400.0, 300.0);
    let straight_id = NodeId("c_straight".to_owned());
    engine
        .dispatch(&Command::CreateNode {
            node: make_connector("c_straight", start, end, ConnectorRouting::Straight),
            agent_turn: None,
        })
        .unwrap();

    // Exact midpoint on straight line (250, 200) selects it; elbow bend point (250, 100) misses.
    engine.set_tool_mode(canvas_engine::ToolMode::Select);
    engine.select_pointer_down(Vec2::new(250.0, 200.0), false);
    assert!(engine.selection.contains(&straight_id));
    engine.select_pointer_up(Vec2::new(250.0, 200.0));

    engine.select_pointer_down(Vec2::new(250.0, 100.0), false);
    assert!(!engine.selection.contains(&straight_id));
    engine.select_pointer_up(Vec2::new(250.0, 100.0));

    // Switching to Elbow routes through the orthogonal legs instead of the straight diagonal.
    engine.selection.insert(straight_id.clone());
    engine.set_selection_connector_routing(ConnectorRouting::Elbow);
    engine.selection.clear();
    engine.select_pointer_down(Vec2::new(200.0, 100.0), false);
    let hit_h = engine.selection.contains(&straight_id);
    engine.select_pointer_up(Vec2::new(200.0, 100.0));
    engine.selection.clear();
    engine.select_pointer_down(Vec2::new(100.0, 200.0), false);
    let hit_v = engine.selection.contains(&straight_id);
    engine.select_pointer_up(Vec2::new(100.0, 200.0));
    assert!(
        hit_h || hit_v,
        "elbow connector should route along orthogonal legs"
    );
}

#[test]
fn selection_routing_projection_mutation_and_undo() {
    let mut engine = CanvasEngine::new(BoardId("routing-sel".to_owned()));
    let c1 = make_connector(
        "c1",
        Vec2::new(0.0, 0.0),
        Vec2::new(200.0, 120.0),
        ConnectorRouting::Elbow,
    );
    let c2 = make_connector(
        "c2",
        Vec2::new(0.0, 200.0),
        Vec2::new(200.0, 320.0),
        ConnectorRouting::Straight,
    );
    engine
        .dispatch(&Command::CreateNode {
            node: c1,
            agent_turn: None,
        })
        .unwrap();
    engine
        .dispatch(&Command::CreateNode {
            node: c2,
            agent_turn: None,
        })
        .unwrap();

    // Mixed selection reports PropertyState::Mixed.
    engine.selection.insert(NodeId("c1".to_owned()));
    engine.selection.insert(NodeId("c2".to_owned()));
    let mixed = engine.selection_overlay();
    let style = mixed.active_connector_style.expect("connector style");
    assert_eq!(style.routing, PropertyState::Mixed);

    // Unifying to Straight updates both and supports undo.
    engine.set_selection_connector_routing(ConnectorRouting::Straight);
    let unified = engine.selection_overlay();
    assert_eq!(
        unified.active_connector_style.unwrap().routing,
        PropertyState::Same(ConnectorRouting::Straight)
    );

    assert!(engine.undo());
    let undone = engine.selection_overlay();
    assert_eq!(
        undone.active_connector_style.unwrap().routing,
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
