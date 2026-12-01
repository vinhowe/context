//! Integration tests for Milestone M4b:
//! `pack_media.rs` `DRAW_OP_IMAGE` packing, exact `z_order` interleaving & coalescing,
//! `Media` (`Image` + zoom/DPR-scaled `PdfPage`), `image_assets_epoch` stability/bumping,
//! unactivated `Widget` PNG snapshots + fallback isolation, `inspect.rs` PDF column & status
//! projection, Parent Addendum items, and `<= 2.0ms` `prepare_frame` budget.

use canvas_engine::{
    ActionId, CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK,
    IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED, IMAGE_FLOATS_PER_QUAD, ImageAssetKind, MediaAssetStatus,
    WidgetCreateSpec,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, Command, ConnectorCap, ConnectorEndpoint, InkPointDelta, InkStroke,
    MediaSource, Node, NodeId, NodeKind,
};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Instant;

const VALID_TINY_PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn assets_fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts")
}

fn load_engine_with_fonts(board: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId(board.to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).ok();
    assert!(loaded.is_some_and(|n| n >= 30));
    engine
}

fn make_media_node(
    id: &str,
    bounds: Rect,
    z_order: &str,
    source: MediaSource,
    is_locked: bool,
) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Media { source, is_locked },
        extra: BTreeMap::new(),
    }
}

fn make_ink_node(id: &str, origin: Vec2, z_order: &str, created_at_ms: i64) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(origin.x, origin.y, 100.0, 40.0),
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Ink(InkStroke {
            origin,
            created_at_ms,
            color: Oklch::new(0.5, 0.2, 30.0, 1.0),
            base_width: 4.0,
            points: vec![InkPointDelta {
                dx: 80.0,
                dy: 30.0,
                dt_ms: 10,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            }],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

#[derive(Debug, Clone, Copy)]
struct UnpackedImageQuad {
    rotation_rad: f32,
    corner_radius: f32,
    flags: u32,
    texture_id: u32,
    tint_a: f32,
}

fn unpack_image_quads(floats: &[f32]) -> Vec<UnpackedImageQuad> {
    floats
        .chunks_exact(IMAGE_FLOATS_PER_QUAD)
        .filter_map(|c| {
            Some(UnpackedImageQuad {
                rotation_rad: *c.get(8)?,
                corner_radius: *c.get(9)?,
                flags: c.get(10)?.to_bits(),
                texture_id: c.get(11)?.to_bits(),
                tint_a: *c.get(15)?,
            })
        })
        .collect()
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn unpack_draw_ops(draw_ops: &[f32]) -> Vec<(f32, usize, usize)> {
    draw_ops
        .chunks_exact(DRAW_OP_FLOATS)
        .filter_map(|op| {
            Some((
                *op.first()?,
                (*op.get(1)?).max(0.0) as usize,
                (*op.get(2)?).max(0.0) as usize,
            ))
        })
        .collect()
}

fn seed_z_order_scene(engine: &mut CanvasEngine) -> Result<(), String> {
    let nodes = vec![
        Node {
            id: NodeId("sec-1".to_owned()),
            parent: None,
            bounds: Rect::new(10.0, 10.0, 800.0, 600.0),
            rotation_rad: 0.0,
            z_order: "a000001".to_owned(),
            kind: NodeKind::Section {
                title: "Board".to_owned(),
                fill: Oklch::new(0.6, 0.1, 220.0, 0.15),
            },
            extra: BTreeMap::new(),
        },
        make_media_node(
            "img-1",
            Rect::new(40.0, 40.0, 120.0, 90.0),
            "a000002",
            MediaSource::Image {
                blob: BlobHash("a".repeat(64)),
                mime: "image/png".to_owned(),
            },
            false,
        ),
        make_media_node(
            "img-2",
            Rect::new(180.0, 40.0, 120.0, 90.0),
            "a000003",
            MediaSource::Image {
                blob: BlobHash("b".repeat(64)),
                mime: "image/jpeg".to_owned(),
            },
            false,
        ),
        make_ink_node("ink-1", Vec2::new(40.0, 40.0), "a000004", 1),
        make_media_node(
            "pdf-locked",
            Rect::new(40.0, 160.0, 200.0, 260.0),
            "a000005",
            MediaSource::PdfPage {
                blob: BlobHash("c".repeat(64)),
                page_index: 0,
            },
            true,
        ),
        make_ink_node("ink-2", Vec2::new(50.0, 170.0), "a000006", 2),
    ];
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: nodes,
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))
}

#[test]
fn draw_op_image_exact_z_order_interleaving_and_coalescing() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-z-order");
    seed_z_order_scene(&mut engine)?;

    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let ops = unpack_draw_ops(frame.draw_ops);
    assert_eq!(frame.image_quad_count(), 3);

    let img_ops: Vec<_> = ops
        .iter()
        .enumerate()
        .filter(|(_, (kind, _, _))| (*kind - DRAW_OP_IMAGE).abs() < 0.5)
        .collect();
    let [
        (img0_idx, (_, img0_start, img0_cnt)),
        (img1_idx, (_, img1_start, img1_cnt)),
    ] = *img_ops.as_slice()
    else {
        return Err(format!("expected 2 DRAW_OP_IMAGE ops, got {img_ops:?}"));
    };
    assert_eq!((*img0_start, *img0_cnt), (0, 2));
    assert_eq!((*img1_start, *img1_cnt), (2, 1));

    let ink_ops: Vec<_> = ops
        .iter()
        .enumerate()
        .filter(|(_, (kind, _, _))| (*kind - DRAW_OP_INK).abs() < 0.5)
        .collect();
    let [(ink0_idx, _), (ink1_idx, _)] = *ink_ops.as_slice() else {
        return Err(format!("expected 2 DRAW_OP_INK ops, got {ink_ops:?}"));
    };
    assert!(img0_idx < ink0_idx);
    assert!(ink0_idx < img1_idx);
    assert!(img1_idx < ink1_idx);
    Ok(())
}

