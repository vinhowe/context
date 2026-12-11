use super::*;
use crate::ink::{InkLodTier, stroke_bounds, tessellate_world_segments};
use crate::test_kit::TestBoard;
use canvas_math::{Camera, Oklch, Vec2};
use canvas_schema::{CardStyle, InkPointDelta, InkStroke, NodeOp};
use std::time::Instant;

fn make_dense_stroke(idx: u32, x: f64, y: f64, pts: u32) -> Node {
    let points = (0..pts)
        .map(|j| {
            let phase = f32::from(u16::try_from(j).unwrap_or(0)) * 0.28;
            InkPointDelta::new(
                if j == 0 { 0.0 } else { 2.4 },
                if j == 0 { 0.0 } else { phase.sin() * 1.8 },
                8,
                0.45 + 0.35 * (phase * 0.5).cos().abs(),
                0.0,
                0.0,
            )
        })
        .collect();
    let stroke = InkStroke::new(
        Vec2::new(x, y),
        1_700_000_000_000 + i64::from(idx),
        Oklch::new(
            0.25,
            0.08,
            f32::from(u16::try_from(idx % 360).unwrap_or(0)),
            1.0,
        ),
        3.0,
        points,
    );
    let bounds = stroke_bounds(&stroke);
    Node::new(
        NodeId(format!("ink_{idx:05}")),
        bounds,
        format!("z_{idx:05}"),
        NodeKind::Ink(stroke),
    )
}

#[test]
fn spatial_index_matches_exact_visible_z_order_and_live_overrides() {
    let mut doc = BoardDoc::new(BoardId("b-spatial".to_owned()));
    let ops: Vec<NodeOp> = (0_u32..120)
        .map(|i| {
            NodeOp::Upsert(make_dense_stroke(
                i,
                f64::from(i % 12) * 320.0,
                f64::from(i / 12) * 260.0,
                8,
            ))
        })
        .collect();
    let _ = doc.apply_ops_sanitized(&ops);

    let mut index = SpatialIndex::default();
    index.sync(&doc);
    let view = Rect::new(280.0, 220.0, 700.0, 520.0);
    let forced = NodeId("ink_00119".to_owned());
    let mut ranks = Vec::new();
    index.query_visible_ranks(view, core::slice::from_ref(&forced), &mut ranks);

    let mut expected: Vec<NodeId> = doc
        .nodes
        .values()
        .filter(|n| n.bounds.intersects(view) || n.id == forced)
        .map(|n| n.id.clone())
        .collect();
    expected.sort();

    let actual: Vec<NodeId> = ranks
        .iter()
        .filter_map(|&r| index.node_id_at(r))
        .filter(|id| {
            doc.nodes
                .get(*id)
                .is_some_and(|n| n.bounds.intersects(view) || n.id == forced)
        })
        .cloned()
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn spatial_index_incremental_append_update_remove_matches_full_rebuild() {
    let mut doc = BoardDoc::new(BoardId("b-inc".to_owned()));
    let seed: Vec<NodeOp> = (0..50_u32)
        .map(|i| {
            NodeOp::Upsert(make_dense_stroke(
                i,
                f64::from(i % 10) * 200.0,
                f64::from(i / 10) * 200.0,
                8,
            ))
        })
        .collect();
    let _ = doc.apply_ops_sanitized(&seed);
    let mut inc = SpatialIndex::default();
    inc.sync(&doc);

    let mut moved = make_dense_stroke(5, 900.0, 900.0, 8);
    moved.z_order = "z_00005".to_owned();
    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(make_dense_stroke(50, 100.0, 100.0, 8)),
        NodeOp::Upsert(moved),
        NodeOp::Remove(NodeId("ink_00010".to_owned())),
    ]);
    inc.sync(&doc);

    let mut fresh = SpatialIndex::default();
    fresh.sync(&doc);
    let view = Rect::new(0.0, 0.0, 1200.0, 1200.0);
    let (mut r_inc, mut r_fresh) = (Vec::new(), Vec::new());
    inc.query_visible_ranks(view, &[], &mut r_inc);
    fresh.query_visible_ranks(view, &[], &mut r_fresh);

    let ids_inc: Vec<NodeId> = r_inc
        .iter()
        .filter_map(|&r| inc.node_id_at(r).cloned())
        .collect();
    let ids_fresh: Vec<NodeId> = r_fresh
        .iter()
        .filter_map(|&r| fresh.node_id_at(r).cloned())
        .collect();
    assert_eq!(ids_inc, ids_fresh);
}

#[test]
fn ink_lod_tiers_reduce_segments_on_zoom_out_and_preserve_endpoints() {
    let node = make_dense_stroke(0, 100.0, 200.0, 64);
    let NodeKind::Ink(stroke) = &node.kind else {
        panic!("expected ink node");
    };
    let high = tessellate_world_segments(stroke, InkLodTier::High);
    let med = tessellate_world_segments(stroke, InkLodTier::Medium);
    let low = tessellate_world_segments(stroke, InkLodTier::Low);
    let mac = tessellate_world_segments(stroke, InkLodTier::Macro);
    let ultra = tessellate_world_segments(stroke, InkLodTier::UltraMacro);

    assert!(
        high.len() > low.len() * 3,
        "high={} low={}",
        high.len(),
        low.len()
    );
    assert!(low.len() >= mac.len() && mac.len() >= ultra.len() && med.len() >= low.len());
    assert_eq!(InkLodTier::from_zoom(0.04), InkLodTier::UltraMacro);
    assert_eq!(InkLodTier::from_zoom(0.10), InkLodTier::Macro);

    assert!((high[0].x0 - mac[0].x0).abs() < 1e-6 && (high[0].y0 - mac[0].y0).abs() < 1e-6);
    assert!(
        (high.last().unwrap().x1 - mac.last().unwrap().x1).abs() < 1e-6
            && (high.last().unwrap().y1 - mac.last().unwrap().y1).abs() < 1e-6
    );
}

