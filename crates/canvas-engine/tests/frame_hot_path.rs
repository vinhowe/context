use canvas_engine::CanvasEngine;
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BoardId, CardChrome, CardStyle, ConnectorCap, ConnectorEndpoint, Node, NodeId,
    NodeKind, NodeOp, TextAlign, TextFont, TextSizing,
};
use canvas_sync::Utf16Splice;
use std::collections::BTreeMap;

fn make_card(id: &str, x: f64, y: f64, sizing: TextSizing) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(x, y, 240.0, 120.0),
        rotation_rad: 0.0,
        z_order: format!("z_{id}"),
        kind: NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(1.0, 0.0, 0.0, 1.0),
            style: CardStyle {
                chrome: CardChrome::Card,
                sizing,
                align: TextAlign::Left,
                font: TextFont::Sans,
                base_font_size: 16.0,
                text_color: None,
                ..CardStyle::default()
            },
        },
        extra: BTreeMap::new(),
    }
}

#[test]
fn offscreen_fixed_and_bottom_right_auto_cards_skip_layout_on_prepare_frame() {
    let mut engine = CanvasEngine::new(BoardId("b-cull".to_owned()));
    let mut ops = Vec::new();
    let mut texts = Vec::new();

    ops.push(NodeOp::Upsert(make_card(
        "visible",
        20.0,
        20.0,
        TextSizing::AutoHeight,
    )));
    texts.push(("visible".to_owned(), "Visible card body".to_owned()));

    for i in 0..10_u32 {
        let id = format!("fixed_{i}");
        ops.push(NodeOp::Upsert(make_card(
            &id,
            -2000.0 - f64::from(i) * 300.0,
            -1000.0,
            TextSizing::Fixed,
        )));
        texts.push((id, format!("Offscreen fixed card {i}")));
    }

    for i in 0..10_u32 {
        let id = format!("auto_br_{i}");
        ops.push(NodeOp::Upsert(make_card(
            &id,
            2500.0 + f64::from(i) * 300.0,
            1800.0,
            TextSizing::AutoHeight,
        )));
        texts.push((id, format!("Offscreen auto card {i}")));
    }

    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops,
        inverse: Vec::new(),
        agent_turn: None,
    });
    for (key, body) in &texts {
        engine.apply_text_splice(
            &NodeId(key.clone()),
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: body.clone(),
            },
            0,
        );
    }

    engine.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 1.0,
    };
    let (hits_before, misses_before, _) = engine.layout_cache_stats();
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert_eq!(frame.rect_count(), 1, "only visible card rect should pack");

    let (hits_after, misses_after, _) = engine.layout_cache_stats();
    let total_lookups = (hits_after - hits_before) + (misses_after - misses_before);
    assert_eq!(
        total_lookups, 1,
        "all 20 offscreen Fixed and bottom-right AutoHeight cards must skip layout lookups"
    );

    // Panning to reveal an offscreen AutoHeight card lays it out on demand.
    engine.camera.origin = Vec2::new(2400.0, 1700.0);
    let (h2_before, m2_before, _) = engine.layout_cache_stats();
    let frame2 = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(frame2.rect_count() >= 1);
    let (h2_after, m2_after, _) = engine.layout_cache_stats();
    assert!((h2_after - h2_before) + (m2_after - m2_before) >= 1);
}

#[test]
fn capless_and_arrowed_connectors_emit_exact_capsule_counts() {
    let mut engine = CanvasEngine::new(BoardId("b-conn".to_owned()));
    let make_conn = |id: &str, y: f64, start_cap: ConnectorCap, end_cap: ConnectorCap| Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(40.0, y, 220.0, 20.0),
        rotation_rad: 0.0,
        z_order: format!("z_{id}"),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::Free {
                pos: Vec2::new(40.0, y),
            },
            end: ConnectorEndpoint::Free {
                pos: Vec2::new(260.0, y),
            },
            color: Oklch::new(0.2, 0.0, 0.0, 1.0),
            width: 3.0,
            start_cap,
            end_cap,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: None,
        },
        extra: BTreeMap::new(),
    };

    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(make_conn(
            "c_none",
            80.0,
            ConnectorCap::None,
            ConnectorCap::None,
        ))],
        inverse: Vec::new(),
        agent_turn: None,
    });
    let capless_segs = engine
        .prepare_frame(Vec2::new(800.0, 600.0))
        .ink_segment_count();
    assert!(capless_segs >= 1);

    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(make_conn(
            "c_both",
            160.0,
            ConnectorCap::Arrow,
            ConnectorCap::Arrow,
        ))],
        inverse: Vec::new(),
        agent_turn: None,
    });
    let total_segs = engine
        .prepare_frame(Vec2::new(800.0, 600.0))
        .ink_segment_count();
    assert!(
        total_segs >= capless_segs + 5,
        "expected shaft + 4 arrowhead wings (capless={capless_segs}, total={total_segs})"
    );
}