fn assert_scaled_image_quad(q0: UnpackedImageQuad, a0: &canvas_engine::ImageAssetDescriptor) {
    assert_eq!(q0.flags & 0x3, MediaAssetStatus::Loaded.as_u32());
    assert_eq!(q0.flags & IMAGE_FLAG_LOCKED, 0);
    assert!((q0.rotation_rad - 0.5).abs() < 1e-5);
    assert!((q0.corner_radius - 12.0).abs() < 1e-5);
    assert!((q0.tint_a - 1.0).abs() < 1e-5);
    assert_eq!(a0.kind, ImageAssetKind::MediaImage);
    assert_eq!((a0.target_px_w, a0.target_px_h), (800, 400));
}

fn assert_scaled_quads_and_dedup(frame: &canvas_engine::GpuFrame<'_>) -> Result<(), String> {
    let quads = unpack_image_quads(frame.image_quad_floats);
    let [q0, q1, q2] = *quads.as_slice() else {
        return Err(format!("expected 3 quads, got {}", quads.len()));
    };
    let [a0, a1] = frame.image_assets else {
        return Err(format!(
            "expected 2 assets, got {}",
            frame.image_assets.len()
        ));
    };
    assert_eq!(q0.texture_id, q2.texture_id);
    assert_scaled_image_quad(q0, a0);
    assert_eq!(q1.flags & 0x3, MediaAssetStatus::Missing.as_u32());
    assert_ne!(q1.flags & IMAGE_FLAG_LOCKED, 0);
    assert_ne!(q1.flags & IMAGE_FLAG_BORDER, 0);
    assert_eq!(a1.kind, ImageAssetKind::MediaPdfPage);
    assert_eq!(a1.page_index, Some(3));
    assert_eq!((a1.target_px_w, a1.target_px_h), (4096, 4096));
    Ok(())
}

