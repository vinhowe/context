use super::*;
use crate::select::{SelectionChromeInput, project_frame_selection_chrome};
use crate::state::{InputModality, SelectionHandleHit, ToolMode};
use crate::{CanvasEngine, StylusSample};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AUTO_ANCHOR, BoardId, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind,
};
use std::collections::{BTreeMap, BTreeSet};

fn sample(x: f64, y: f64, ts_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: ts_ms,
        pressure: 0.7,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn seg_intersects_interior(start: Vec2, end: Vec2, rect: Rect) -> bool {
    let left = rect.x + 1.5;
    let right = rect.x + rect.width - 1.5;
    let top = rect.y + 1.5;
    let bottom = rect.y + rect.height - 1.5;
    for step in 0..=16 {
        let frac = f64::from(step) / 16.0;
        let pt = start + (end - start).scale(frac);
        if pt.x > left && pt.x < right && pt.y > top && pt.y < bottom {
            return true;
        }
    }
    false
}

fn assert_route_avoids_rect(route: &ConnectorRoute, rect: Rect, label: &str) {
    let seg_count = route.points.len().saturating_sub(1);
    for (idx, win) in route.points.windows(2).enumerate() {
        let [a, b] = *win else {
            continue;
        };
        // Skip first/last 1px boundary contact segment if right on border.
        if idx == 0 || idx + 1 == seg_count {
            let mid = a + (b - a).scale(0.5);
            assert!(
                !(mid.x > rect.x + 1.5
                    && mid.x < rect.x + rect.width - 1.5
                    && mid.y > rect.y + 1.5
                    && mid.y < rect.y + rect.height - 1.5),
                "{label}: terminal segment {idx} ({a:?} -> {b:?}) enters rect {rect:?}"
            );
            continue;
        }
        assert!(
            !seg_intersects_interior(a, b, rect),
            "{label}: segment {idx} ({a:?} -> {b:?}) intersects rect {rect:?}"
        );
    }
}

#[test]
fn tight_gap_facing_cards_route_clean_z_jog_without_hairpin() {
    for gap in [28.0_f64, 16.0, 8.0] {
        let rect_a = Rect::new(100.0, 140.0, 200.0, 160.0);
        let rect_b = Rect::new(300.0 + gap, 80.0, 200.0, 160.0);
        let start = ResolvedEndpoint {
            pos: Vec2::new(300.0, 220.0),
            normal: Some(Vec2::new(1.0, 0.0)),
            target_rect: Some(rect_a),
        };
        let end = ResolvedEndpoint {
            pos: Vec2::new(300.0 + gap, 130.0),
            normal: Some(Vec2::new(-1.0, 0.0)),
            target_rect: Some(rect_b),
        };
        let route = route_between(start, end);

        // Must stay strictly inside the horizontal gap [300, 300 + gap] and vertical span [130, 220]!
        for pt in &route.points {
            assert!(
                pt.x >= 300.0 - 1e-4 && pt.x <= 300.0 + gap + 1e-4,
                "gap={gap}: point {pt:?} escaped horizontal gap [300, {}]",
                300.0 + gap
            );
            assert!(
                pt.y >= 130.0 - 1e-4 && pt.y <= 220.0 + 1e-4,
                "gap={gap}: point {pt:?} escaped vertical span [130, 220] (hairpin regression!)"
            );
        }
        // X must be monotonically non-decreasing from start to end (zero backwards loop).
        for win in route.points.windows(2) {
            let [a, b] = *win else {
                continue;
            };
            assert!(
                b.x >= a.x - 1e-6,
                "gap={gap}: non-monotonic X backwards loop {a:?} -> {b:?}"
            );
        }
        assert_eq!(route.start_dir, Vec2::new(1.0, 0.0));
        assert_eq!(route.end_dir, Vec2::new(1.0, 0.0));
        assert_route_avoids_rect(&route, rect_a, "tight-gap rect_a");
        assert_route_avoids_rect(&route, rect_b, "tight-gap rect_b");
    }
}

#[test]
fn elbow_corners_tessellate_into_smooth_rounded_arcs() {
    let start = ResolvedEndpoint {
        pos: Vec2::new(100.0, 100.0),
        normal: Some(Vec2::new(1.0, 0.0)),
        target_rect: None,
    };
    let end = ResolvedEndpoint {
        pos: Vec2::new(260.0, 220.0),
        normal: Some(Vec2::new(-1.0, 0.0)),
        target_rect: None,
    };
    let route = route_between(start, end);
    // 2 corners * ~7 arc points + endpoints -> strictly more points than sharp 4-vertex polyline.
    assert!(
        route.points.len() >= 12,
        "expected rounded arc tessellation, got {} points",
        route.points.len()
    );
    // The sharp corner vertex (180, 100) must NOT appear in the rounded curve (curve cuts inside).
    let has_sharp_corner = route
        .points
        .iter()
        .any(|p| (p.x - 180.0).abs() < 0.5 && (p.y - 100.0).abs() < 0.5);
    assert!(
        !has_sharp_corner,
        "expected corner (180, 100) to be smoothly rounded"
    );
    // Curve midpoint near corner (180, 100) should lie strictly inside quadrant (x < 180, y > 100).
    let has_smooth_arc_pt = route
        .points
        .iter()
        .any(|p| p.x > 168.0 && p.x < 180.0 && p.y > 100.0 && p.y < 112.0);
    assert!(
        has_smooth_arc_pt,
        "expected smooth arc points inside corner radius"
    );
}

#[test]
fn wrap_around_avoids_both_start_and_end_rects() {
    // Reversed horizontally with overlapping Y: old code only checked rect_a and sliced right through rect_b!
    let rect_a = Rect::new(320.0, 100.0, 160.0, 100.0);
    let rect_b = Rect::new(80.0, 170.0, 160.0, 140.0);
    let start = ResolvedEndpoint {
        pos: Vec2::new(480.0, 150.0),
        normal: Some(Vec2::new(1.0, 0.0)),
        target_rect: Some(rect_a),
    };
    let end = ResolvedEndpoint {
        pos: Vec2::new(80.0, 240.0),
        normal: Some(Vec2::new(-1.0, 0.0)),
        target_rect: Some(rect_b),
    };
    let route = route_between(start, end);
    assert_route_avoids_rect(&route, rect_a, "wrap-around rect_a");
    assert_route_avoids_rect(&route, rect_b, "wrap-around rect_b");

    // When vertical channel exists between reversed rects, thread cleanly between them!
    let rect_c = Rect::new(320.0, 80.0, 140.0, 100.0);
    let rect_d = Rect::new(80.0, 260.0, 140.0, 100.0);
    let route_gap = route_between(
        ResolvedEndpoint {
            pos: Vec2::new(460.0, 130.0),
            normal: Some(Vec2::new(1.0, 0.0)),
            target_rect: Some(rect_c),
        },
        ResolvedEndpoint {
            pos: Vec2::new(80.0, 310.0),
            normal: Some(Vec2::new(-1.0, 0.0)),
            target_rect: Some(rect_d),
        },
    );
    assert_route_avoids_rect(&route_gap, rect_c, "gap-channel rect_c");
    assert_route_avoids_rect(&route_gap, rect_d, "gap-channel rect_d");
    assert!(
        route_gap.points.windows(2).any(|w| {
            let [a, b] = *w else {
                return false;
            };
            (a.y - 220.0).abs() < 1.0
                && (b.y - 220.0).abs() < 1.0
                && a.x.min(b.x) < 100.0
                && a.x.max(b.x) > 440.0
        }),
        "expected bypass segment through inter-rect channel y=220, got {:?}",
        route_gap.points
    );
}

#[test]
fn same_side_u_bend_avoids_blocking_target_rect() {
    // Both exit East, but rect_b sits directly to the right of rect_a.
    let rect_a = Rect::new(80.0, 100.0, 120.0, 100.0);
    let rect_b = Rect::new(260.0, 100.0, 140.0, 100.0);
    let route = route_between(
        ResolvedEndpoint {
            pos: Vec2::new(200.0, 150.0),
            normal: Some(Vec2::new(1.0, 0.0)),
            target_rect: Some(rect_a),
        },
        ResolvedEndpoint {
            pos: Vec2::new(400.0, 150.0),
            normal: Some(Vec2::new(1.0, 0.0)),
            target_rect: Some(rect_b),
        },
    );
    assert_route_avoids_rect(&route, rect_a, "u-bend rect_a");
    assert_route_avoids_rect(&route, rect_b, "u-bend rect_b");
}

#[test]
fn arrowhead_pullback_and_shaft_trim_prevent_tip_protrusion() {
    let route = route_between(
        ResolvedEndpoint {
            pos: Vec2::new(100.0, 100.0),
            normal: Some(Vec2::new(1.0, 0.0)),
            target_rect: None,
        },
        ResolvedEndpoint {
            pos: Vec2::new(260.0, 100.0),
            normal: Some(Vec2::new(-1.0, 0.0)),
            target_rect: None,
        },
    );
    let width = 6.0_f32;
    let radius = f64::from(width * 0.5);
    let trimmed = trim_route_for_caps(&route, ConnectorCap::Arrow, ConnectorCap::Arrow, width);
    let caps = connector_cap_segments(&route, ConnectorCap::Arrow, ConnectorCap::Arrow, width);
    assert_eq!(caps.len(), 4);

    // Shaft must start at 100 + radius and end at 260 - radius so round caps never poke past [100, 260].
    assert!((trimmed.first().unwrap().x - (100.0 + radius)).abs() < 1e-6);
    assert!((trimmed.last().unwrap().x - (260.0 - radius)).abs() < 1e-6);
    // Start arrow apex sits at 100 + radius; end arrow apex sits at 260 - radius.
    assert!((caps[0].0.x - (100.0 + radius)).abs() < 1e-6);
    assert!((caps[2].0.x - (260.0 - radius)).abs() < 1e-6);
}

#[test]
fn interior_drop_binds_auto_anchor_and_dynamically_flips_sides_when_cards_move() {
    let mut engine = CanvasEngine::new(BoardId("auto-bind".to_owned()));
    let card_a = engine
        .create_card(Rect::new(100.0, 200.0, 160.0, 100.0), "Alpha")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(380.0, 200.0, 160.0, 100.0), "Beta")
        .unwrap();

    // Drag connector from interior center of Alpha to interior center of Beta.
    engine.set_tool_mode(ToolMode::Connector);
    engine.pointer_down_unified(sample(180.0, 250.0, 10), 0, false);
    engine.pointer_move_unified(&[sample(460.0, 250.0, 20)], 0);
    engine.pointer_up_unified(sample(460.0, 250.0, 30));

    let conn_id = engine.selection.iter().next().unwrap().clone();
    let NodeKind::Connector { start, end, .. } = &engine.doc().nodes.get(&conn_id).unwrap().kind
    else {
        panic!("expected connector");
    };
    assert_eq!(start, &ConnectorEndpoint::bound_auto(card_a.clone()));
    assert_eq!(end, &ConnectorEndpoint::bound_auto(card_b.clone()));

    // Initially Beta is right of Alpha -> Alpha exits East (260, 250), Beta enters West (380, 250).
    let r1 = route_connector(
        engine.doc(),
        &engine.sync.text,
        engine.doc().nodes.get(&conn_id).unwrap(),
    )
    .unwrap();
    assert!((r1.start_pos.x - 260.0).abs() < 1e-3);
    assert!((r1.end_pos.x - 380.0).abs() < 1e-3);

    // Move Beta to the LEFT of Alpha -> auto-anchor smoothly flips to Alpha West (100) -> Beta East (-40).
    engine
        .dispatch(&Command::TranslateNodes {
            ids: vec![card_b.clone()],
            delta: Vec2::new(-580.0, 0.0),
            agent_turn: None,
        })
        .unwrap();
    let r2 = route_connector(
        engine.doc(),
        &engine.sync.text,
        engine.doc().nodes.get(&conn_id).unwrap(),
    )
    .unwrap();
    assert!((r2.start_pos.x - 100.0).abs() < 1e-3);
    assert!((r2.end_pos.x - (-40.0)).abs() < 1e-3);

    // Move Beta ABOVE Alpha -> auto-anchor smoothly flips to Alpha North (y=200) -> Beta South (y=120).
    engine
        .dispatch(&Command::TranslateNodes {
            ids: vec![card_b],
            delta: Vec2::new(300.0, -180.0),
            agent_turn: None,
        })
        .unwrap();
    let r3 = route_connector(
        engine.doc(),
        &engine.sync.text,
        engine.doc().nodes.get(&conn_id).unwrap(),
    )
    .unwrap();
    assert!((r3.start_pos.y - 200.0).abs() < 1e-3);
    assert!((r3.end_pos.y - 120.0).abs() < 1e-3);
}

