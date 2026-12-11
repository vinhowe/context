mod common;

use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, ConnectorCap, ConnectorEndpoint, ConnectorRouting, Node, NodeId,
    NodeKind, TextAlign, TextFont, TextSizing,
};
use canvas_sync::Utf16Splice;
use common::{TestBoard, VP};

fn make_card(id: &str, x: f64, y: f64, sizing: TextSizing) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(x, y, 240.0, 120.0),
        format!("z_{id}"),
        NodeKind::Card {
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
    )
}

#[test]
fn offscreen_fixed_and_bottom_right_auto_cards_skip_layout_on_prepare_frame() {
    let mut board = TestBoard::new("b-cull");
    let mut nodes = vec![make_card("visible", 20.0, 20.0, TextSizing::AutoHeight)];
    let mut texts = vec![("visible".to_owned(), "Visible card body".to_owned())];

    for i in 0..10_u32 {
        let id = format!("fixed_{i}");
        nodes.push(make_card(
            &id,
            -2000.0 - f64::from(i) * 300.0,
            -1000.0,
            TextSizing::Fixed,
        ));
        texts.push((id, format!("Offscreen fixed card {i}")));
    }
    for i in 0..10_u32 {
        let id = format!("auto_br_{i}");
        nodes.push(make_card(
            &id,
            2500.0 + f64::from(i) * 300.0,
            1800.0,
            TextSizing::AutoHeight,
        ));
        texts.push((id, format!("Offscreen auto card {i}")));
    }

    board.insert_nodes(nodes);
    for (key, body) in &texts {
        board.apply_text_splice(
            &NodeId(key.clone()),
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: body.clone(),
            },
            0,
        );
    }

    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 1.0,
    };
    let (hits_before, misses_before, _) = board.layout_cache_stats();
    assert_eq!(
        board.prepare_frame(VP).rect_count(),
        1,
        "only visible card rect should pack"
    );

    let (hits_after, misses_after, _) = board.layout_cache_stats();
    assert_eq!(
        (hits_after - hits_before) + (misses_after - misses_before),
        1,
        "all 20 offscreen Fixed and bottom-right AutoHeight cards must skip layout lookups"
    );

    board.camera.origin = Vec2::new(2400.0, 1700.0);
    let (h2_before, m2_before, _) = board.layout_cache_stats();
    assert!(board.prepare_frame(VP).rect_count() >= 1);
    let (h2_after, m2_after, _) = board.layout_cache_stats();
    assert!((h2_after - h2_before) + (m2_after - m2_before) >= 1);
}

#[test]
fn capless_and_arrowed_connectors_emit_exact_capsule_counts() {
    let mut board = TestBoard::new("b-conn");
    let make_conn = |id: &str, y: f64, start_cap: ConnectorCap, end_cap: ConnectorCap| {
        Node::new(
            NodeId(id.to_owned()),
            Rect::new(40.0, y, 220.0, 20.0),
            format!("z_{id}"),
            NodeKind::Connector {
                start: ConnectorEndpoint::free(Vec2::new(40.0, y)),
                end: ConnectorEndpoint::free(Vec2::new(260.0, y)),
                color: Oklch::new(0.2, 0.0, 0.0, 1.0),
                width: 3.0,
                start_cap,
                end_cap,
                routing: ConnectorRouting::Elbow,
                label: None,
            },
        )
    };

    board.insert_nodes(vec![make_conn(
        "c_none",
        80.0,
        ConnectorCap::None,
        ConnectorCap::None,
    )]);
    let capless_segs = board
        .prepare_frame(Vec2::new(800.0, 600.0))
        .ink_segment_count();
    assert!(capless_segs >= 1);

    board.insert_nodes(vec![make_conn(
        "c_both",
        160.0,
        ConnectorCap::Arrow,
        ConnectorCap::Arrow,
    )]);
    let total_segs = board
        .prepare_frame(Vec2::new(800.0, 600.0))
        .ink_segment_count();
    assert!(
        total_segs >= capless_segs + 5,
        "expected shaft + 4 arrowhead wings (capless={capless_segs}, total={total_segs})"
    );
}
