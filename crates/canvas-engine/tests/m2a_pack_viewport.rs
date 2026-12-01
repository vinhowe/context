//! Integration tests for Milestone M2a-1:
//! Full Figma viewport frame packing (`pack_viewport.rs`), rotated sub-rect pivots & Slug
//! `mat2x2`, linear RGB / OKLCH / `srgb_to_linear` colors, `inspect_viewport()` alignment,
//! `select.rs` / `selection_style.rs` / `geometry.rs` `LayoutRuntime` cache wiring,
//! `take_needs_redraw()` preservation, and `<= 2.0ms` worst-case `prepare_frame` budget.

use canvas_engine::{
    CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_INK, DRAW_OP_RECT,
    GLYPH_FLOATS_PER_INSTANCE, InputModality, RECT_FLOATS_PER_INSTANCE, ToolMode, WidgetCreateSpec,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardChrome, CardStyle, ClientId, ClientKind, Command, ConnectorCap,
    ConnectorEndpoint, EphemeralScene, InkPointDelta, InkStroke, InputEvent, MediaSource, Node,
    NodeId, NodeKind, PeerPresence, StylusSample, SyncServerMsg, TextFont, TextSizing,
};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Instant;

fn assets_fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts")
}

fn load_engine_with_all_fonts(board: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId(board.to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).ok();
    assert!(loaded.is_some_and(|n| n >= 30));
    engine
}

#[derive(Debug, Clone, Copy)]
#[expect(dead_code, reason = "test decoder mirrors full GPU rect layout")]
struct UnpackedRect {
    origin_rel_x: f32,
    origin_rel_y: f32,
    width: f32,
    height: f32,
    r: f32,
    g: f32,
    b: f32,
    a: f32,
    corner_radius: f32,
    rotation_rad: f32,
    stroke_width: f32,
    stroke_mode: f32,
}