#[test]
fn ten_thousand_stroke_board_culls_and_projects_fast_across_zooms() {
    let mut board = TestBoard::new("b-10k");
    board.insert_nodes(
        (0_u32..10_000)
            .map(|i| {
                make_dense_stroke(
                    i,
                    f64::from(i % 100) * 180.0,
                    f64::from(i / 100) * 140.0,
                    25,
                )
            })
            .collect(),
    );

    board.camera = Camera {
        origin: Vec2::new(2_000.0, 2_000.0),
        zoom: 1.0,
    };
    let _ = board.prepare_frame(Vec2::new(1440.0, 900.0));

    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let t0 = Instant::now();
    let mut segs_100 = 0_usize;
    for step in 0..20 {
        board.camera.origin.x = 2_000.0 + f64::from(step) * 24.0;
        segs_100 = board
            .prepare_frame(Vec2::new(1440.0, 900.0))
            .ink_segment_count();
        assert!(segs_100 > 0 && segs_100 < 8_000);
    }
    let avg_100_ms = t0.elapsed().as_secs_f64() * 1000.0 / 20.0;

    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 0.10,
    };
    let _ = board.prepare_frame(Vec2::new(1920.0, 1440.0));
    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let t1 = Instant::now();
    let mut segs_macro = 0_usize;
    for step in 0..5 {
        board.camera.origin.x = f64::from(step) * 10.0;
        segs_macro = board
            .prepare_frame(Vec2::new(1920.0, 1440.0))
            .ink_segment_count();
    }
    let avg_macro_ms = t1.elapsed().as_secs_f64() * 1000.0 / 5.0;
    assert!(segs_macro > 10_000 && segs_macro < 80_000);
    #[expect(clippy::disallowed_macros, reason = "benchmark test diagnostic output")]
    {
        eprintln!(
            "[6A-bench] 10k strokes (250k pts): 100%-zoom={avg_100_ms:.3}ms ({segs_100} segs), macro-overview={avg_macro_ms:.3}ms ({segs_macro} segs)"
        );
    }
}

#[test]
fn unparenting_last_child_invalidates_section_hierarchy_cache() {
    let mut board = TestBoard::new("b-unparent-sec");
    let sec_id = NodeId("sec_1".to_owned());
    let section = Node::new(
        sec_id.clone(),
        Rect::new(0.0, 0.0, 400.0, 300.0),
        "a00001",
        NodeKind::section("S", Oklch::new(0.9, 0.02, 200.0, 0.16)),
    );
    let mut card = Node::new(
        NodeId("card_1".to_owned()),
        Rect::new(20.0, 20.0, 100.0, 80.0),
        "a00002",
        NodeKind::Card {
            text_key: "t_1".to_owned(),
            fill: Oklch::new(0.95, 0.01, 0.0, 1.0),
            style: CardStyle::default(),
        },
    )
    .with_parent(sec_id.clone());
    board.insert_nodes(vec![section, card.clone()]);
    let _ = board.prepare_frame(Vec2::new(800.0, 600.0));
    assert!(board.scratch.spatial_index.hierarchy.has_children(&sec_id));
    board.pointer_hover_unified(Vec2::new(300.0, 200.0));
    assert_eq!(board.hovered_node, None);

    card.parent = None;
    card.bounds = Rect::new(500.0, 20.0, 100.0, 80.0);
    board.insert_nodes(vec![card]);
    board.pointer_hover_unified(Vec2::new(300.0, 200.0));
    assert!(!board.scratch.spatial_index.hierarchy.has_children(&sec_id));
    assert_eq!(board.hovered_node, Some(sec_id));
}

#[test]
fn auto_height_card_right_overhang_is_neither_culled_nor_missed_on_hover() {
    let mut board = TestBoard::new("b-autoheight-overhang");
    let cid = board.add_card(
        Rect::new(0.0, 100.0, 120.0, 60.0),
        &format!("`{}`", "W".repeat(48)),
    );

    let node = board.node(&cid);
    let eff = board
        .effective_scene()
        .effective_node_bounds(&board.sync.text, node);
    assert!(
        eff.width > 200.0,
        "expected AutoHeight overhang width > 200, got {}",
        eff.width
    );

    board.camera = Camera {
        origin: Vec2::new(150.0, 0.0),
        zoom: 1.0,
    };
    assert!(
        board.prepare_frame(Vec2::new(600.0, 400.0)).rect_count() > 0,
        "overflowing AutoHeight card must not be pre-culled when its right overhang is visible"
    );

    board.pointer_hover_unified(Vec2::new(30.0, 120.0));
    assert_eq!(board.hovered_node, Some(cid));
}