#[test]
fn media_image_and_pdf_target_px_scaling_clamped_and_flags() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-scale-flags");
    let sha_img = "1".repeat(64);
    let sha_pdf = "2".repeat(64);

    let mut rot_img = make_media_node(
        "img-rot",
        Rect::new(50.0, 50.0, 200.0, 100.0),
        "a000001",
        MediaSource::Image {
            blob: BlobHash(sha_img.clone()),
            mime: "image/png".to_owned(),
        },
        false,
    );
    rot_img.rotation_rad = 0.5;
    let huge_pdf = make_media_node(
        "pdf-huge",
        Rect::new(300.0, 50.0, 1500.0, 2000.0),
        "a000002",
        MediaSource::PdfPage {
            blob: BlobHash(sha_pdf.clone()),
            page_index: 3,
        },
        true,
    );
    let dup_img = make_media_node(
        "img-dup",
        Rect::new(80.0, 300.0, 200.0, 100.0),
        "a000003",
        MediaSource::Image {
            blob: BlobHash(sha_img.clone()),
            mime: "image/png".to_owned(),
        },
        false,
    );
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: vec![rot_img, huge_pdf, dup_img],
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    engine.set_dpr(2.0);
    engine.camera.zoom = 2.0;
    engine.set_media_asset_status(&sha_img, None, MediaAssetStatus::Loaded);
    engine.set_media_asset_status(&sha_pdf, Some(3), MediaAssetStatus::Missing);

    let frame = engine.prepare_frame(Vec2::new(4000.0, 4000.0));
    assert_scaled_quads_and_dedup(&frame)
}