#[test]
fn short_connector_handle_hit_test_picks_nearest_endpoint_and_projects_target_ports() {
    let mut engine = CanvasEngine::new(BoardId("tight-handles".to_owned()));
    let card_a = engine
        .create_card(Rect::new(100.0, 100.0, 140.0, 100.0), "A")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(256.0, 100.0, 140.0, 100.0), "B")
        .unwrap();

    // Drag from A's East port (240, 150) to B's West port (256, 150): 16px tight gap!
    engine.set_tool_mode(ToolMode::Connector);
    engine.pointer_down_unified(sample(240.0, 150.0, 10), 0, false);
    engine.pointer_move_unified(&[sample(256.0, 150.0, 20)], 0);

    // Verify target highlight box & 4 cardinal ports project while hovering target card B.
    let scene = engine.effective_scene();
    let chrome = project_frame_selection_chrome(&SelectionChromeInput {
        scene: &scene,
        text: &engine.sync.text,
        tool: &engine.tool,
        tool_mode: engine.tool_mode,
        input_modality: InputModality::Fine,
        camera: engine.camera,
        selection: &engine.selection,
        hovered_node: None,
        hover_screen: Some(Vec2::new(256.0, 150.0)),
    });
    assert!(chrome.connector_snap_point.is_some());
    assert!(chrome.connector_target_box.is_some());
    assert_eq!(chrome.connector_target_ports.len(), 4);

    engine.pointer_up_unified(sample(256.0, 150.0, 30));
    let conn_id = engine.selection.iter().next().unwrap().clone();
    let NodeKind::Connector { start, end, .. } = &engine.doc().nodes.get(&conn_id).unwrap().kind
    else {
        panic!("expected connector");
    };
    assert_eq!(start.bound_node_id(), Some(&card_a));
    assert_eq!(end.bound_node_id(), Some(&card_b));

    // Even though 16px is smaller than 2*hit_r, clicking closer to end hits ConnectorEnd, closer to start hits ConnectorStart.
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(255.0, 150.0)),
        Some(SelectionHandleHit::ConnectorEnd)
    );
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(241.0, 150.0)),
        Some(SelectionHandleHit::ConnectorStart)
    );
}

