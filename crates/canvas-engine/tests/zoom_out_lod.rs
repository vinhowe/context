//! Integration tests for zoom-out visual continuity across all 3 orthogonal LOD layers:
//! 1. Smooth Slug glyph -> per-line SDF pill bar cross-fade ("greeking") for loose text & cards.
//! 2. Preserving mipmapped thumbnails + greeked bars on tiny link unfurls and section headers.
//! 3. Zero-CPU 2x2 hierarchical tile downsampling in `TilePyramid` when zooming out from cached children.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

use canvas_engine::frame::tile_pyramid::TILE_QUAD_FLOATS;
use canvas_engine::frame::{GLYPH_FLOATS_PER_INSTANCE, RECT_FLOATS_PER_INSTANCE};
use canvas_engine::{CanvasEngine, LinkUnfurlMeta};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BoardId, CardChrome, CardStyle, InkPointDelta, InkStroke, Node, NodeId, NodeKind,
    NodeOp, SyncServerMsg, TextSizing,
};
use canvas_sync::Utf16Splice;
use std::collections::BTreeMap;

fn load_dm_sans(engine: &mut CanvasEngine) {
    let sans_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    let bytes = std::fs::read(&sans_path).expect("dm-sans font");
    engine.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
}

fn seed_loose_text(text: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId("zoom-lod-text".into()));
    load_dm_sans(&mut engine);
    let node_id = NodeId("loose_1".into());
    let text_key = "text_loose_1".to_owned();
    let style = CardStyle {
        chrome: CardChrome::Loose,
        sizing: TextSizing::AutoWidth,
        base_font_size: 14.0,
        ..CardStyle::default()
    };
    let node = Node {
        id: node_id.clone(),
        parent: None,
        bounds: Rect::new(40.0, 40.0, 220.0, 44.0),
        rotation_rad: 0.0,
        z_order: "a000001".into(),
        kind: NodeKind::Card {
            text_key,
            fill: Oklch::new(0.0, 0.0, 0.0, 0.0),
            style,
        },
        extra: BTreeMap::new(),
    };
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(node)],
        inverse: Vec::new(),
        agent_turn: None,
    });
    let _ = engine.apply_text_splice(
        &node_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: text.to_owned(),
        },
        text.encode_utf16().count(),
    );
    engine
}

#[test]
fn loose_text_cross_fades_into_greeked_bars_instead_of_vanishing_at_macro_zoom() {
    let mut engine = seed_loose_text("Hello infinite canvas\nSecond line of notes");

    // 100% zoom (14 CSS px): full Slug glyphs, zero greeked bars.
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 1.0,
    };
    let (glyphs_full, rects_full) = {
        let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
        (
            frame.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE,
            frame.rect_floats.len() / RECT_FLOATS_PER_INSTANCE,
        )
    };
    assert!(glyphs_full > 10, "expected Slug glyphs at 100% zoom");
    assert_eq!(
        rects_full, 0,
        "loose text should not emit bars at 100% zoom"
    );

    // Transition band (~2.52 CSS px): both fading Slug glyphs and fading-in greeked bars.
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.18,
    };
    let (glyphs_mid, rects_mid) = {
        let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
        (
            frame.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE,
            frame.rect_floats.len() / RECT_FLOATS_PER_INSTANCE,
        )
    };
    assert!(glyphs_mid > 0, "expected glyphs during cross-fade band");
    assert!(
        rects_mid >= 2,
        "expected per-line greeked bars during cross-fade band"
    );

    // Macro zoom (~1.12 CSS px, below old 2.0px hard drop): 0 glyphs, >= 2 greeked line bars.
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.08,
    };
    let (glyphs_macro, rects_macro) = {
        let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
        (
            frame.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE,
            frame.rect_floats.len() / RECT_FLOATS_PER_INSTANCE,
        )
    };
    assert_eq!(glyphs_macro, 0, "macro zoom should drop costly Slug glyphs");
    assert!(
        rects_macro >= 2,
        "loose text must remain visible as greeked line bars at macro zoom (got {rects_macro})"
    );
}

#[test]
fn link_unfurl_preserves_mipmapped_thumbnail_and_greeked_text_below_32px() {
    let mut engine = CanvasEngine::new(BoardId("zoom-lod-unfurl".into()));
    load_dm_sans(&mut engine);
    let id = engine
        .create_link_unfurl(
            "https://example.com/article",
            Some(Vec2::new(160.0, 120.0)),
            LinkUnfurlMeta {
                title: Some("An Article Title".into()),
                description: Some("Summary text that should greek cleanly.".into()),
                provider: Some("Example".into()),
                ..Default::default()
            },
        )
        .expect("create unfurl");
    assert!(engine.update_link_unfurl(
        &id,
        LinkUnfurlMeta {
            title: Some("An Article Title".into()),
            description: Some("Summary text that should greek cleanly.".into()),
            provider: Some("Example".into()),
            thumbnail_blob: Some("a".repeat(64)),
            thumbnail_mime: Some("image/webp".into()),
            favicon_blob: None,
            favicon_mime: None,
            size: None,
        },
    ));
    // Zoom out so the small unfurl is < 32x24 CSS px on screen.
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.08,
    };
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(
        !frame.image_quad_floats.is_empty(),
        "mipmapped link unfurl thumbnail must stay visible below 32x24px"
    );
    assert!(
        frame.rect_floats.len() / RECT_FLOATS_PER_INSTANCE >= 2,
        "link unfurl must emit greeked text bars in addition to its card background"
    );
}