fn unpack_rects(rect_floats: &[f32]) -> Vec<UnpackedRect> {
    rect_floats
        .chunks_exact(RECT_FLOATS_PER_INSTANCE)
        .filter_map(|c| {
            Some(UnpackedRect {
                origin_rel_x: *c.first()?,
                origin_rel_y: *c.get(1)?,
                width: *c.get(2)?,
                height: *c.get(3)?,
                r: *c.get(4)?,
                g: *c.get(5)?,
                b: *c.get(6)?,
                a: *c.get(7)?,
                corner_radius: *c.get(8)?,
                rotation_rad: *c.get(9)?,
                stroke_width: *c.get(10)?,
                stroke_mode: *c.get(11)?,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Copy)]
#[expect(dead_code, reason = "test decoder mirrors full GPU glyph layout")]
struct UnpackedGlyph {
    origin_rel_x: f32,
    origin_rel_y: f32,
    m00: f32,
    m01: f32,
    m10: f32,
    m11: f32,
    r: f32,
    g: f32,
    b: f32,
    a: f32,
}

fn unpack_glyphs(glyph_floats: &[f32]) -> Vec<UnpackedGlyph> {
    glyph_floats
        .chunks_exact(GLYPH_FLOATS_PER_INSTANCE)
        .filter_map(|c| {
            Some(UnpackedGlyph {
                origin_rel_x: *c.first()?,
                origin_rel_y: *c.get(1)?,
                m00: *c.get(2)?,
                m01: *c.get(3)?,
                m10: *c.get(4)?,
                m11: *c.get(5)?,
                r: *c.get(6)?,
                g: *c.get(7)?,
                b: *c.get(8)?,
                a: *c.get(9)?,
            })
        })
        .collect()
}

#[expect(clippy::cast_possible_truncation, reason = "non-neg op span")]
#[expect(clippy::cast_sign_loss, reason = "clamped >= 0")]
fn unpack_draw_ops(draw_ops: &[f32]) -> Vec<(f32, usize, usize)> {
    let idx = |v: f32| v.max(0.0) as usize;
    draw_ops
        .chunks_exact(DRAW_OP_FLOATS)
        .filter_map(|op| Some((*op.first()?, idx(*op.get(1)?), idx(*op.get(2)?))))
        .collect()
}

fn approx_eq(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-4
}

fn stylus(x: f64, y: f64, t_ms: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: t_ms,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn add_section(engine: &mut CanvasEngine, id: &str, bounds: Rect, title: &str, z: &str) -> NodeId {
    let nid = NodeId(id.to_owned());
    let res = engine.dispatch(&Command::CreateNode {
        node: Node {
            id: nid.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: z.to_owned(),
            kind: NodeKind::Section {
                title: title.to_owned(),
                fill: Oklch {
                    l: 0.85,
                    c: 0.08,
                    h: 220.0,
                    a: 0.14,
                },
            },
            extra: BTreeMap::new(),
        },
        agent_turn: None,
    });
    assert!(res.is_ok());
    nid
}

fn add_bound_connector(
    engine: &mut CanvasEngine,
    id_and_z: (&str, &str),
    from: &NodeId,
    to: &NodeId,
    label: &str,
) -> NodeId {
    let (id, z) = id_and_z;
    let nid = NodeId(id.to_owned());
    let res = engine.dispatch(&Command::CreateNode {
        node: Node {
            id: nid.clone(),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 80.0, 40.0),
            rotation_rad: 0.0,
            z_order: z.to_owned(),
            kind: NodeKind::Connector {
                start: ConnectorEndpoint::Bound {
                    node_id: from.clone(),
                    anchor: Vec2::new(1.0, 0.5),
                },
                end: ConnectorEndpoint::Bound {
                    node_id: to.clone(),
                    anchor: Vec2::new(0.0, 0.5),
                },
                color: Oklch {
                    l: 0.55,
                    c: 0.14,
                    h: 250.0,
                    a: 1.0,
                },
                width: 2.0,
                start_cap: ConnectorCap::None,
                end_cap: ConnectorCap::Arrow,
                label: Some(label.to_owned()),
            },
            extra: BTreeMap::new(),
        },
        agent_turn: None,
    });
    assert!(res.is_ok());
    nid
}

fn seed_mixed_scene(engine: &mut CanvasEngine) -> Result<(NodeId, NodeId, NodeId), String> {
    let sec_id = add_section(
        engine,
        "sec-1",
        Rect::new(40.0, 60.0, 420.0, 320.0),
        "Algebra & Proofs",
        "a000001",
    );
    let card_id = engine
        .create_styled_card(
            Rect::new(60.0, 100.0, 340.0, 240.0),
            "# Proof\nUse `x + y`:\n\n---\n\n$$\\frac{a}{b} = \\sqrt{c}$$\n\n$$\\badcmd$$",
            CardStyle {
                font: TextFont::Serif,
                chrome: CardChrome::Card,
                sizing: TextSizing::Fixed,
                ..CardStyle::default()
            },
        )
        .map_err(|e| format!("{e:?}"))?;
    let loose_id = engine
        .create_styled_card(
            Rect::new(480.0, 100.0, 220.0, 70.0),
            "Loose note label",
            CardStyle {
                chrome: CardChrome::Loose,
                sizing: TextSizing::AutoHeight,
                ..CardStyle::default()
            },
        )
        .map_err(|e| format!("{e:?}"))?;
    let conn_id = add_bound_connector(
        engine,
        ("conn-1", "a000010"),
        &card_id,
        &loose_id,
        "implies",
    );
    engine
        .dispatch(&Command::CreateNode {
            node: Node {
                id: NodeId("media-1".to_owned()),
                parent: None,
                bounds: Rect::new(480.0, 220.0, 200.0, 140.0),
                rotation_rad: 0.0,
                z_order: "a000011".to_owned(),
                kind: NodeKind::Media {
                    source: MediaSource::Image {
                        blob: BlobHash("a".repeat(64)),
                        mime: "image/png".to_owned(),
                    },
                    is_locked: false,
                },
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;
    let w_preview = engine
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
        .map_err(|e| format!("{e:?}"))?;
    let w_error = engine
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
        .map_err(|e| format!("{e:?}"))?;
    engine.update_widget_runtime(&w_error, None, Some("Sandbox crashed".to_owned()));
    Ok((sec_id, conn_id, w_preview))
}

fn assert_ops_coalesced(ops: &[(f32, usize, usize)]) {
    for pair in ops.windows(2) {
        if let (Some(a), Some(b)) = (pair.first(), pair.get(1))
            && (approx_eq(a.0, DRAW_OP_RECT) || approx_eq(a.0, DRAW_OP_GLYPH))
        {
            assert!(!approx_eq(a.0, b.0), "draw ops must coalesce: {ops:?}");
        }
    }
}

fn assert_mixed_scene_frame(frame: &canvas_engine::GpuFrame<'_>) {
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
fn pack_viewport_covers_sections_cards_loose_math_connectors_widgets_media_and_z_order()
-> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-layers");
    let viewport = Vec2::new(1440.0, 900.0);
    let (sec_id, conn_id, w_preview) = seed_mixed_scene(&mut engine)?;

    let frame = engine.prepare_frame(viewport);
    assert_mixed_scene_frame(&frame);
    let base_rects = frame.rect_count();

    engine.set_editing_section(Some(sec_id));
    engine.set_editing_connector(Some(conn_id));
    let _ = engine.begin_widget_interaction(&w_preview);
    assert!(engine.prepare_frame(viewport).rect_count() < base_rects);
    Ok(())
}

#[test]
#[expect(clippy::cast_possible_truncation, reason = "GPU mat2x2 uses f32")]
fn pack_viewport_rotates_subrects_around_center_and_applies_glyph_mat2x2() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-rotation");
    let angle = std::f64::consts::FRAC_PI_4;
    let card_id = engine
        .create_styled_card(
            Rect::new(200.0, 200.0, 280.0, 160.0),
            "Title `code` line\n\n---",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;
    let mut node = engine
        .doc()
        .nodes
        .get(&card_id)
        .cloned()
        .ok_or_else(|| "missing card".to_owned())?;
    node.rotation_rad = angle;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![node],
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    let frame = engine.prepare_frame(Vec2::new(1000.0, 800.0));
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
        .ok_or_else(|| "missing rotated card surface".to_owned())?;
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
    Ok(())
}

#[test]
fn pack_viewport_converts_ratex_srgb_and_theme_oklch_to_linear_rgb() {
    let mut engine = load_engine_with_all_fonts("m2a-colors");
    assert!(
        engine
            .create_styled_card(
                Rect::new(100.0, 100.0, 300.0, 180.0),
                "$$\\color{#ff8040}{\\frac{a}{b}}$$",
                CardStyle::default(),
            )
            .is_ok()
    );

    engine.set_theme_dark(false);
    let light = engine.prepare_frame(Vec2::new(1000.0, 800.0));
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

    engine.set_theme_dark(true);
    let dark = engine.prepare_frame(Vec2::new(1000.0, 800.0));
    let dark_rects = unpack_rects(dark.rect_floats);
    assert!(
        dark_rects
            .iter()
            .find(|r| (r.width - 300.0).abs() < 0.5)
            .is_some_and(|r| r.r < 0.15 && r.g < 0.15 && r.b < 0.15)
    );
}

fn build_peer_presence(id: &str) -> PeerPresence {
    PeerPresence {
        client_id: ClientId(id.to_owned()),
        display_name: "Alice".to_owned(),
        is_agent: false,
        client_kind: ClientKind::Web,
        cursor: Some(Vec2::new(620.0, 320.0)),
        tool: "pen".to_owned(),
        hue: 210.0,
        wet_ink: Some(InkStroke {
            origin: Vec2::new(400.0, 400.0),
            created_at_ms: 100,
            color: Oklch {
                l: 0.55,
                c: 0.16,
                h: 210.0,
                a: 1.0,
            },
            base_width: 3.0,
            points: vec![
                InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
                InkPointDelta {
                    dx: 60.0,
                    dy: 30.0,
                    dt_ms: 16,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                },
            ],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        ephemeral: Some(EphemeralScene::default()),
    }
}

#[test]
fn pack_viewport_selection_chrome_modalities_gestures_and_peer_cursors() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-chrome");
    let viewport = Vec2::new(1280.0, 800.0);
    let card_a = engine
        .create_styled_card(
            Rect::new(100.0, 120.0, 200.0, 120.0),
            "Alpha",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;
    engine
        .create_styled_card(
            Rect::new(500.0, 120.0, 200.0, 120.0),
            "Beta",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;

    engine.select_pointer_down(Vec2::new(160.0, 160.0), false);
    engine.select_pointer_up(Vec2::new(160.0, 160.0));
    engine.update_hover_screen(Vec2::new(560.0, 160.0));

    engine.set_input_modality(InputModality::Fine);
    let fine_rects = unpack_rects(engine.prepare_frame(viewport).rect_floats);
    assert_eq!(
        fine_rects
            .iter()
            .filter(|r| (r.width - 8.0).abs() < 0.5
                && (r.height - 8.0).abs() < 0.5
                && approx_eq(r.stroke_mode, 0.0))
            .count(),
        4
    );

    engine.set_input_modality(InputModality::Coarse);
    let coarse = engine.prepare_frame(viewport);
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

    let _ = engine.begin_editing_node(&card_a);
    assert!(engine.prepare_frame(viewport).rect_count() < coarse_count);
    engine.end_editing();

    engine.set_tool_mode(ToolMode::Lasso);
    engine.handle_input(&InputEvent::PointerDown(stylus(80.0, 80.0, 10)));
    engine.handle_input(&InputEvent::PointerMove(vec![
        stylus(340.0, 80.0, 20),
        stylus(340.0, 280.0, 30),
        stylus(80.0, 280.0, 40),
    ]));
    assert!(engine.prepare_frame(viewport).ink_segment_count() >= 4);
    engine.handle_input(&InputEvent::PointerUp(stylus(80.0, 280.0, 50)));

    assert!(engine.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![build_peer_presence("peer-2")],
    }));
    let _ = engine.step_presence(0.016);
    let peer_frame = engine.prepare_frame(viewport);
    let peer_ops = unpack_draw_ops(peer_frame.draw_ops);
    assert!(
        peer_ops
            .last()
            .is_some_and(|op| approx_eq(op.0, DRAW_OP_GLYPH))
    );
    assert!(peer_frame.ink_segment_count() > 0);
    Ok(())
}

#[test]
#[expect(clippy::cast_possible_truncation, reason = "GPU bounds use f32")]
fn inspect_viewport_aligns_with_section_header_culling_and_connector_label_pills() {
    let mut engine = load_engine_with_all_fonts("m2a-inspect");
    let viewport = Vec2::new(1000.0, 800.0);
    let _ = add_section(
        &mut engine,
        "sec-hdr-only",
        Rect::new(100.0, 815.0, 300.0, 200.0),
        "Edge Header",
        "a000001",
    );
    assert!(
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: NodeId("conn-inspect".to_owned()),
                    parent: None,
                    bounds: Rect::new(200.0, 200.0, 200.0, 40.0),
                    rotation_rad: 0.0,
                    z_order: "a000002".to_owned(),
                    kind: NodeKind::Connector {
                        start: ConnectorEndpoint::Free {
                            pos: Vec2::new(200.0, 200.0),
                        },
                        end: ConnectorEndpoint::Free {
                            pos: Vec2::new(400.0, 200.0),
                        },
                        color: Oklch {
                            l: 0.5,
                            c: 0.1,
                            h: 240.0,
                            a: 1.0,
                        },
                        width: 2.0,
                        start_cap: ConnectorCap::None,
                        end_cap: ConnectorCap::Arrow,
                        label: Some("depends on".to_owned()),
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .is_ok()
    );

    let inspect = engine.inspect_viewport_with(viewport, 1.0);
    assert_eq!(inspect.sections.len(), 1);
    let expected_pill_w = inspect
        .connectors
        .first()
        .and_then(|c| c.label_width)
        .unwrap_or(0.0) as f32;
    assert!(expected_pill_w > 0.0);

    let rects = unpack_rects(engine.prepare_frame(viewport).rect_floats);
    assert!(
        rects
            .iter()
            .any(|r| (r.width - expected_pill_w).abs() < 0.25 && approx_eq(r.stroke_mode, 1.0))
    );
    assert!(rects.iter().any(|r| (r.corner_radius - 14.0).abs() < 0.1));
}

#[test]
fn select_style_and_geometry_reuse_layout_cache_and_preserve_needs_redraw() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-cache");
    let viewport = Vec2::new(1280.0, 800.0);
    engine
        .create_styled_card(
            Rect::new(120.0, 120.0, 240.0, 140.0),
            "# Heading\n\nBody text with $\\alpha + \\beta$",
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;

    let _ = engine.prepare_frame(viewport);
    let (hits_before, misses_before, entries_before) = engine.layout_cache_stats();
    assert!(entries_before >= 1);

    engine.update_hover_screen(Vec2::new(200.0, 180.0));
    engine.select_pointer_down(Vec2::new(200.0, 180.0), false);
    engine.select_pointer_move(Vec2::new(240.0, 200.0), false);
    engine.select_pointer_up(Vec2::new(240.0, 200.0));
    let _ = engine.prepare_frame(viewport);
    let (hits_after_drag, misses_after_drag, _) = engine.layout_cache_stats();
    assert!(hits_after_drag > hits_before);
    assert_eq!(misses_after_drag, misses_before);

    engine.set_selection_font(TextFont::Mono);
    let _ = engine.prepare_frame(viewport);
    let _ = engine.take_needs_redraw();
    let extra_font = std::fs::read(assets_fonts_dir().join("dm-sans-latin-wght-normal.ttf"))
        .map_err(|e| format!("{e}"))?;
    assert!(engine.register_font("dm-sans-extra".to_owned(), extra_font));
    assert!(engine.needs_redraw());
    let _ = engine.prepare_frame(viewport);
    assert!(engine.needs_redraw());
    assert!(engine.take_needs_redraw());
    assert!(!engine.needs_redraw());

    let slug_epoch_before = engine.prepare_frame(viewport).slug_epoch;
    let (_, misses_zoom_before, _) = engine.layout_cache_stats();
    engine.handle_input(&InputEvent::Pan {
        delta: Vec2::new(-80.0, 40.0),
    });
    engine.handle_input(&InputEvent::Zoom {
        factor: 1.5,
        screen_anchor: Vec2::new(640.0, 400.0),
    });
    let zoomed_slug_epoch = engine.prepare_frame(viewport).slug_epoch;
    let (_, misses_zoom_after, _) = engine.layout_cache_stats();
    assert_eq!(zoomed_slug_epoch, slug_epoch_before);
    assert_eq!(misses_zoom_after, misses_zoom_before);
    Ok(())
}

#[test]
fn prepare_frame_worst_case_mixed_viewport_stays_within_two_ms_budget() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-perf");
    let viewport = Vec2::new(1440.0, 900.0);

    for s in 0..4 {
        let _ = add_section(
            &mut engine,
            &format!("sec-{s}"),
            Rect::new(f64::from(s) * 340.0 + 10.0, 10.0, 320.0, 860.0),
            &format!("Section {s}"),
            &format!("a00000{s}"),
        );
    }
    let mut card_ids = Vec::with_capacity(60);
    for i in 0..60 {
        let col = f64::from(i % 10);
        let row = f64::from(i / 10);
        let md = format!(
            "# Card {i}\nUse `x_{i}` and **bold** text.\n\n$$\\frac{{a_{i}}}{{b_{i}}} + \\sum_{{k=1}}^n k^2$$"
        );
        let id = engine
            .create_styled_card(
                Rect::new(20.0 + col * 138.0, 50.0 + row * 138.0, 130.0, 125.0),
                &md,
                CardStyle::default(),
            )
            .map_err(|e| format!("{e:?}"))?;
        card_ids.push(id);
    }
    for c in 0..4usize {
        if let (Some(a), Some(b)) = (card_ids.get(c * 2), card_ids.get(c * 2 + 1)) {
            let _ = add_bound_connector(
                &mut engine,
                (&format!("conn-{c}"), &format!("z00000{c}")),
                a,
                b,
                &format!("edge {c}"),
            );
        }
    }

    assert!(engine.prepare_frame(viewport).glyph_count() > 200);
    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = Instant::now();
    for _ in 0..20 {
        let frame = engine.prepare_frame(viewport);
        assert!(frame.rect_count() >= 64);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 20.0;
    assert!(
        avg_ms <= 2.0,
        "mixed viewport prepare_frame average {avg_ms:.3}ms exceeded 2.0ms budget"
    );
    Ok(())
}

fn create_trailing_ink_node(engine: &mut CanvasEngine) -> Result<(), String> {
    engine
        .dispatch(&Command::CreateNode {
            node: Node {
                id: NodeId("trailing-ink".to_owned()),
                parent: None,
                bounds: Rect::new(500.0, 80.0, 80.0, 40.0),
                rotation_rad: 0.0,
                z_order: "z999999".to_owned(),
                kind: NodeKind::Ink(InkStroke {
                    origin: Vec2::new(500.0, 80.0),
                    created_at_ms: 1,
                    color: Oklch::new(0.5, 0.2, 30.0, 1.0),
                    base_width: 3.0,
                    points: vec![
                        InkPointDelta {
                            dx: 0.0,
                            dy: 0.0,
                            dt_ms: 0,
                            pressure: 0.5,
                            tilt_x: 0.0,
                            tilt_y: 0.0,
                        },
                        InkPointDelta {
                            dx: 60.0,
                            dy: 20.0,
                            dt_ms: 10,
                            pressure: 0.5,
                            tilt_x: 0.0,
                            tilt_y: 0.0,
                        },
                    ],
                    ocr_text: None,
                    ocr_confidence: None,
                    ocr_lang: None,
                    ocr_updated_at_ms: None,
                }),
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))
}

#[test]
fn prepare_frame_packs_math_rects_and_math_strokes_in_card_z_order() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-math-decor");
    let vp = Vec2::new(1280.0, 800.0);
    let md = r"$$\colorbox{yellow}{x} + \cancel{y} + \oiint_S F$$";
    let card_id = engine
        .create_styled_card(
            Rect::new(60.0, 80.0, 360.0, 140.0),
            md,
            CardStyle::default(),
        )
        .map_err(|e| format!("{e:?}"))?;
    let laid = engine.layout_card(md, 360.0, &CardStyle::default());
    assert!(!laid.math_rects.is_empty());
    assert!(laid.math_strokes.len() >= 10);
    create_trailing_ink_node(&mut engine)?;

    let frame = engine.prepare_frame(vp);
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
        engine
            .inspect_viewport_with(vp, 1.0)
            .cards
            .iter()
            .any(|c| c.id == card_id.0)
    );
    Ok(())
}

#[test]
fn fixed_card_vertical_overflow_preserves_fixed_bounds_and_packs_surface() -> Result<(), String> {
    let mut engine = load_engine_with_all_fonts("m2a-fixed-overflow");
    let vp = Vec2::new(1000.0, 800.0);
    let lines = (1..=10)
        .map(|i| format!("Line {i}"))
        .collect::<Vec<_>>()
        .join("\n\n");
    let fixed_style = CardStyle {
        sizing: TextSizing::Fixed,
        ..CardStyle::default()
    };
    let card_id = engine
        .create_styled_card(Rect::new(40.0, 60.0, 160.0, 60.0), &lines, fixed_style)
        .map_err(|e| format!("{e:?}"))?;

    let laid = engine.layout_card(&lines, 160.0, &fixed_style);
    assert!((laid.size_width - 160.0).abs() < 1e-6);
    assert!(
        laid.size_height > 60.0,
        "expected overflowing fixed layout height > 60.0, got {}",
        laid.size_height
    );
    assert!(laid.runs.len() >= 10);

    let insp = engine.inspect_viewport_with(vp, 1.0);
    let card_insp = insp
        .cards
        .iter()
        .find(|c| c.id == card_id.0)
        .ok_or_else(|| "missing fixed card inspection".to_owned())?;
    assert!((card_insp.width - 160.0).abs() < 1e-6);
    assert!((card_insp.height - 60.0).abs() < 1e-6);

    let frame = engine.prepare_frame(vp);
    let rects = unpack_rects(frame.rect_floats);
    assert!(
        rects
            .iter()
            .any(|r| (r.width - 160.0).abs() < 0.25 && (r.height - 60.0).abs() < 0.25),
        "expected fixed 160x60 card surface rect in rect_floats"
    );
    assert!(frame.glyph_count() >= 40);
    Ok(())
}
