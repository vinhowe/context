//! Integration tests for Milestone M4b:
//! `pack_media.rs` `DRAW_OP_IMAGE` packing, exact `z_order` interleaving & coalescing,
//! `Media` (`Image` + zoom/DPR-scaled `PdfPage`), `image_assets_epoch` stability/bumping,
//! unactivated `Widget` PNG snapshots + fallback isolation, `inspect.rs` PDF column & status
//! projection, Parent Addendum items, and `<= 2.0ms` `prepare_frame` budget.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    ActionId, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED,
    ImageAssetKind, MediaAssetStatus, WidgetCreateSpec,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BlobHash, Command, ConnectorEndpoint, MediaFrame, MediaSource, Node, NodeId, NodeKind,
};
use common::{
    TestBoard, VALID_TINY_PNG, make_ink_line, make_media_source, make_section_titled,
    unpack_draw_ops, unpack_image_quads,
};
use std::time::Instant;

fn media_node(id: &str, bounds: Rect, z: &str, source: MediaSource, locked: bool) -> Node {
    make_media_source(id, bounds, z, source, locked, None, MediaFrame::None)
}

#[test]
fn draw_op_image_exact_z_order_interleaving_and_coalescing() {
    let mut board = TestBoard::with_fonts("m4b-z-order");
    let nodes = vec![
        make_section_titled(
            "sec-1",
            Rect::new(10.0, 10.0, 800.0, 600.0),
            "Board",
            "a000001",
        ),
        media_node(
            "img-1",
            Rect::new(40.0, 40.0, 120.0, 90.0),
            "a000002",
            MediaSource::Image {
                blob: BlobHash("a".repeat(64)),
                mime: "image/png".to_owned(),
            },
            false,
        ),
        media_node(
            "img-2",
            Rect::new(180.0, 40.0, 120.0, 90.0),
            "a000003",
            MediaSource::Image {
                blob: BlobHash("b".repeat(64)),
                mime: "image/jpeg".to_owned(),
            },
            false,
        ),
        make_ink_line("ink-1", Vec2::new(40.0, 40.0), 80.0, 30.0, "a000004"),
        media_node(
            "pdf-locked",
            Rect::new(40.0, 160.0, 200.0, 260.0),
            "a000005",
            MediaSource::PdfPage {
                blob: BlobHash("c".repeat(64)),
                page_index: 0,
            },
            true,
        ),
        make_ink_line("ink-2", Vec2::new(50.0, 170.0), 80.0, 30.0, "a000006"),
    ];
    board
        .dispatch(&Command::replace(Vec::new(), nodes))
        .unwrap();

    let frame = board.prepare_frame(Vec2::new(1280.0, 800.0));
    let ops = unpack_draw_ops(frame.draw_ops);
    assert_eq!(frame.image_quad_count(), 3);

    let img_ops: Vec<_> = ops
        .iter()
        .enumerate()
        .filter(|(_, (kind, _, _))| (*kind - DRAW_OP_IMAGE).abs() < 0.5)
        .collect();
    assert_eq!(
        img_ops.len(),
        2,
        "expected 2 DRAW_OP_IMAGE ops: {img_ops:?}"
    );
    let (img0_idx, &(_, img0_start, img0_cnt)) = img_ops[0];
    let (img1_idx, &(_, img1_start, img1_cnt)) = img_ops[1];
    assert_eq!((img0_start, img0_cnt), (0, 2));
    assert_eq!((img1_start, img1_cnt), (2, 1));

    let ink_ops: Vec<_> = ops
        .iter()
        .enumerate()
        .filter(|(_, (kind, _, _))| (*kind - DRAW_OP_INK).abs() < 0.5)
        .collect();
    assert_eq!(ink_ops.len(), 2, "expected 2 DRAW_OP_INK ops: {ink_ops:?}");
    assert!(img0_idx < ink_ops[0].0);
    assert!(ink_ops[0].0 < img1_idx);
    assert!(img1_idx < ink_ops[1].0);
}