#[test]
fn card_inside_section_takes_anchor_snap_priority_over_section() {
    let mut engine = CanvasEngine::new(BoardId("section-priority".to_owned()));
    let sec_node = Node {
        id: NodeId("sec-1".to_owned()),
        parent: None,
        bounds: Rect::new(40.0, 40.0, 400.0, 300.0),
        rotation_rad: 0.0,
        z_order: "a00001".to_owned(),
        kind: NodeKind::Section {
            title: "Area".to_owned(),
            fill: Oklch::new(0.8, 0.0, 0.0, 0.12),
        },
        extra: BTreeMap::new(),
    };
    engine
        .dispatch(&Command::CreateNode {
            node: sec_node,
            agent_turn: None,
        })
        .unwrap();
    let card = engine
        .create_card(Rect::new(120.0, 110.0, 160.0, 100.0), "Inner")
        .unwrap();
    let empty = BTreeSet::new();
    let scene = engine.effective_scene();
    let (ep, _) = nearest_anchor_at(
        &scene,
        &engine.sync.text,
        Vec2::new(200.0, 160.0),
        1.0,
        &empty,
    )
    .expect("expected snap inside card");
    assert_eq!(ep.bound_node_id(), Some(&card));
    assert!(ep.is_auto_bound());
}

#[test]
fn connector_drag_binds_to_registered_font_auto_width_loose_text_edge() {
    let mut engine = CanvasEngine::new(BoardId("conn-font-loose".to_owned()));
    let mono_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/ibm-plex-mono-latin-400-normal.ttf");
    let mono_bytes = std::fs::read(&mono_path).expect("read IBM Plex Mono font");
    assert!(engine.register_font("ibm-plex-mono-latin-400-normal.ttf".to_owned(), mono_bytes));

    let card_a = engine
        .create_card(Rect::new(330.0, 245.0, 300.0, 150.0), "# Card Verify")
        .unwrap();
    let mut loose_style = canvas_schema::CardStyle::loose(canvas_schema::TextSizing::AutoWidth);
    loose_style.font = canvas_schema::TextFont::Mono;
    let card_b = engine
        .create_styled_card(
            Rect::new(110.0, 169.0, 16.0, 22.0),
            "Loose IBM Plex Mono",
            loose_style,
        )
        .unwrap();

    let eff_b = engine
        .effective_scene()
        .effective_node_bounds(&engine.sync.text, engine.doc().nodes.get(&card_b).unwrap());
    let start_pt = Vec2::new(330.0, 320.0);
    let end_pt = Vec2::new(eff_b.x + eff_b.width, eff_b.y + eff_b.height * 0.5);

    engine.set_tool_mode(ToolMode::Connector);
    engine.pointer_down_unified(sample(start_pt.x, start_pt.y, 1), 0, false);
    engine.pointer_move_unified(
        &[sample(
            (start_pt.x + end_pt.x) * 0.5,
            (start_pt.y + end_pt.y) * 0.5,
            2,
        )],
        0,
    );
    engine.pointer_move_unified(&[sample(end_pt.x, end_pt.y, 3)], 0);
    engine.pointer_up_unified(sample(end_pt.x, end_pt.y, 4));

    let conn_id = engine.selection.iter().next().expect("connector selected");
    let NodeKind::Connector { start, end, .. } = &engine.doc().nodes.get(conn_id).unwrap().kind
    else {
        panic!("expected connector");
    };
    assert_eq!(start.bound_node_id(), Some(&card_a));
    assert_eq!(end.bound_node_id(), Some(&card_b));
}

