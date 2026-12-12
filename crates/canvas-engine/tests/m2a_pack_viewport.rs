//! Integration tests for Milestone M2a-1:
//! Full Figma viewport frame packing (`pack_viewport.rs`), rotated sub-rect pivots & Slug
//! `mat2x2`, linear RGB / OKLCH / `srgb_to_linear` colors, `inspect_viewport()` alignment,
//! `select.rs` / `selection_style.rs` / `geometry.rs` `LayoutRuntime` cache wiring,
//! `take_needs_redraw()` preservation, and `<= 2.0ms` worst-case `prepare_frame` budget.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    DRAW_OP_GLYPH, DRAW_OP_INK, DRAW_OP_RECT, InputModality, ToolMode, WidgetCreateSpec,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, CardChrome, CardStyle, ClientId, ClientKind, Command, ConnectorCap,
    ConnectorEndpoint, ConnectorRouting, EphemeralDraft, EphemeralScene, InkPointDelta, InkStroke,
    InputEvent, MediaFrame, MediaSource, Node, NodeId, NodeKind, PeerPresence, SyncServerMsg,
    TextFont, TextSizing,
};
use common::{
    TestBoard, UnpackedRect, assets_fonts_dir, make_media_source, sample_p, unpack_draw_ops,
    unpack_glyphs, unpack_rects,
};
use std::time::Instant;

fn approx_eq(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-4
}

fn add_bound_connector(
    board: &mut TestBoard,
    id: &str,
    z: &str,
    from: &NodeId,
    to: &NodeId,
    label: &str,
) -> NodeId {
    board.insert(Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 80.0, 40.0),
        z,
        NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(from.clone(), Vec2::new(1.0, 0.5)),
            end: ConnectorEndpoint::bound_fixed(to.clone(), Vec2::new(0.0, 0.5)),
            color: Oklch::new(0.55, 0.14, 250.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: ConnectorRouting::Elbow,
            label: Some(label.to_owned()),
        },
    ))
}