#[test]
fn media_image_and_pdf_target_px_scaling_clamped_and_flags() {
    let mut board = TestBoard::with_fonts("m4b-scale-flags");
    let sha_img = "1".repeat(64);
    let sha_pdf = "2".repeat(64);

    let rot_img = media_node(
        "img-rot",
        Rect::new(50.0, 50.0, 200.0, 100.0),
        "a000001",
        MediaSource::Image {
            blob: BlobHash(sha_img.clone()),
            mime: "image/png".to_owned(),
        },
        false,
    )
    .with_rotation(0.5);
    let huge_pdf = media_node(
        "pdf-huge",
        Rect::new(300.0, 50.0, 1500.0, 2000.0),
        "a000002",
        MediaSource::PdfPage {
            blob: BlobHash(sha_pdf.clone()),
            page_index: 3,
        },
        true,
    );
    let dup_img = media_node(
        "img-dup",
        Rect::new(80.0, 300.0, 200.0, 100.0),
        "a000003",
        MediaSource::Image {
            blob: BlobHash(sha_img.clone()),
            mime: "image/png".to_owned(),
        },
        false,
    );
    board
        .dispatch(&Command::replace(
            Vec::new(),
            vec![rot_img, huge_pdf, dup_img],
        ))
        .unwrap();

    board.set_dpr(2.0);
    board.camera.zoom = 2.0;
    board.set_media_asset_status(&sha_img, None, MediaAssetStatus::Loaded);
    board.set_media_asset_status(&sha_pdf, Some(3), MediaAssetStatus::Missing);

    let frame = board.prepare_frame(Vec2::new(4000.0, 4000.0));
    let quads = unpack_image_quads(frame.image_quad_floats);
    assert_eq!(quads.len(), 3);
    assert_eq!(frame.image_assets.len(), 2);
    let (q0, q1, q2) = (quads[0], quads[1], quads[2]);
    let (a0, a1) = (&frame.image_assets[0], &frame.image_assets[1]);

    assert_eq!(q0.texture_id, q2.texture_id);
    assert_eq!(q0.flags & 0x3, MediaAssetStatus::Loaded.as_u32());
    assert_eq!(q0.flags & IMAGE_FLAG_LOCKED, 0);
    assert!((q0.rotation_rad - 0.5).abs() < 1e-5);
    assert!((q0.corner_radius - 12.0).abs() < 1e-5);
    assert!((q0.tint_a - 1.0).abs() < 1e-5);
    assert_eq!(a0.kind, ImageAssetKind::MediaImage);
    assert_eq!((a0.target_px_w, a0.target_px_h), (800, 400));

    assert_eq!(q1.flags & 0x3, MediaAssetStatus::Missing.as_u32());
    assert_ne!(q1.flags & IMAGE_FLAG_LOCKED, 0);
    assert_ne!(q1.flags & IMAGE_FLAG_BORDER, 0);
    assert_eq!(a1.kind, ImageAssetKind::MediaPdfPage);
    assert_eq!(a1.page_index, Some(3));
    assert_eq!((a1.target_px_w, a1.target_px_h), (4096, 4096));
}

#[test]
fn image_assets_epoch_stable_on_pan_and_bumps_on_zoom_asset_empty_transitions() {
    let mut board = TestBoard::with_fonts("m4b-epoch");
    let vp = Vec2::new(1280.0, 800.0);

    let f0 = board.prepare_frame(vp);
    assert_eq!(f0.image_assets_epoch, 0);
    assert!(f0.image_assets.is_empty());

    board.insert(media_node(
        "m-1",
        Rect::new(200.0, 200.0, 240.0, 180.0),
        "a000001",
        MediaSource::Image {
            blob: BlobHash("3".repeat(64)),
            mime: "image/png".to_owned(),
        },
        false,
    ));

    let e1 = board.prepare_frame(vp).image_assets_epoch;
    assert!(e1 >= 1);

    board.camera.origin = Vec2::new(25.0, 15.0);
    assert_eq!(board.prepare_frame(vp).image_assets_epoch, e1);
    board.camera.origin = Vec2::new(-15.0, 30.0);
    assert_eq!(board.prepare_frame(vp).image_assets_epoch, e1);

    board.camera.zoom = 1.5;
    let e2 = board.prepare_frame(vp).image_assets_epoch;
    assert!(e2 > e1);

    board.insert(media_node(
        "m-2",
        Rect::new(500.0, 200.0, 200.0, 160.0),
        "a000002",
        MediaSource::PdfPage {
            blob: BlobHash("4".repeat(64)),
            page_index: 0,
        },
        false,
    ));
    let e3 = board.prepare_frame(vp).image_assets_epoch;
    assert!(e3 > e2);

    board
        .dispatch(&Command::replace(
            vec![NodeId("m-1".to_owned()), NodeId("m-2".to_owned())],
            Vec::new(),
        ))
        .unwrap();
    let f_empty = board.prepare_frame(vp);
    assert!(f_empty.image_assets.is_empty());
    assert!(f_empty.image_assets_epoch > e3);
}