#[test]
fn image_assets_epoch_stable_on_pan_and_bumps_on_zoom_asset_empty_transitions() -> Result<(), String>
{
    let mut engine = load_engine_with_fonts("m4b-epoch");
    let vp = Vec2::new(1280.0, 800.0);

    let f0 = engine.prepare_frame(vp);
    assert_eq!(f0.image_assets_epoch, 0);
    assert!(f0.image_assets.is_empty());

    engine
        .dispatch(&Command::CreateNode {
            node: make_media_node(
                "m-1",
                Rect::new(200.0, 200.0, 240.0, 180.0),
                "a000001",
                MediaSource::Image {
                    blob: BlobHash("3".repeat(64)),
                    mime: "image/png".to_owned(),
                },
                false,
            ),
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    let e1 = engine.prepare_frame(vp).image_assets_epoch;
    assert!(e1 >= 1);

    engine.camera.origin = Vec2::new(25.0, 15.0);
    assert_eq!(engine.prepare_frame(vp).image_assets_epoch, e1);
    engine.camera.origin = Vec2::new(-15.0, 30.0);
    assert_eq!(engine.prepare_frame(vp).image_assets_epoch, e1);

    engine.camera.zoom = 1.5;
    let e2 = engine.prepare_frame(vp).image_assets_epoch;
    assert!(e2 > e1);

    engine
        .dispatch(&Command::CreateNode {
            node: make_media_node(
                "m-2",
                Rect::new(500.0, 200.0, 200.0, 160.0),
                "a000002",
                MediaSource::PdfPage {
                    blob: BlobHash("4".repeat(64)),
                    page_index: 0,
                },
                false,
            ),
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;
    let e3 = engine.prepare_frame(vp).image_assets_epoch;
    assert!(e3 > e2);

    engine
        .dispatch(&Command::ReplaceNodes {
            remove: vec![NodeId("m-1".to_owned()), NodeId("m-2".to_owned())],
            insert: Vec::new(),
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;
    let f_empty = engine.prepare_frame(vp);
    assert!(f_empty.image_assets.is_empty());
    assert!(f_empty.image_assets_epoch > e3);
    Ok(())
}

fn seed_three_widget_variants(engine: &mut CanvasEngine) -> Result<(NodeId, NodeId), String> {
    let w_png = engine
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
        .map_err(|e| format!("{e:?}"))?;
    assert!(engine.update_widget_runtime(&w_png, Some(VALID_TINY_PNG.to_owned()), None));

    let w_bad_svg = engine
        .create_widget(
            Rect::new(300.0, 40.0, 220.0, 160.0),
            WidgetCreateSpec {
                bundle_id: "ai.bad".to_owned(),
                title: Some("Bad SVG".to_owned()),
                html: None,
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .map_err(|e| format!("{e:?}"))?;
    let mut bad_node = engine
        .doc()
        .nodes
        .get(&w_bad_svg)
        .cloned()
        .ok_or_else(|| "missing widget".to_owned())?;
    if let NodeKind::Widget {
        snapshot_data_url, ..
    } = &mut bad_node.kind
    {
        *snapshot_data_url =
            Some("data:image/svg+xml;utf8,<svg><script>alert(1)</script></svg>".to_owned());
    }
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![bad_node],
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    let w_err = engine
        .create_widget(
            Rect::new(560.0, 40.0, 220.0, 160.0),
            WidgetCreateSpec {
                bundle_id: "ai.err".to_owned(),
                title: Some("Err Widget".to_owned()),
                html: None,
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .map_err(|e| format!("{e:?}"))?;
    assert!(engine.update_widget_runtime(
        &w_err,
        Some(VALID_TINY_PNG.to_owned()),
        Some("Crashed".to_owned()),
    ));
    Ok((w_png, w_bad_svg))
}

#[test]
fn unactivated_widget_png_snapshot_emits_draw_op_image_and_falls_back_on_unsafe_or_error()
-> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-widget-snap");
    let vp = Vec2::new(1280.0, 800.0);
    let (w_png, w_bad_svg) = seed_three_widget_variants(&mut engine)?;

    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    let [a0] = frame.image_assets else {
        return Err(format!(
            "expected 1 asset, got {}",
            frame.image_assets.len()
        ));
    };
    assert_eq!(a0.kind, ImageAssetKind::WidgetSnapshot);
    let quads = unpack_image_quads(frame.image_quad_floats);
    let [q0] = *quads.as_slice() else {
        return Err(format!("expected 1 quad, got {}", quads.len()));
    };
    assert_ne!(q0.flags & IMAGE_FLAG_BORDER, 0);

    let insp = engine.inspect_viewport();
    let png_ok = insp
        .widgets
        .iter()
        .any(|w| w.id == w_png.0 && w.has_snapshot);
    let svg_rejected = insp
        .widgets
        .iter()
        .any(|w| w.id == w_bad_svg.0 && !w.has_snapshot && w.status == "preview");
    assert!(png_ok);
    assert!(svg_rejected);

    // Activating interaction keeps the resting PNG quad for zero-flash fade-in and sets
    // overlay_draw_op_start right after the widget so higher-z ink renders on the top canvas.
    assert!(engine.begin_widget_interaction(&w_png).is_some());
    let active_frame = engine.prepare_frame(vp);
    assert_eq!(active_frame.image_quad_count(), 1);
    assert!(active_frame.overlay_draw_op_start > 0);
    assert!(active_frame.overlay_draw_op_start <= active_frame.draw_ops.len());
    Ok(())
}

#[test]
fn widget_html_in_canvas_emits_z_ordered_quad_when_enabled() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-widget-html");
    let vp = Vec2::new(1280.0, 800.0);
    let wid = engine
        .create_widget(
            Rect::new(80.0, 80.0, 300.0, 200.0),
            WidgetCreateSpec {
                bundle_id: "live.demo".to_owned(),
                title: Some("Live HTML".to_owned()),
                html: Some("<div>Hello HTML-in-Canvas</div>".to_owned()),
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .map_err(|e| format!("{e:?}"))?;

    // Disabled by default: no image quad without a raster snapshot.
    assert!(!engine.html_in_canvas_enabled());
    assert_eq!(engine.prepare_frame(vp).image_quad_count(), 0);

    // Enabled: emits ImageAssetKind::WidgetHtml keyed by node_id even before any interaction,
    // and emits an overlay Z-split boundary while readable so higher-z ink stays on top of live LRU widgets.
    engine.set_html_in_canvas_enabled(true);
    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    assert!(frame.overlay_draw_op_start > 0);
    assert!(frame.overlay_draw_op_start <= frame.draw_ops.len());
    let [a0] = frame.image_assets else {
        return Err(format!("expected 1 asset, got {}", frame.image_assets.len()));
    };
    assert_eq!(a0.kind, ImageAssetKind::WidgetHtml);
    assert_eq!(a0.node_id.as_deref(), Some(wid.0.as_str()));

    // Activating interaction keeps the resting GPU quad beneath the live iframe for zero-flash
    // fade-in and splits draw_ops so higher-z ink/cards land in the foreground overlay slice.
    assert!(engine.begin_widget_interaction(&wid).is_some());
    let active_frame = engine.prepare_frame(vp);
    assert_eq!(active_frame.image_quad_count(), 1);
    assert!(active_frame.overlay_draw_op_start > 0);
    assert!(active_frame.overlay_draw_op_start <= active_frame.draw_ops.len());
    Ok(())
}

#[test]
fn insert_widget_action_creates_selectable_html_widget() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-insert-widget");
    let vp = Vec2::new(1280.0, 800.0);
    assert_eq!(ActionId::from_key("insert.widget"), Some(ActionId::InsertWidget));
    let _ = engine.run_action(ActionId::InsertWidget, vp);
    let widgets = engine.visible_widgets(vp);
    assert_eq!(widgets.len(), 1);
    let [w] = widgets.as_slice() else {
        return Err(format!("expected 1 widget, got {}", widgets.len()));
    };
    assert!(w.is_selected);
    assert!(w.html.as_deref().is_some_and(|h| h.contains("HTML Widget")));
    Ok(())
}

#[test]
fn isolated_fallback_cards_selectable_deletable_and_emit_gpu_label() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-fallback");
    let vp = Vec2::new(1280.0, 800.0);
    let sha_missing = "5".repeat(64);
    let neighbor_id = engine
        .create_card(Rect::new(420.0, 60.0, 220.0, 120.0), "Neighbor stays")
        .map_err(|e| format!("{e:?}"))?;

    engine
        .dispatch(&Command::CreateNode {
            node: make_media_node(
                "bad-media",
                Rect::new(60.0, 60.0, 260.0, 180.0),
                "a000001",
                MediaSource::Image {
                    blob: BlobHash(sha_missing.clone()),
                    mime: "image/png".to_owned(),
                },
                false,
            ),
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;
    engine.set_media_asset_status(&sha_missing, None, MediaAssetStatus::Missing);

    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 1);
    let quads = unpack_image_quads(frame.image_quad_floats);
    let [q0] = *quads.as_slice() else {
        return Err(format!("expected 1 quad, got {}", quads.len()));
    };
    assert_eq!(q0.flags & 0x3, MediaAssetStatus::Missing.as_u32());
    let ops = unpack_draw_ops(frame.draw_ops);
    assert!(
        ops.iter()
            .any(|(kind, _, _)| (*kind - DRAW_OP_GLYPH).abs() < 0.5)
    );

    engine.selection.clear();
    engine.selection.insert(NodeId("bad-media".to_owned()));
    let _ = engine.run_action(ActionId::DeleteSelection, vp);
    assert!(
        !engine
            .doc()
            .nodes
            .contains_key(&NodeId("bad-media".to_owned()))
    );
    assert!(engine.doc().nodes.contains_key(&neighbor_id));
    Ok(())
}

#[test]
fn inspect_projects_all_pdf_column_pages_live_status_and_prefetch_descriptors() -> Result<(), String>
{
    let mut engine = load_engine_with_fonts("m4b-pdf-col");
    let vp = Vec2::new(1024.0, 720.0);
    let pdf_sha = "6".repeat(64);

    let nodes = vec![
        make_media_node(
            "pdf-0",
            Rect::new(170.0, -37.0, 459.0, 594.0),
            "a000001",
            MediaSource::PdfPage {
                blob: BlobHash(pdf_sha.clone()),
                page_index: 0,
            },
            false,
        ),
        make_media_node(
            "pdf-1",
            Rect::new(170.0, 581.0, 459.0, 594.0),
            "a000002",
            MediaSource::PdfPage {
                blob: BlobHash(pdf_sha.clone()),
                page_index: 1,
            },
            false,
        ),
        make_media_node(
            "pdf-2",
            Rect::new(170.0, 1199.0, 459.0, 594.0),
            "a000003",
            MediaSource::PdfPage {
                blob: BlobHash(pdf_sha.clone()),
                page_index: 2,
            },
            false,
        ),
    ];
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: nodes,
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.image_quad_count(), 2);
    assert_eq!(frame.image_assets.len(), 3);

    let insp_loading = engine.inspect_viewport();
    assert_eq!(insp_loading.media.len(), 3);
    assert!(insp_loading.media.iter().all(|m| m.status == "loading"));

    let _ = engine.take_needs_redraw();
    for p in 0..3_u32 {
        engine.set_media_asset_status(&pdf_sha, Some(p), MediaAssetStatus::Loaded);
    }
    assert!(!engine.needs_redraw());
    let insp_loaded = engine.inspect_viewport();
    assert_eq!(insp_loaded.media.len(), 3);
    assert!(insp_loaded.media.iter().all(|m| m.status == "loaded"));
    Ok(())
}

fn seed_section_and_bound_connector(
    engine: &mut CanvasEngine,
) -> Result<(NodeId, NodeId, NodeId), String> {
    let card_a = engine
        .create_card(Rect::new(40.0, 40.0, 180.0, 100.0), "A")
        .map_err(|e| format!("{e:?}"))?;
    let sec_id = NodeId("sec-edit".to_owned());
    let conn_id = NodeId("conn-edit".to_owned());
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: vec![
                Node {
                    id: sec_id.clone(),
                    parent: None,
                    bounds: Rect::new(20.0, 20.0, 420.0, 300.0),
                    rotation_rad: 0.0,
                    z_order: "0a".to_owned(),
                    kind: NodeKind::Section {
                        title: "Area".to_owned(),
                        fill: Oklch::new(0.6, 0.1, 200.0, 0.15),
                    },
                    extra: BTreeMap::new(),
                },
                Node {
                    id: conn_id.clone(),
                    parent: None,
                    bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                    rotation_rad: 0.0,
                    z_order: "a000010".to_owned(),
                    kind: NodeKind::Connector {
                        start: ConnectorEndpoint::Bound {
                            node_id: card_a.clone(),
                            anchor: Vec2::new(1.0, 0.5),
                        },
                        end: ConnectorEndpoint::Free {
                            pos: Vec2::new(360.0, 160.0),
                        },
                        color: Oklch::new(0.5, 0.1, 240.0, 1.0),
                        width: 2.5,
                        start_cap: ConnectorCap::None,
                        end_cap: ConnectorCap::Arrow,
                        label: Some("to".to_owned()),
                    },
                    extra: BTreeMap::new(),
                },
            ],
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;
    Ok((card_a, sec_id, conn_id))
}

fn assert_editing_needs_redraw(engine: &mut CanvasEngine, sec_id: NodeId, conn_id: NodeId) {
    let _ = engine.take_needs_redraw();
    engine.set_editing_section(Some(sec_id.clone()));
    assert!(engine.take_needs_redraw());
    engine.set_editing_section(Some(sec_id));
    assert!(!engine.needs_redraw());
    engine.set_editing_section(None);
    assert!(engine.take_needs_redraw());

    engine.set_editing_connector(Some(conn_id.clone()));
    assert!(engine.take_needs_redraw());
    engine.set_editing_connector(Some(conn_id));
    assert!(!engine.needs_redraw());
    engine.set_editing_connector(None);
    assert!(engine.take_needs_redraw());
}

#[test]
fn addendum_editing_needs_redraw_connector_bound_and_selection_ids() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-addendum");
    let vp = Vec2::new(1280.0, 800.0);
    let (card_a, sec_id, conn_id) = seed_section_and_bound_connector(&mut engine)?;

    assert_editing_needs_redraw(&mut engine, sec_id, conn_id.clone());

    engine.selection.clear();
    engine.selection.insert(conn_id.clone());
    let _ = engine.prepare_frame(vp);
    let conn_insp = engine.inspect_viewport();
    assert_eq!(conn_insp.selection.selected_count, 1);
    assert_eq!(conn_insp.selection.selected_ids, vec![conn_id.0.clone()]);
    let [h0, h1] = conn_insp.selection.connector_handles.as_slice() else {
        return Err("expected 2 connector handles".to_owned());
    };
    assert!(h0.bound);
    assert!(!h1.bound);

    engine.selection.insert(card_a.clone());
    let multi_insp = engine.inspect_viewport();
    assert_eq!(multi_insp.selection.selected_count, 2);
    assert!(multi_insp.selection.selected_ids.contains(&card_a.0));
    assert!(multi_insp.selection.selected_ids.contains(&conn_id.0));
    Ok(())
}

#[test]
fn prepare_frame_with_media_and_widgets_stays_within_two_ms_budget() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-perf");
    let mut nodes = Vec::new();
    for i in 0..20_u32 {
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
        engine.set_media_asset_status(&sha, (i % 2 != 0).then_some(i % 4), status);
        nodes.push(make_media_node(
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
        ));
    }
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: nodes,
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    for i in 0..10_u32 {
        let wid = engine
            .create_widget(
                Rect::new(
                    f64::from(i % 5) * 240.0,
                    920.0 + f64::from(i / 5) * 180.0,
                    200.0,
                    140.0,
                ),
                WidgetCreateSpec {
                    bundle_id: format!("ai.perf{i}"),
                    title: Some(format!("Perf Widget {i}")),
                    html: None,
                    state_json: r#"{"v":1}"#.to_owned(),
                    summary: None,
                },
            )
            .map_err(|e| format!("{e:?}"))?;
        if i % 2 == 0 {
            assert!(engine.update_widget_runtime(&wid, Some(VALID_TINY_PNG.to_owned()), None));
        }
    }

    let vp = Vec2::new(1920.0, 1400.0);
    let _ = engine.prepare_frame(vp);
    let start = Instant::now();
    for _ in 0..50 {
        let frame = engine.prepare_frame(vp);
        assert_eq!(frame.image_quad_count(), 25);
    }
    let avg_ms = start.elapsed().as_secs_f64() * 1000.0 / 50.0;
    assert!(
        avg_ms <= 2.0,
        "prepare_frame average {avg_ms:.3}ms exceeded 2.0ms budget"
    );
    Ok(())
}

#[test]
fn offscreen_prefetch_caps_resolution_while_onscreen_keeps_full_zoom_dpr() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-prefetch-cap");
    let pdf_sha = "7".repeat(64);
    let mut nodes = Vec::new();
    for page in 0..10_u32 {
        nodes.push(make_media_node(
            &format!("pdf-p-{page}"),
            Rect::new(0.0, f64::from(page) * 620.0, 459.0, 594.0),
            &format!("a{page:06}"),
            MediaSource::PdfPage {
                blob: BlobHash(pdf_sha.clone()),
                page_index: page,
            },
            false,
        ));
    }
    engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: nodes,
            agent_turn: None,
        })
        .map_err(|e| format!("{e:?}"))?;

    engine.set_dpr(2.0);
    engine.camera.zoom = 4.4;
    let frame = engine.prepare_frame(Vec2::new(1440.0, 900.0));
    assert_eq!(frame.image_quad_count(), 1);
    assert_eq!(frame.image_assets.len(), 10);

    let onscreen = frame
        .image_assets
        .iter()
        .find(|d| d.page_index == Some(0))
        .ok_or_else(|| "missing onscreen page 0 asset".to_owned())?;
    assert_eq!((onscreen.target_px_w, onscreen.target_px_h), (4040, 4096));

    for page in 1..10_u32 {
        let offscreen = frame
            .image_assets
            .iter()
            .find(|d| d.page_index == Some(page))
            .ok_or_else(|| format!("missing offscreen page {page} asset"))?;
        assert!(
            offscreen.target_px_w <= 512 && offscreen.target_px_h <= 512,
            "offscreen page {page} exceeded 512px prefetch cap: {}x{}",
            offscreen.target_px_w,
            offscreen.target_px_h
        );
        assert_eq!((offscreen.target_px_w, offscreen.target_px_h), (396, 512));
    }
    Ok(())
}

#[test]
fn widget_error_chrome_collapses_to_icon_at_thumbnail_zoom() -> Result<(), String> {
    let mut engine = load_engine_with_fonts("m4b-widget-err-lod");
    let vp = Vec2::new(1280.0, 800.0);
    let wid = engine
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
        .map_err(|e| format!("{e:?}"))?;
    assert!(engine.update_widget_runtime(
        &wid,
        None,
        Some("Widget timed out before becoming ready".to_owned()),
    ));

    // At 1.0x zoom (320x220px), full world-space error chrome renders text glyphs.
    let readable = engine.prepare_frame(vp);
    assert!(readable.glyph_count() > 10);

    // At 0.2x zoom (64x44px), error chrome collapses to a single centered icon (0 overlapping glyphs).
    engine.camera.zoom = 0.2;
    let thumb = engine.prepare_frame(vp);
    assert_eq!(thumb.glyph_count(), 0);
    Ok(())
}