fn seed_mixed_scene(board: &mut TestBoard) -> (NodeId, NodeId, NodeId) {
    let sec_id = board.add_section(
        "sec-1",
        Rect::new(40.0, 60.0, 420.0, 320.0),
        "Algebra & Proofs",
        "a000001",
    );
    let card_id = board.add_styled_card(
        Rect::new(60.0, 100.0, 340.0, 240.0),
        "# Proof\nUse `x + y`:\n\n---\n\n$$\\frac{a}{b} = \\sqrt{c}$$\n\n$$\\badcmd$$",
        CardStyle {
            font: TextFont::Serif,
            chrome: CardChrome::Card,
            sizing: TextSizing::Fixed,
            ..CardStyle::default()
        },
    );
    let loose_id = board.add_styled_card(
        Rect::new(480.0, 100.0, 220.0, 70.0),
        "Loose note label",
        CardStyle {
            chrome: CardChrome::Loose,
            sizing: TextSizing::AutoHeight,
            ..CardStyle::default()
        },
    );
    let conn_id = add_bound_connector(board, "conn-1", "a000010", &card_id, &loose_id, "implies");
    board.insert(make_media_source(
        "media-1",
        Rect::new(480.0, 220.0, 200.0, 140.0),
        "a000011",
        MediaSource::Image {
            blob: BlobHash("a".repeat(64)),
            mime: "image/png".to_owned(),
        },
        false,
        None,
        MediaFrame::None,
    ));
    let w_preview = board
        .create_widget(
            Rect::new(740.0, 100.0, 220.0, 140.0),
            WidgetCreateSpec {
                bundle_id: "bundle.graph".to_owned(),
                title: Some("Plotter".to_owned()),
                html: Some("<div>ok</div>".to_owned()),
                state_json: r#"{"points":12}"#.to_owned(),
                summary: Some("Sine wave preview".to_owned()),
            },
        )
        .unwrap();
    let w_error = board
        .create_widget(
            Rect::new(740.0, 270.0, 220.0, 140.0),
            WidgetCreateSpec {
                bundle_id: "bundle.broken".to_owned(),
                title: Some("Broken Widget".to_owned()),
                html: None,
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .unwrap();
    board.update_widget_runtime(&w_error, None, Some("Sandbox crashed".to_owned()));
    (sec_id, conn_id, w_preview)
}

fn assert_ops_coalesced(ops: &[(f32, usize, usize)]) {
    for pair in ops.windows(2) {
        if approx_eq(pair[0].0, DRAW_OP_RECT) || approx_eq(pair[0].0, DRAW_OP_GLYPH) {
            assert!(
                !approx_eq(pair[0].0, pair[1].0),
                "draw ops must coalesce: {ops:?}"
            );
        }
    }
}

fn assert_mixed_scene_rects_and_order(rects: &[UnpackedRect], ops: &[(f32, usize, usize)]) {
    assert!(
        rects
            .iter()
            .any(|r| (r.corner_radius - 14.0).abs() < 0.1 && approx_eq(r.stroke_mode, 0.0))
    );
    assert!(
        rects
            .iter()
            .any(|r| approx_eq(r.stroke_mode, 1.0) && r.stroke_width > 0.0)
    );
    assert!(
        !rects
            .iter()
            .any(|r| (r.width - 220.0).abs() < 0.5 && (r.height - 70.0).abs() < 0.5)
    );
    let first_sec = rects
        .iter()
        .position(|r| (r.corner_radius - 14.0).abs() < 0.1);
    let card_idx = rects
        .iter()
        .position(|r| (r.width - 340.0).abs() < 0.5 && (r.corner_radius - 12.0).abs() < 0.1);
    assert!(first_sec.zip(card_idx).is_some_and(|(s, c)| s < c));
    assert!(
        ops.iter()
            .position(|o| approx_eq(o.0, DRAW_OP_INK))
            .is_some_and(|idx| idx > 0)
    );
    assert!(rects.iter().any(|r| {
        approx_eq(r.stroke_mode, 1.0)
            && (r.width - 220.0).abs() < 0.5
            && (r.height - 140.0).abs() < 0.5
            && r.r > r.b
    }));
}

#[test]
fn pack_viewport_covers_sections_cards_loose_math_connectors_widgets_media_and_z_order() {
    let mut board = TestBoard::with_fonts("m2a-layers");
    let viewport = Vec2::new(1440.0, 900.0);
    let (sec_id, conn_id, w_preview) = seed_mixed_scene(&mut board);

    let frame = board.prepare_frame(viewport);
    assert!(frame.rect_count() > 0);
    assert!(frame.ink_segment_count() > 0);
    assert!(frame.glyph_count() > 0);
    assert!(!frame.slug_curves.is_empty());
    assert!(!frame.slug_bands.is_empty());

    let rects = unpack_rects(frame.rect_floats);
    let ops = unpack_draw_ops(frame.draw_ops);
    assert_ops_coalesced(&ops);
    assert_mixed_scene_rects_and_order(&rects, &ops);
    assert!(
        unpack_glyphs(frame.glyph_floats)
            .iter()
            .any(|g| g.origin_rel_x >= 480.0 && g.origin_rel_x <= 700.0)
    );
    let base_rects = frame.rect_count();

    board.set_editing_section(Some(sec_id));
    board.set_editing_connector(Some(conn_id));
    let _ = board.begin_widget_interaction(&w_preview);
    assert!(board.prepare_frame(viewport).rect_count() < base_rects);
}

#[test]
#[expect(clippy::cast_possible_truncation, reason = "GPU mat2x2 uses f32")]
fn pack_viewport_rotates_subrects_around_center_and_applies_glyph_mat2x2() {
    let mut board = TestBoard::with_fonts("m2a-rotation");
    let angle = std::f64::consts::FRAC_PI_4;
    let card_id = board.add_styled_card(
        Rect::new(200.0, 200.0, 280.0, 160.0),
        "Title `code` line\n\n---",
        CardStyle::default(),
    );
    let node = board.node(&card_id).clone().with_rotation(angle);
    board.dispatch(&Command::update(vec![node])).unwrap();

    let frame = board.prepare_frame(Vec2::new(1000.0, 800.0));
    let rects = unpack_rects(frame.rect_floats);
    let glyphs = unpack_glyphs(frame.glyph_floats);

    let card_rects: Vec<_> = rects
        .iter()
        .filter(|r| (r.rotation_rad - angle as f32).abs() < 1e-4)
        .collect();
    assert!(card_rects.len() >= 3);
    let surface = card_rects
        .iter()
        .find(|r| (r.width - 280.0).abs() < 0.5)
        .expect("rotated card surface");
    assert!((surface.origin_rel_x - 200.0).abs() < 0.5);
    assert!((surface.origin_rel_y - 200.0).abs() < 0.5);

    assert!(!glyphs.is_empty());
    let expected_tan = angle.tan() as f32;
    for g in &glyphs {
        assert!(g.m00 > 0.0);
        assert!((g.m11 + g.m00).abs() < 1e-4, "bad m11: {g:?}");
        assert!((g.m01 - g.m10).abs() < 1e-4, "bad skew: {g:?}");
        assert!(
            ((g.m01 / g.m00) - expected_tan).abs() < 1e-3,
            "bad rot: {g:?}"
        );
    }
}

#[test]
fn pack_viewport_converts_ratex_srgb_and_theme_oklch_to_linear_rgb() {
    let mut board = TestBoard::with_fonts("m2a-colors");
    let _ = board.add_styled_card(
        Rect::new(100.0, 100.0, 300.0, 180.0),
        "$$\\color{#ff8040}{\\frac{a}{b}}$$",
        CardStyle::default(),
    );

    board.set_theme_dark(false);
    let light = board.prepare_frame(Vec2::new(1000.0, 800.0));
    let light_rects = unpack_rects(light.rect_floats);
    let light_glyphs = unpack_glyphs(light.glyph_floats);

    let colored_rect = light_rects
        .iter()
        .find(|r| r.r > 0.9 && r.g > 0.15 && r.g < 0.30 && r.b < 0.10);
    assert!(
        colored_rect.is_some_and(|r| (r.g - 0.2159).abs() < 0.03 && (r.b - 0.0513).abs() < 0.02)
    );
    assert!(
        light_glyphs
            .iter()
            .any(|g| g.r > 0.9 && g.g > 0.15 && g.g < 0.30 && (g.g - 0.2159).abs() < 0.03)
    );
    assert!(
        light_rects
            .iter()
            .find(|r| (r.width - 300.0).abs() < 0.5)
            .is_some_and(|r| r.r > 0.8 && r.g > 0.8 && r.b > 0.8)
    );

    board.set_theme_dark(true);
    let dark = board.prepare_frame(Vec2::new(1000.0, 800.0));
    let dark_rects = unpack_rects(dark.rect_floats);
    assert!(
        dark_rects
            .iter()
            .find(|r| (r.width - 300.0).abs() < 0.5)
            .is_some_and(|r| r.r < 0.15 && r.g < 0.15 && r.b < 0.15)
    );
}

fn build_peer_presence(id: &str) -> PeerPresence {
    let mut peer = PeerPresence::resting(
        ClientId(id.to_owned()),
        "Alice".to_owned(),
        ClientKind::Web,
        210.0,
    );
    peer.cursor = Some(Vec2::new(620.0, 320.0));
    "pen".clone_into(&mut peer.tool);
    peer.ephemeral = Some(EphemeralScene {
        gesture_id: 1,
        draft: Some(EphemeralDraft::WetInk {
            stroke: InkStroke::new(
                Vec2::new(400.0, 400.0),
                100,
                Oklch::new(0.55, 0.16, 210.0, 1.0),
                3.0,
                vec![
                    InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0),
                    InkPointDelta::new(60.0, 30.0, 16, 0.5, 0.0, 0.0),
                ],
            ),
        }),
        ..EphemeralScene::default()
    });
    peer
}

#[test]
fn pack_viewport_selection_chrome_modalities_gestures_and_peer_cursors() {
    let mut board = TestBoard::with_fonts("m2a-chrome");
    let viewport = Vec2::new(1280.0, 800.0);
    let card_a = board.add_styled_card(
        Rect::new(100.0, 120.0, 200.0, 120.0),
        "Alpha",
        CardStyle::default(),
    );
    let _ = board.add_styled_card(
        Rect::new(500.0, 120.0, 200.0, 120.0),
        "Beta",
        CardStyle::default(),
    );

    board.select_pointer_down(Vec2::new(160.0, 160.0), false);
    board.select_pointer_up(Vec2::new(160.0, 160.0));
    board.update_hover_screen(Vec2::new(560.0, 160.0));

    board.set_input_modality(InputModality::Fine);
    let fine_rects = unpack_rects(board.prepare_frame(viewport).rect_floats);
    assert_eq!(
        fine_rects
            .iter()
            .filter(|r| (r.width - 8.0).abs() < 0.5
                && (r.height - 8.0).abs() < 0.5
                && approx_eq(r.stroke_mode, 0.0))
            .count(),
        4
    );

    board.set_input_modality(InputModality::Coarse);
    let coarse = board.prepare_frame(viewport);
    let coarse_count = coarse.rect_count();
    let coarse_rects = unpack_rects(coarse.rect_floats);
    assert_eq!(
        coarse_rects
            .iter()
            .filter(|r| (r.width - 11.0).abs() < 0.5
                && (r.height - 11.0).abs() < 0.5
                && approx_eq(r.stroke_mode, 0.0))
            .count(),
        4
    );
    assert!(
        coarse_rects
            .iter()
            .any(|r| (r.width - 28.0).abs() < 0.5 && (r.corner_radius - 14.0).abs() < 0.5)
    );

    let _ = board.begin_editing_node(&card_a);
    assert!(board.prepare_frame(viewport).rect_count() < coarse_count);
    board.end_editing();

    board.set_tool_mode(ToolMode::Lasso);
    board.handle_input(&InputEvent::PointerDown(sample_p(80.0, 80.0, 10, 0.5)));
    board.handle_input(&InputEvent::PointerMove(vec![
        sample_p(340.0, 80.0, 20, 0.5),
        sample_p(340.0, 280.0, 30, 0.5),
        sample_p(80.0, 280.0, 40, 0.5),
    ]));
    assert!(board.prepare_frame(viewport).ink_segment_count() >= 4);
    board.handle_input(&InputEvent::PointerUp(sample_p(80.0, 280.0, 50, 0.5)));

    assert!(board.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![build_peer_presence("peer-2")],
    }));
    let _ = board.step_presence(0.016);
    let peer_frame = board.prepare_frame(viewport);
    let peer_ops = unpack_draw_ops(peer_frame.draw_ops);
    assert!(
        peer_ops
            .last()
            .is_some_and(|op| approx_eq(op.0, DRAW_OP_GLYPH))
    );
    assert!(peer_frame.ink_segment_count() > 0);
}