#[test]
fn section_header_title_greeks_instead_of_vanishing_when_pill_shrinks() {
    let mut engine = CanvasEngine::new(BoardId("zoom-lod-section".into()));
    let node = Node {
        id: NodeId("sec_1".into()),
        parent: None,
        bounds: Rect::new(100.0, 100.0, 600.0, 400.0),
        rotation_rad: 0.0,
        z_order: "a000001".into(),
        kind: NodeKind::Section {
            title: "Architecture Notes".into(),
            fill: Oklch::new(0.92, 0.02, 240.0, 1.0),
            is_hidden: false,
        },
        extra: BTreeMap::new(),
    };
    let _ = engine.sync.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(node)],
        inverse: Vec::new(),
        agent_turn: None,
    });
    // Zoom far enough out that section header height < 8px (but >= 2px).
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.15,
    };
    let frame_with_title = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let rects_with_title = frame_with_title.rect_floats.len() / RECT_FLOATS_PER_INSTANCE;
    let glyphs_with_title = frame_with_title.glyph_floats.len() / GLYPH_FLOATS_PER_INSTANCE;
    assert!(
        rects_with_title >= 3 || glyphs_with_title > 0,
        "section header should render either glyphs or a greeked title bar at macro zoom"
    );
}

fn make_ink(idx: u32, x: f64, y: f64) -> Node {
    let mut points = Vec::with_capacity(10);
    for j in 0..10_u16 {
        points.push(InkPointDelta {
            dx: if j == 0 { 0.0 } else { 4.0 },
            dy: if j == 0 {
                0.0
            } else {
                (f32::from(j) * 0.4).sin() * 2.5
            },
            dt_ms: 8,
            pressure: 0.6,
            tilt_x: 0.0,
            tilt_y: 0.0,
        });
    }
    Node {
        id: NodeId(format!("ds_{idx:05}")),
        parent: None,
        bounds: Rect::new(x - 4.0, y - 8.0, 48.0, 16.0),
        rotation_rad: 0.0,
        z_order: format!("a_{idx:05}"),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(x, y),
            created_at_ms: i64::from(idx),
            color: Oklch::new(0.3, 0.08, 220.0, 1.0),
            base_width: 4.0,
            points,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

#[test]
fn tile_pyramid_downsamples_from_ready_children_when_zooming_out() {
    let mut engine = CanvasEngine::new(BoardId("tile-downsample".into()));
    // Seed 600 strokes spread across the 4 child quadrants of level-1 tile (tx=0, ty=0):
    // world [0..1024, 0..1024] -> children at level 0 are (0,0), (1,0), (0,1), (1,1) each 512x512.
    let mut nodes = Vec::with_capacity(600);
    for i in 0..600_u32 {
        let x = f64::from(i % 25) * 40.0 + 16.0;
        let y = f64::from(i / 25) * 40.0 + 16.0;
        nodes.push(make_ink(i, x, y));
    }
    let _ = engine.receive_sync_msg(SyncServerMsg::Snapshot {
        board_id: BoardId("tile-downsample".into()),
        server_seq: 1,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    });
    engine.set_tile_pool_capacity(64);

    // Phase 1: Bake all 4 level-0 tiles covering [0..1024, 0..1024] at zoom=1.0, dpr=1.0.
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 1.0,
    };
    for _ in 0..8 {
        let _ = engine.prepare_frame(Vec2::new(1024.0, 1024.0));
        let count = engine.pending_tile_bake_count();
        for b in 0..count {
            let bake = engine.prepare_tile_bake_frame(b).expect("vector bake");
            assert!(
                bake.tile_composite_floats.is_empty(),
                "cold fine tile bake should use vector path"
            );
        }
        if count == 0
            && engine
                .prepare_frame(Vec2::new(1024.0, 1024.0))
                .tile_composite_floats
                .len()
                >= 4 * TILE_QUAD_FLOATS
        {
            break;
        }
    }

    // Phase 2: Zoom out 2x to level 1 (zoom=0.5, viewport=512x512 covers exact world [0..1024, 0..1024]).
    engine.camera = Camera {
        origin: Vec2::new(0.0, 0.0),
        zoom: 0.5,
    };
    let _ = engine.prepare_frame(Vec2::new(512.0, 512.0));
    let pending = engine.pending_tile_bake_count();
    assert!(
        pending >= 1,
        "expected parent level-1 tile bake to be scheduled"
    );

    let bake = engine.prepare_tile_bake_frame(0).expect("downsample bake");
    assert_eq!(
        bake.tile_composite_floats.len(),
        4 * TILE_QUAD_FLOATS,
        "parent tile should downsample all 4 ready child layers"
    );
    assert!(
        bake.draw_ops.is_empty() && bake.ink_floats.is_empty() && bake.rect_floats.is_empty(),
        "2x2 GPU downsample must perform zero CPU vector packing"
    );
    // Verify parent layer is never one of its own sampled child layers (no read/write hazard).
    for q in 0..4 {
        let child_layer = bake.tile_composite_floats[q * TILE_QUAD_FLOATS + 8];
        assert!(
            (child_layer - f32::from(bake.layer)).abs() > 0.5,
            "parent tile layer must never alias a sampled child layer"
        );
    }
}