#[test]
fn explicit_fixed_center_anchor_stays_pinned_instead_of_auto_routing() {
    let mut engine = CanvasEngine::new(BoardId("conn-fixed-center".to_owned()));
    let card_a = engine
        .create_card(Rect::new(100.0, 200.0, 160.0, 100.0), "Alpha")
        .unwrap();
    let conn_id = NodeId("conn-fixed-center".to_owned());
    let conn = Node {
        id: conn_id.clone(),
        parent: None,
        bounds: Rect::new(180.0, 250.0, 220.0, 10.0),
        rotation_rad: 0.0,
        z_order: "z0002".to_owned(),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(card_a, AUTO_ANCHOR),
            end: ConnectorEndpoint::Free {
                pos: Vec2::new(400.0, 250.0),
            },
            color: Oklch::new(0.54, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: None,
        },
        extra: BTreeMap::new(),
    };
    engine
        .dispatch(&Command::CreateNode {
            node: conn,
            agent_turn: None,
        })
        .unwrap();
    let routed = route_connector(
        engine.doc(),
        &engine.sync.text,
        engine.doc().nodes.get(&conn_id).unwrap(),
    )
    .unwrap();
    // Center of card_a (100..260 x 200..300) is (180, 250) — must NOT jump to East edge (260, 250).
    assert!((routed.start_pos.x - 180.0).abs() < 1e-3);
    assert!((routed.start_pos.y - 250.0).abs() < 1e-3);
}
