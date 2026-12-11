#![allow(
    dead_code,
    reason = "shared integration test helpers used selectively per test binary"
)]

use canvas_engine::{CanvasEngine, GpuFrame, ToolState};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, ConnectorCap, ConnectorEndpoint, InkPointDelta, InkStroke, MediaSource,
    Node, NodeId, NodeKind, StylusSample,
};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const VP: Vec2 = Vec2::new(1280.0, 800.0);
pub const FAKE_SHA: &str = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

pub fn stylus(screen: Vec2, timestamp_ms: i64, pressure: f32, is_predicted: bool) -> StylusSample {
    StylusSample {
        screen,
        timestamp_ms,
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted,
    }
}

pub fn make_media(id: &str, bounds: Rect, z_order: &str, is_locked: bool) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash(FAKE_SHA.to_owned()),
                mime: "image/png".to_owned(),
            },
            is_locked,
            crop: None,
            frame: canvas_schema::MediaFrame::None,
        },
        extra: BTreeMap::new(),
    }
}

pub fn make_section(id: &str, bounds: Rect, z_order: &str) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Section {
            title: "Section".to_owned(),
            fill: Oklch::new(0.62, 0.09, 210.0, 0.16),
            is_hidden: false,
        },
        extra: BTreeMap::new(),
    }
}

pub fn make_connector(
    id: &str,
    start: ConnectorEndpoint,
    end: ConnectorEndpoint,
    z_order: &str,
    label: Option<&str>,
) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Connector {
            start,
            end,
            color: Oklch::new(0.45, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: label.map(str::to_owned),
            routing: canvas_schema::ConnectorRouting::default(),
        },
        extra: BTreeMap::new(),
    }
}

pub fn make_ink_line(id: &str, origin: Vec2, dx: f32, dy: f32, z_order: &str) -> Node {
    let end = Vec2::new(origin.x + f64::from(dx), origin.y + f64::from(dy));
    let pt = |px, py, dt_ms| InkPointDelta {
        dx: px,
        dy: py,
        dt_ms,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
    };
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(
            origin.x.min(end.x) - 2.0,
            origin.y.min(end.y) - 2.0,
            (origin.x - end.x).abs().max(4.0) + 4.0,
            (origin.y - end.y).abs().max(4.0) + 4.0,
        ),
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Ink(InkStroke {
            origin,
            created_at_ms: 1000,
            color: Oklch::new(0.3, 0.0, 0.0, 1.0),
            base_width: 3.0,
            points: vec![pt(0.0, 0.0, 0), pt(dx, dy, 16)],
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }),
        extra: BTreeMap::new(),
    }
}

pub fn select_mask(engine: &mut CanvasEngine, mask: u16) {
    let ids: Vec<NodeId> = engine.doc().nodes.keys().cloned().collect();
    engine.selection = ids
        .into_iter()
        .enumerate()
        .filter(|(i, _)| *i < 16 && ((mask >> i) & 1) == 1)
        .map(|(_, id)| id)
        .collect();
}

pub fn assert_frame_finite(frame: &GpuFrame<'_>, ctx: &str) {
    assert!(
        frame.zoom.is_finite() && frame.zoom > 0.0,
        "{ctx}: bad zoom {}",
        frame.zoom
    );
    for (name, buf) in [
        ("rect_floats", frame.rect_floats),
        ("ink_floats", frame.ink_floats),
        ("draw_ops", frame.draw_ops),
        ("glyph_floats", frame.glyph_floats),
        ("slug_curves", frame.slug_curves),
        ("image_quad_floats", frame.image_quad_floats),
    ] {
        assert!(
            buf.iter().all(|v| v.is_finite()),
            "{ctx}: non-finite {name}"
        );
    }
}

pub fn assert_engine_consistent(engine: &CanvasEngine, context: &str) {
    assert!(
        engine.check_invariants().is_ok(),
        "{context}: invariant violation: {:?}",
        engine.check_invariants().err()
    );
    let nodes = &engine.doc().nodes;
    for sid in &engine.selection {
        assert!(
            nodes.contains_key(sid),
            "{context}: dangling selection id {sid:?}"
        );
    }
    if let ToolState::EditingText { node_id, .. } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. })),
            "{context}: dangling EditingText node {node_id:?}"
        );
    }
    if let ToolState::InteractingWidget { node_id } = &engine.tool {
        assert!(
            nodes
                .get(node_id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. })),
            "{context}: dangling InteractingWidget node {node_id:?}"
        );
    }
    for (id, node) in nodes {
        if let NodeKind::Connector { start, end, .. } = &node.kind {
            for ep in [start, end] {
                if let ConnectorEndpoint::Bound { node_id, .. } = ep {
                    assert_ne!(node_id, id, "{context}: self-bound connector {id:?}");
                    assert!(
                        nodes.contains_key(node_id),
                        "{context}: connector {id:?} bound to missing {node_id:?}"
                    );
                }
            }
        }
    }
}

pub fn assets_fonts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("assets/fonts")
}

pub fn load_engine_with_fonts(board: &str) -> CanvasEngine {
    let mut engine = CanvasEngine::new(BoardId(board.to_owned()));
    let loaded = engine.load_fonts_from_dir(&assets_fonts_dir()).ok();
    assert!(loaded.is_some_and(|n| n >= 30));
    engine
}