#[test]
fn unactivated_widget_png_snapshot_emits_draw_op_image_and_falls_back_on_unsafe_or_error() {
    let mut board = TestBoard::with_fonts("m4b-widget-snap");
    let vp = Vec2::new(1280.0, 800.0);

    let w_png = board
        .create_widget(
            Rect::new(40.0, 40.0, 220.0, 160.0),
            WidgetCreateSpec {
                bundle_id: "ai.png".to_owned(),
                title: Some("PNG Widget".to_owned()),
                html: Some("<div>hi</div>".to_owned()),
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .unwrap();
    assert!(board.update_widget_runtime(&w_png, Some(VALID_TINY_PNG.to_owned()), None));

    let w_bad_svg = board.add_widget(Rect::new(300.0, 40.0, 220.0, 160.0), "ai.bad", "{}");
    let mut bad_node = board.node(&w_bad_svg).clone();
    if let NodeKind::Widget {
        snapshot_data_url, ..
    } = &mut bad_node.kind
    {
        *snapshot_data_url =
            Some("data:image/svg+xml;utf8,<svg><script>alert(1)</script></svg>".to_owned());
    }
    board.dispatch(&Command::update(vec![bad_node])).unwrap();

    let w_err = board.add_widget(Rect::new(560.0, 40.0, 220.0, 160.0), "ai.err", "{}");
    assert!(board.update_widget_runtime(
        &w_err,
        Some(VALID_TINY_PNG.to_owned()),
        Some("Crashed".to_owned()),
    ));

    let frame = board.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    assert_eq!(frame.image_assets.len(), 1);
    assert_eq!(frame.image_assets[0].kind, ImageAssetKind::WidgetSnapshot);
    let quads = unpack_image_quads(frame.image_quad_floats);
    assert_eq!(quads.len(), 1);
    assert_ne!(quads[0].flags & IMAGE_FLAG_BORDER, 0);

    let insp = board.inspect_viewport();
    assert!(
        insp.widgets
            .iter()
            .any(|w| w.id == w_png.0 && w.has_snapshot)
    );
    assert!(
        insp.widgets
            .iter()
            .any(|w| w.id == w_bad_svg.0 && !w.has_snapshot && w.status == "preview")
    );

    // Activating interaction keeps the resting PNG quad for zero-flash fade-in and sets
    // overlay_draw_op_start right after the widget so higher-z ink renders on the top canvas.
    assert!(board.begin_widget_interaction(&w_png).is_some());
    let active_frame = board.prepare_frame(vp);
    assert_eq!(active_frame.image_quad_count(), 1);
    assert!(active_frame.overlay_draw_op_start > 0);
    assert!(active_frame.overlay_draw_op_start <= active_frame.draw_ops.len());
}

#[test]
fn insert_widget_action_creates_selectable_html_widget() {
    let mut board = TestBoard::with_fonts("m4b-insert-widget");
    let vp = Vec2::new(1280.0, 800.0);
    assert_eq!(
        ActionId::from_key("insert.widget"),
        Some(ActionId::InsertWidget)
    );
    let _ = board.run_action(ActionId::InsertWidget, vp);
    let widgets = board.visible_widgets(vp);
    assert_eq!(widgets.len(), 1);
    assert!(widgets[0].is_selected && widgets[0].html_hash.is_some());
    assert!(board.widget_html(&widgets[0].node_id).is_some());
}

#[test]
fn isolated_fallback_cards_selectable_deletable_and_emit_gpu_label() {
    let mut board = TestBoard::with_fonts("m4b-fallback");
    let vp = Vec2::new(1280.0, 800.0);
    let sha_missing = "5".repeat(64);
    let neighbor_id = board.add_card(Rect::new(420.0, 60.0, 220.0, 120.0), "Neighbor stays");

    board.insert(media_node(
        "bad-media",
        Rect::new(60.0, 60.0, 260.0, 180.0),
        "a000001",
        MediaSource::Image {
            blob: BlobHash(sha_missing.clone()),
            mime: "image/png".to_owned(),
        },
        false,
    ));
    board.set_media_asset_status(&sha_missing, None, MediaAssetStatus::Missing);

    let frame = board.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    let quads = unpack_image_quads(frame.image_quad_floats);
    assert_eq!(quads.len(), 1);
    assert_eq!(quads[0].flags & 0x3, MediaAssetStatus::Missing.as_u32());
    assert!(
        unpack_draw_ops(frame.draw_ops)
            .iter()
            .any(|(kind, _, _)| (*kind - DRAW_OP_GLYPH).abs() < 0.5)
    );

    board.selection.clear();
    board.selection.insert(NodeId("bad-media".to_owned()));
    let _ = board.run_action(ActionId::DeleteSelection, vp);
    assert!(
        !board
            .doc()
            .nodes
            .contains_key(&NodeId("bad-media".to_owned()))
    );
    assert!(board.doc().nodes.contains_key(&neighbor_id));
}

#[test]
fn inspect_projects_all_pdf_column_pages_live_status_and_prefetch_descriptors() {
    let mut board = TestBoard::with_fonts("m4b-pdf-col");
    let vp = Vec2::new(1024.0, 720.0);
    let pdf_sha = "6".repeat(64);

    let nodes: Vec<Node> = [(-37.0, 0), (581.0, 1), (1199.0, 2)]
        .into_iter()
        .map(|(y, page)| {
            media_node(
                &format!("pdf-{page}"),
                Rect::new(170.0, y, 459.0, 594.0),
                &format!("a00000{}", page + 1),
                MediaSource::PdfPage {
                    blob: BlobHash(pdf_sha.clone()),
                    page_index: page,
                },
                false,
            )
        })
        .collect();
    board
        .dispatch(&Command::replace(Vec::new(), nodes))
        .unwrap();

    let frame = board.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 2);
    assert_eq!(frame.image_assets.len(), 3);

    let insp_loading = board.inspect_viewport();
    assert_eq!(insp_loading.media.len(), 3);
    assert!(insp_loading.media.iter().all(|m| m.status == "loading"));

    let _ = board.take_needs_redraw();
    for p in 0..3_u32 {
        board.set_media_asset_status(&pdf_sha, Some(p), MediaAssetStatus::Loaded);
    }
    assert!(!board.needs_redraw());
    let insp_loaded = board.inspect_viewport();
    assert_eq!(insp_loaded.media.len(), 3);
    assert!(insp_loaded.media.iter().all(|m| m.status == "loaded"));
}

#[test]
fn addendum_editing_needs_redraw_connector_bound_and_selection_ids() {
    let mut board = TestBoard::with_fonts("m4b-addendum");
    let vp = Vec2::new(1280.0, 800.0);
    let card_a = board.add_card(Rect::new(40.0, 40.0, 180.0, 100.0), "A");
    let sec_id = board.add_section(
        "sec-edit",
        Rect::new(20.0, 20.0, 420.0, 300.0),
        "Area",
        "0a",
    );
    let conn_id = board.add_connector(
        "conn-edit",
        ConnectorEndpoint::bound_fixed(card_a.clone(), Vec2::new(1.0, 0.5)),
        ConnectorEndpoint::free(Vec2::new(360.0, 160.0)),
        "a000010",
        Some("to"),
    );

    let _ = board.take_needs_redraw();
    board.set_editing_section(Some(sec_id.clone()));
    assert!(board.take_needs_redraw());
    board.set_editing_section(Some(sec_id));
    assert!(!board.needs_redraw());
    board.set_editing_section(None);
    assert!(board.take_needs_redraw());

    board.set_editing_connector(Some(conn_id.clone()));
    assert!(board.take_needs_redraw());
    board.set_editing_connector(Some(conn_id.clone()));
    assert!(!board.needs_redraw());
    board.set_editing_connector(None);
    assert!(board.take_needs_redraw());

    board.selection.clear();
    board.selection.insert(conn_id.clone());
    let _ = board.prepare_frame(vp);
    let conn_insp = board.inspect_viewport();
    assert_eq!(conn_insp.selection.selected_count, 1);
    assert_eq!(conn_insp.selection.selected_ids, vec![conn_id.0.clone()]);
    assert_eq!(conn_insp.selection.connector_handles.len(), 2);
    assert!(conn_insp.selection.connector_handles[0].bound);
    assert!(!conn_insp.selection.connector_handles[1].bound);

    board.selection.insert(card_a.clone());
    let multi_insp = board.inspect_viewport();
    assert_eq!(multi_insp.selection.selected_count, 2);
    assert!(multi_insp.selection.selected_ids.contains(&card_a.0));
    assert!(multi_insp.selection.selected_ids.contains(&conn_id.0));
}

#[test]
fn prepare_frame_with_media_and_widgets_stays_within_two_ms_budget() {
    let mut board = TestBoard::with_fonts("m4b-perf");
    let nodes: Vec<Node> = (0..20_u32)
        .map(|i| {
            let sha = format!("{i:064x}");
            let source = if i % 2 == 0 {
                MediaSource::Image {
                    blob: BlobHash(sha.clone()),
                    mime: "image/png".to_owned(),
                }
            } else {
                MediaSource::PdfPage {
                    blob: BlobHash(sha.clone()),
                    page_index: i % 4,
                }
            };
            let status = match i % 4 {
                0 => MediaAssetStatus::Loaded,
                1 => MediaAssetStatus::Loading,
                2 => MediaAssetStatus::Missing,
                _ => MediaAssetStatus::Error,
            };
            board.set_media_asset_status(&sha, (i % 2 != 0).then_some(i % 4), status);
            media_node(
                &format!("perf-m-{i}"),
                Rect::new(
                    f64::from(i % 5) * 240.0,
                    f64::from(i / 5) * 220.0,
                    200.0,
                    160.0,
                ),
                &format!("a{i:06}"),
                source,
                i % 3 == 0,
            )
        })
        .collect();
    board
        .dispatch(&Command::replace(Vec::new(), nodes))
        .unwrap();

    for i in 0..10_u32 {
        let wid = board.add_widget(
            Rect::new(
                f64::from(i % 5) * 240.0,
                920.0 + f64::from(i / 5) * 180.0,
                200.0,
                140.0,
            ),
            &format!("ai.perf{i}"),
            r#"{"v":1}"#,
        );
        if i % 2 == 0 {
            assert!(board.update_widget_runtime(&wid, Some(VALID_TINY_PNG.to_owned()), None));
        }
    }

    let vp = Vec2::new(1920.0, 1400.0);
    let _ = board.prepare_frame(vp);
    #[expect(clippy::disallowed_methods, reason = "benchmark test timing")]
    let start = Instant::now();
    for _ in 0..50 {
        let frame = board.prepare_frame(vp);
        assert_eq!(frame.image_quad_count(), 25);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 50.0;
    assert!(
        avg_ms <= 2.0,
        "prepare_frame average {avg_ms:.3}ms exceeded 2.0ms budget"
    );
}

#[test]
fn offscreen_prefetch_caps_resolution_while_onscreen_keeps_full_zoom_dpr() {
    let mut board = TestBoard::with_fonts("m4b-prefetch-cap");
    let pdf_sha = "7".repeat(64);
    let nodes: Vec<Node> = (0..10_u32)
        .map(|page| {
            media_node(
                &format!("pdf-p-{page}"),
                Rect::new(0.0, f64::from(page) * 620.0, 459.0, 594.0),
                &format!("a{page:06}"),
                MediaSource::PdfPage {
                    blob: BlobHash(pdf_sha.clone()),
                    page_index: page,
                },
                false,
            )
        })
        .collect();
    board
        .dispatch(&Command::replace(Vec::new(), nodes))
        .unwrap();

    board.set_dpr(2.0);
    board.camera.zoom = 4.4;
    let frame = board.prepare_frame(Vec2::new(1440.0, 900.0));
    assert_eq!(frame.image_quad_count(), 1);
    assert_eq!(frame.image_assets.len(), 10);

    let onscreen = frame
        .image_assets
        .iter()
        .find(|d| d.page_index == Some(0))
        .expect("onscreen page 0 asset");
    assert_eq!((onscreen.target_px_w, onscreen.target_px_h), (4040, 4096));

    for page in 1..10_u32 {
        let offscreen = frame
            .image_assets
            .iter()
            .find(|d| d.page_index == Some(page))
            .unwrap_or_else(|| panic!("missing offscreen page {page} asset"));
        assert!(
            offscreen.target_px_w <= 512 && offscreen.target_px_h <= 512,
            "offscreen page {page} exceeded 512px prefetch cap: {}x{}",
            offscreen.target_px_w,
            offscreen.target_px_h
        );
        assert_eq!((offscreen.target_px_w, offscreen.target_px_h), (396, 512));
    }
}

#[test]
fn widget_error_chrome_collapses_to_icon_at_thumbnail_zoom() {
    let mut board = TestBoard::with_fonts("m4b-widget-err-lod");
    let vp = Vec2::new(1280.0, 800.0);
    let wid = board
        .create_widget(
            Rect::new(40.0, 40.0, 320.0, 220.0),
            WidgetCreateSpec {
                bundle_id: "stress.test".to_owned(),
                title: Some("Stress Widget".to_owned()),
                html: None,
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .unwrap();
    assert!(board.update_widget_runtime(
        &wid,
        None,
        Some("Widget timed out before becoming ready".to_owned()),
    ));

    // At 1.0x zoom (320x220px), full world-space error chrome renders text glyphs.
    assert!(board.prepare_frame(vp).glyph_count() > 10);

    // At 0.2x zoom (64x44px), error chrome collapses to a single centered Slug icon glyph (0 text glyphs).
    board.camera.zoom = 0.2;
    assert_eq!(board.prepare_frame(vp).glyph_count(), 1);
}