#[test]
#[expect(clippy::cast_possible_truncation, reason = "GPU bounds use f32")]
fn inspect_viewport_aligns_with_section_header_culling_and_connector_label_pills() {
    let mut board = TestBoard::with_fonts("m2a-inspect");
    let viewport = Vec2::new(1000.0, 800.0);
    let _ = board.add_section(
        "sec-hdr-only",
        Rect::new(100.0, 815.0, 300.0, 200.0),
        "Edge Header",
        "a000001",
    );
    board.add_connector(
        "conn-inspect",
        ConnectorEndpoint::free(Vec2::new(200.0, 200.0)),
        ConnectorEndpoint::free(Vec2::new(400.0, 200.0)),
        "a000002",
        Some("depends on"),
    );

    let inspect = board.inspect_viewport_with(viewport, 1.0);
    assert_eq!(inspect.sections.len(), 1);
    let expected_pill_w = inspect.connectors[0].label_width.unwrap_or(0.0) as f32;
    assert!(expected_pill_w > 0.0);

    let rects = unpack_rects(board.prepare_frame(viewport).rect_floats);
    assert!(
        rects
            .iter()
            .any(|r| (r.width - expected_pill_w).abs() < 0.25 && approx_eq(r.stroke_mode, 1.0))
    );
    assert!(rects.iter().any(|r| (r.corner_radius - 14.0).abs() < 0.1));
}

