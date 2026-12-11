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

mod common;

use canvas_engine::LinkUnfurlMeta;
use canvas_engine::frame::tile_pyramid::TILE_QUAD_FLOATS;
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, CardChrome, CardStyle, InkPointDelta, InkStroke, Node, NodeId, NodeKind,
    SyncServerMsg, TextSizing,
};
use canvas_sync::Utf16Splice;
use common::{TestBoard, VP, assets_fonts_dir};

fn load_dm_sans(board: &mut TestBoard) {
    let bytes = std::fs::read(assets_fonts_dir().join("dm-sans-latin-wght-normal.ttf")).unwrap();
    board.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
}

#[test]
fn loose_text_cross_fades_into_greeked_bars_instead_of_vanishing_at_macro_zoom() {
    let mut board = TestBoard::new("zoom-lod-text");
    load_dm_sans(&mut board);
    let text = "Hello infinite canvas\nSecond line of notes";
    let node_id = NodeId("loose_1".into());
    board.insert_nodes(vec![Node::new(
        node_id.clone(),
        Rect::new(40.0, 40.0, 220.0, 44.0),
        "a000001",
        NodeKind::Card {
            text_key: "text_loose_1".to_owned(),
            fill: Oklch::new(0.0, 0.0, 0.0, 0.0),
            style: CardStyle {
                chrome: CardChrome::Loose,
                sizing: TextSizing::AutoWidth,
                base_font_size: 14.0,
                ..CardStyle::default()
            },
        },
    )]);
    let _ = board.apply_text_splice(
        &node_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: text.to_owned(),
        },
        text.encode_utf16().count(),
    );

    // 100% zoom (14 CSS px): full Slug glyphs, zero greeked bars.
    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 1.0,
    };
    let f_full = board.prepare_frame(VP);
    assert!(
        f_full.glyph_count() > 10,
        "expected Slug glyphs at 100% zoom"
    );
    assert_eq!(
        f_full.rect_count(),
        0,
        "loose text should not emit bars at 100% zoom"
    );

    // Transition band (~2.52 CSS px): both fading Slug glyphs and fading-in greeked bars.
    board.camera.zoom = 0.18;
    let f_mid = board.prepare_frame(VP);
    assert!(
        f_mid.glyph_count() > 0,
        "expected glyphs during cross-fade band"
    );
    assert!(
        f_mid.rect_count() >= 2,
        "expected per-line greeked bars during cross-fade band"
    );

    // Macro zoom (~1.12 CSS px, below old 2.0px hard drop): 0 glyphs, >= 2 greeked line bars.
    board.camera.zoom = 0.08;
    let f_macro = board.prepare_frame(VP);
    assert_eq!(
        f_macro.glyph_count(),
        0,
        "macro zoom should drop costly Slug glyphs"
    );
    assert!(
        f_macro.rect_count() >= 2,
        "loose text must remain visible as greeked line bars at macro zoom (got {})",
        f_macro.rect_count()
    );
}

#[test]
fn link_unfurl_preserves_mipmapped_thumbnail_and_greeked_text_below_32px() {
    let mut board = TestBoard::new("zoom-lod-unfurl");
    load_dm_sans(&mut board);
    let id = board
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
    assert!(board.update_link_unfurl(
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
    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 0.08,
    };
    let frame = board.prepare_frame(VP);
    assert!(
        !frame.image_quad_floats.is_empty(),
        "mipmapped link unfurl thumbnail must stay visible below 32x24px"
    );
    assert!(
        frame.rect_count() >= 2,
        "link unfurl must emit greeked text bars in addition to its card background"
    );
}

#[test]
fn section_header_title_greeks_instead_of_vanishing_when_pill_shrinks() {
    let mut board = TestBoard::new("zoom-lod-section");
    board.insert_nodes(vec![Node::new(
        NodeId("sec_1".into()),
        Rect::new(100.0, 100.0, 600.0, 400.0),
        "a000001",
        NodeKind::section("Architecture Notes", Oklch::new(0.92, 0.02, 240.0, 1.0)),
    )]);
    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 0.15,
    };
    let frame = board.prepare_frame(VP);
    assert!(
        frame.rect_count() >= 3 || frame.glyph_count() > 0,
        "section header should render either glyphs or a greeked title bar at macro zoom"
    );
}

fn make_ink(idx: u32, x: f64, y: f64) -> Node {
    let points = (0..10_u16)
        .map(|j| {
            InkPointDelta::new(
                if j == 0 { 0.0 } else { 4.0 },
                if j == 0 {
                    0.0
                } else {
                    (f32::from(j) * 0.4).sin() * 2.5
                },
                8,
                0.6,
                0.0,
                0.0,
            )
        })
        .collect();
    Node::new(
        NodeId(format!("ds_{idx:05}")),
        Rect::new(x - 4.0, y - 8.0, 48.0, 16.0),
        format!("a_{idx:05}"),
        NodeKind::Ink(InkStroke::new(
            Vec2::new(x, y),
            i64::from(idx),
            Oklch::new(0.3, 0.08, 220.0, 1.0),
            4.0,
            points,
        )),
    )
}

#[test]
fn tile_pyramid_downsamples_from_ready_children_when_zooming_out() {
    let mut board = TestBoard::new("tile-downsample");
    let nodes = (0..600_u32)
        .map(|i| {
            make_ink(
                i,
                f64::from(i % 25) * 40.0 + 16.0,
                f64::from(i / 25) * 40.0 + 16.0,
            )
        })
        .collect();
    let _ = board.receive_sync_msg(SyncServerMsg::Snapshot {
        board_id: BoardId("tile-downsample".into()),
        server_seq: 1,
        nodes,
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    });
    board.set_tile_pool_capacity(64);

    // Phase 1: Bake all 4 level-0 tiles covering [0..1024, 0..1024] at zoom=1.0, dpr=1.0.
    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 1.0,
    };
    for _ in 0..8 {
        let _ = board.prepare_frame(Vec2::new(1024.0, 1024.0));
        let count = board.pending_tile_bake_count();
        for b in 0..count {
            let bake = board.prepare_tile_bake_frame(b).expect("vector bake");
            assert!(
                bake.tile_composite_floats.is_empty(),
                "cold fine tile bake should use vector path"
            );
        }
        if count == 0
            && board
                .prepare_frame(Vec2::new(1024.0, 1024.0))
                .tile_composite_floats
                .len()
                >= 4 * TILE_QUAD_FLOATS
        {
            break;
        }
    }

    // Phase 2: Zoom out 2x to level 1 (zoom=0.5, viewport=512x512 covers exact world [0..1024, 0..1024]).
    board.camera = Camera {
        origin: Vec2::ZERO,
        zoom: 0.5,
    };
    let _ = board.prepare_frame(Vec2::new(512.0, 512.0));
    assert!(
        board.pending_tile_bake_count() >= 1,
        "expected parent level-1 tile bake to be scheduled"
    );

    let bake = board.prepare_tile_bake_frame(0).expect("downsample bake");
    assert_eq!(
        bake.tile_composite_floats.len(),
        4 * TILE_QUAD_FLOATS,
        "parent tile should downsample all 4 ready child layers"
    );
    assert!(
        bake.draw_ops.is_empty() && bake.ink_floats.is_empty() && bake.rect_floats.is_empty(),
        "2x2 GPU downsample must perform zero CPU vector packing"
    );
    for q in 0..4 {
        let child_layer = bake.tile_composite_floats[q * TILE_QUAD_FLOATS + 8];
        assert!(
            (child_layer - f32::from(bake.layer)).abs() > 0.5,
            "parent tile layer must never alias a sampled child layer"
        );
    }
}