#[test]
fn select_style_and_geometry_reuse_layout_cache_and_preserve_needs_redraw() {
    let mut board = TestBoard::with_fonts("m2a-cache");
    let viewport = Vec2::new(1280.0, 800.0);
    let _ = board.add_styled_card(
        Rect::new(120.0, 120.0, 240.0, 140.0),
        "# Heading\n\nBody text with $\\alpha + \\beta$",
        CardStyle::default(),
    );

    let _ = board.prepare_frame(viewport);
    let (hits_before, misses_before, entries_before) = board.layout_cache_stats();
    assert!(entries_before >= 1);

    board.update_hover_screen(Vec2::new(200.0, 180.0));
    board.select_pointer_down(Vec2::new(200.0, 180.0), false);
    board.select_pointer_move(Vec2::new(240.0, 200.0), false);
    board.select_pointer_up(Vec2::new(240.0, 200.0));
    let _ = board.prepare_frame(viewport);
    let (hits_after_drag, misses_after_drag, _) = board.layout_cache_stats();
    assert!(hits_after_drag > hits_before);
    assert_eq!(misses_after_drag, misses_before);

    board.set_selection_font(TextFont::Mono);
    let _ = board.prepare_frame(viewport);
    let _ = board.take_needs_redraw();
    let extra_font =
        std::fs::read(assets_fonts_dir().join("dm-sans-latin-wght-normal.ttf")).unwrap();
    assert!(board.register_font("dm-sans-extra".to_owned(), extra_font));
    assert!(board.needs_redraw());
    let _ = board.prepare_frame(viewport);
    assert!(board.needs_redraw());
    assert!(board.take_needs_redraw());
    assert!(!board.needs_redraw());

    let slug_epoch_before = board.prepare_frame(viewport).slug_epoch;
    let (_, misses_zoom_before, _) = board.layout_cache_stats();
    board.handle_input(&InputEvent::Pan {
        delta: Vec2::new(-80.0, 40.0),
    });
    board.handle_input(&InputEvent::Zoom {
        factor: 1.5,
        screen_anchor: Vec2::new(640.0, 400.0),
    });
    let zoomed_slug_epoch = board.prepare_frame(viewport).slug_epoch;
    let (_, misses_zoom_after, _) = board.layout_cache_stats();
    assert_eq!(zoomed_slug_epoch, slug_epoch_before);
    assert_eq!(misses_zoom_after, misses_zoom_before);
}

#[test]
fn prepare_frame_worst_case_mixed_viewport_stays_within_two_ms_budget() {
    let mut board = TestBoard::with_fonts("m2a-perf");
    let viewport = Vec2::new(1440.0, 900.0);

    for s in 0..4 {
        let _ = board.add_section(
            &format!("sec-{s}"),
            Rect::new(f64::from(s) * 340.0 + 10.0, 10.0, 320.0, 860.0),
            &format!("Section {s}"),
            &format!("a00000{s}"),
        );
    }
    let card_ids: Vec<NodeId> = (0..60)
        .map(|i| {
            let (col, row) = (f64::from(i % 10), f64::from(i / 10));
            let md = format!(
                "# Card {i}\nUse `x_{i}` and **bold** text.\n\n$$\\frac{{a_{i}}}{{b_{i}}} + \\sum_{{k=1}}^n k^2$$"
            );
            board.add_styled_card(
                Rect::new(20.0 + col * 138.0, 50.0 + row * 138.0, 130.0, 125.0),
                &md,
                CardStyle::default(),
            )
        })
        .collect();
    for c in 0..4usize {
        let _ = add_bound_connector(
            &mut board,
            &format!("conn-{c}"),
            &format!("z00000{c}"),
            &card_ids[c * 2],
            &card_ids[c * 2 + 1],
            &format!("edge {c}"),
        );
    }

    assert!(board.prepare_frame(viewport).glyph_count() > 200);
    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = Instant::now();
    for _ in 0..20 {
        let frame = board.prepare_frame(viewport);
        assert!(frame.rect_count() >= 64);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 20.0;
    assert!(
        avg_ms <= 2.0,
        "mixed viewport prepare_frame average {avg_ms:.3}ms exceeded 2.0ms budget"
    );
}

#[test]
fn prepare_frame_packs_math_rects_and_math_strokes_in_card_z_order() {
    let mut board = TestBoard::with_fonts("m2a-math-decor");
    let vp = Vec2::new(1280.0, 800.0);
    let md = r"$$\colorbox{yellow}{x} + \cancel{y} + \oiint_S F$$";
    let card_id = board.add_styled_card(
        Rect::new(60.0, 80.0, 360.0, 140.0),
        md,
        CardStyle::default(),
    );
    let laid = board.layout_card(md, 360.0, &CardStyle::default());
    assert!(!laid.math_rects.is_empty());
    assert!(laid.math_strokes.len() >= 10);
    board.add_ink(
        "trailing-ink",
        Vec2::new(500.0, 80.0),
        60.0,
        20.0,
        "z999999",
    );

    let frame = board.prepare_frame(vp);
    let ops = unpack_draw_ops(frame.draw_ops);
    let rects = unpack_rects(frame.rect_floats);
    assert!(
        rects
            .iter()
            .any(|r| r.r > 0.8 && r.g > 0.8 && r.b < 0.2 && r.width < 100.0),
        "expected yellow \\colorbox math_rect in rect_floats"
    );
    let first_rect_op = ops.iter().position(|o| approx_eq(o.0, DRAW_OP_RECT));
    let first_ink_op = ops.iter().position(|o| approx_eq(o.0, DRAW_OP_INK));
    let first_glyph_op = ops.iter().position(|o| approx_eq(o.0, DRAW_OP_GLYPH));
    let last_ink_op = ops.iter().rposition(|o| approx_eq(o.0, DRAW_OP_INK));
    assert!(first_rect_op < first_ink_op && first_ink_op < first_glyph_op);
    assert!(first_glyph_op < last_ink_op);
    assert!(frame.ink_segment_count() > laid.math_strokes.len());
    assert!(
        board
            .inspect_viewport_with(vp, 1.0)
            .cards
            .iter()
            .any(|c| c.id == card_id.0)
    );
}

#[test]
fn fixed_card_vertical_overflow_preserves_fixed_bounds_and_packs_surface() {
    let mut board = TestBoard::with_fonts("m2a-fixed-overflow");
    let vp = Vec2::new(1000.0, 800.0);
    let lines = (1..=10)
        .map(|i| format!("Line {i}"))
        .collect::<Vec<_>>()
        .join("\n\n");
    let fixed_style = CardStyle {
        sizing: TextSizing::Fixed,
        ..CardStyle::default()
    };
    let card_id = board.add_styled_card(Rect::new(40.0, 60.0, 160.0, 60.0), &lines, fixed_style);

    let laid = board.layout_card(&lines, 160.0, &fixed_style);
    assert!((laid.size_width - 160.0).abs() < 1e-6);
    assert!(
        laid.size_height > 60.0,
        "expected overflowing fixed layout height > 60.0, got {}",
        laid.size_height
    );
    assert!(laid.runs.len() >= 10);

    let insp = board.inspect_viewport_with(vp, 1.0);
    let card_insp = insp
        .cards
        .iter()
        .find(|c| c.id == card_id.0)
        .expect("fixed card inspection");
    assert!((card_insp.width - 160.0).abs() < 1e-6);
    assert!((card_insp.height - 60.0).abs() < 1e-6);

    let frame = board.prepare_frame(vp);
    let rects = unpack_rects(frame.rect_floats);
    assert!(
        rects
            .iter()
            .any(|r| (r.width - 160.0).abs() < 0.25 && (r.height - 60.0).abs() < 0.25),
        "expected fixed 160x60 card surface rect in rect_floats"
    );
    assert!(frame.glyph_count() >= 40);
}
