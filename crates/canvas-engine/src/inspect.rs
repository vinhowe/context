//! Typed Rust-projected viewport geometry for E2E & debug inspection (`inspectViewportJson`).
//!
//! Composes directly from `EffectiveScene`, `Camera`, `canvas_layout`, and `select::project_selection_overlay`
//! so inspected screen coordinates are guaranteed to match GPU rendering 1:1.

use crate::CanvasEngine;
use crate::connector::{connector_bounds_in_scene, connector_midpoint, route_connector_in_scene};
use crate::editing::card_text_and_style;
use crate::geometry::{effective_card_size, node_local_to_world, rotated_rect_aabb};
use crate::pack_media::MediaAssetStatus;
use crate::scene::EffectiveScene;
use crate::select::project_selection_overlay;
use crate::state::{ResizeHandle, ToolState};
use canvas_layout::RunKind;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    CardChrome, MediaSource, Node, NodeKind, TextFont, is_safe_widget_snapshot_url,
};
use canvas_sync::TextCrdt;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportInspection {
    pub width: f64,
    pub height: f64,
    pub dpr: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraInspection {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardRunInspection {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub kind: RunKind,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInspection {
    pub id: String,
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub width: f64,
    pub height: f64,
    pub rotation_rad: f64,
    pub chrome: CardChrome,
    pub font: TextFont,
    pub is_editing: bool,
    pub is_locked: bool,
    pub runs: Vec<CardRunInspection>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionInspection {
    pub id: String,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub title: String,
    pub pill_left: f64,
    pub pill_top: f64,
    pub pill_width: f64,
    pub pill_height: f64,
    pub is_editing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorInspection {
    pub id: String,
    pub start_x: f64,
    pub start_y: f64,
    pub end_x: f64,
    pub end_y: f64,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_left: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_top: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label_height: Option<f64>,
    pub is_editing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionBoxInspection {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub rotation_rad: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RectInspection {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointInspection {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointHandleInspection {
    pub kind: ResizeHandle,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapGuideInspection {
    pub axis: &'static str,
    pub pos: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorHandleInspection {
    pub kind: &'static str,
    pub x: f64,
    pub y: f64,
    pub bound: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionInspection {
    pub selected_count: usize,
    pub selected_ids: Vec<String>,
    #[serde(rename = "box", skip_serializing_if = "Option::is_none")]
    pub r#box: Option<SelectionBoxInspection>,
    pub handles: Vec<PointHandleInspection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotate_handle: Option<PointInspection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hover_box: Option<RectInspection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marquee: Option<RectInspection>,
    pub lasso_points: Vec<PointInspection>,
    pub snap_guides: Vec<SnapGuideInspection>,
    pub connector_handles: Vec<ConnectorHandleInspection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connector_snap_point: Option<PointInspection>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInspection {
    pub id: String,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub kind: &'static str,
    pub sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_index: Option<u32>,
    pub is_locked: bool,
    pub status: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetInspection {
    pub id: String,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub active: bool,
    pub has_snapshot: bool,
    pub status: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInspection {
    pub peer_id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasViewportInspection {
    pub viewport: ViewportInspection,
    pub camera: CameraInspection,
    pub font_generation: u64,
    pub cards: Vec<CardInspection>,
    pub sections: Vec<SectionInspection>,
    pub connectors: Vec<ConnectorInspection>,
    pub selection: SelectionInspection,
    pub media: Vec<MediaInspection>,
    pub widgets: Vec<WidgetInspection>,
    pub peers: Vec<PeerInspection>,
}

fn finite_or_zero(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

fn safe_world_to_screen(camera: Camera, world: Vec2) -> Vec2 {
    let s = camera.world_to_screen(world);
    Vec2::new(finite_or_zero(s.x), finite_or_zero(s.y))
}

/// Project full deterministic screen-space viewport inspection state for E2E & debug hooks.
#[must_use]
pub fn inspect_viewport_with(
    engine: &CanvasEngine,
    viewport: Vec2,
    dpr: f64,
) -> CanvasViewportInspection {
    let zoom = Camera::clamped_zoom(engine.camera.zoom);
    let safe_vp = Vec2::new(
        if viewport.x.is_finite() {
            viewport.x.max(0.0)
        } else {
            1280.0
        },
        if viewport.y.is_finite() {
            viewport.y.max(0.0)
        } else {
            800.0
        },
    );
    let safe_dpr = if dpr.is_finite() && dpr > 0.0 {
        dpr
    } else {
        1.0
    };
    let origin_x = finite_or_zero(engine.camera.origin.x);
    let origin_y = finite_or_zero(engine.camera.origin.y);
    let view_world = Rect::new(
        origin_x,
        origin_y,
        (safe_vp.x / zoom).min(f64::MAX),
        (safe_vp.y / zoom).min(f64::MAX),
    );
    let scene = engine.effective_scene();
    let mut nodes: Vec<&Node> = engine.sync.view_doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    CanvasViewportInspection {
        viewport: ViewportInspection {
            width: safe_vp.x,
            height: safe_vp.y,
            dpr: safe_dpr,
        },
        camera: CameraInspection {
            x: origin_x,
            y: origin_y,
            zoom,
        },
        font_generation: engine.fonts.generation(),
        cards: project_cards(engine, &scene, &nodes, view_world, zoom),
        sections: project_sections(engine, &scene, &nodes, view_world, zoom),
        connectors: project_connectors(engine, &scene, &nodes, view_world),
        selection: project_selection(engine),
        media: project_media(engine, &scene, &nodes, zoom),
        widgets: project_widgets(engine, safe_vp),
        peers: project_peers(engine),
    }
}

fn project_cards(
    engine: &CanvasEngine,
    scene: &EffectiveScene<'_>,
    nodes: &[&Node],
    view_world: Rect,
    zoom: f64,
) -> Vec<CardInspection> {
    let editing_id = match &engine.tool {
        ToolState::EditingText { node_id, .. } => Some(node_id),
        _ => None,
    };
    nodes
        .iter()
        .filter_map(|node| {
            let (text_key, style) = card_text_and_style(node)?;
            let raw_bounds = scene.node_bounds_raw(node);
            let rot = scene.node_rotation(node);
            let text = engine.sync.text.get_text(text_key);
            let layout = engine.layout_card(&text, raw_bounds.width, &style);
            let (world_w, world_h) = effective_card_size(raw_bounds, style, &layout);
            let eff_bounds = Rect::new(raw_bounds.x, raw_bounds.y, world_w, world_h);
            if !rotated_rect_aabb(eff_bounds, rot).intersects(view_world) {
                return None;
            }
            let tl = safe_world_to_screen(engine.camera, Vec2::new(eff_bounds.x, eff_bounds.y));
            let width = finite_or_zero(world_w * zoom);
            let height = finite_or_zero(world_h * zoom);
            let runs = layout
                .runs
                .iter()
                .map(|run| {
                    let corners = [
                        Vec2::new(run.x, run.y),
                        Vec2::new(run.x + run.width, run.y),
                        Vec2::new(run.x + run.width, run.y + run.height),
                        Vec2::new(run.x, run.y + run.height),
                    ];
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for local in corners {
                        let pt = safe_world_to_screen(
                            engine.camera,
                            node_local_to_world(local, eff_bounds, rot),
                        );
                        min_x = min_x.min(pt.x);
                        min_y = min_y.min(pt.y);
                        max_x = max_x.max(pt.x);
                        max_y = max_y.max(pt.y);
                    }
                    CardRunInspection {
                        left: finite_or_zero(min_x),
                        top: finite_or_zero(min_y),
                        right: finite_or_zero(max_x),
                        bottom: finite_or_zero(max_y),
                        kind: run.kind,
                        text: run.text.clone(),
                    }
                })
                .collect();
            Some(CardInspection {
                id: node.id.0.clone(),
                left: tl.x,
                top: tl.y,
                right: finite_or_zero(tl.x + width),
                bottom: finite_or_zero(tl.y + height),
                width,
                height,
                rotation_rad: finite_or_zero(rot),
                chrome: style.chrome,
                font: style.font,
                is_editing: editing_id == Some(&node.id),
                is_locked: node.is_locked(),
                runs,
            })
        })
        .collect()
}

fn project_sections(
    engine: &CanvasEngine,
    scene: &EffectiveScene<'_>,
    nodes: &[&Node],
    view_world: Rect,
    zoom: f64,
) -> Vec<SectionInspection> {
    nodes
        .iter()
        .filter_map(|node| {
            let NodeKind::Section { title, .. } = &node.kind else {
                return None;
            };
            let bounds = scene.node_bounds_raw(node);
            let hdr = scene.section_header_rect(node);
            if !bounds.intersects(view_world) && !hdr.intersects(view_world) {
                return None;
            }
            let tl = safe_world_to_screen(engine.camera, Vec2::new(bounds.x, bounds.y));
            let htl = safe_world_to_screen(engine.camera, Vec2::new(hdr.x, hdr.y));
            Some(SectionInspection {
                id: node.id.0.clone(),
                left: tl.x,
                top: tl.y,
                width: finite_or_zero(bounds.width * zoom),
                height: finite_or_zero(bounds.height * zoom),
                title: title.clone(),
                pill_left: htl.x,
                pill_top: htl.y,
                pill_width: finite_or_zero(hdr.width * zoom),
                pill_height: finite_or_zero(hdr.height * zoom),
                is_editing: engine.inline_edit.section.as_ref() == Some(&node.id),
            })
        })
        .collect()
}

#[must_use]
pub(crate) fn connector_label_pill_screen_size(label: &str, is_editing: bool) -> (f64, f64) {
    #[expect(clippy::cast_precision_loss, reason = "label char count to f64 width")]
    let raw_w = (label.chars().count() as f64 * 8.0 + 28.0).clamp(56.0, 200.0);
    let pill_w = if is_editing && label.is_empty() {
        84.0
    } else {
        raw_w
    };
    (pill_w, 24.0)
}

fn project_connectors(
    engine: &CanvasEngine,
    scene: &EffectiveScene<'_>,
    nodes: &[&Node],
    view_world: Rect,
) -> Vec<ConnectorInspection> {
    nodes
        .iter()
        .filter_map(|node| {
            let NodeKind::Connector { label, .. } = &node.kind else {
                return None;
            };
            let bounds = connector_bounds_in_scene(scene, &engine.sync.text, node);
            if !bounds.intersects(view_world) {
                return None;
            }
            let route = route_connector_in_scene(scene, &engine.sync.text, node)?;
            let start_s = safe_world_to_screen(engine.camera, route.start_pos);
            let end_s = safe_world_to_screen(engine.camera, route.end_pos);
            let label_str = label.as_deref().unwrap_or("").to_owned();
            let is_editing = engine.inline_edit.connector.as_ref() == Some(&node.id);
            let (label_left, label_top, label_width, label_height) =
                if !label_str.is_empty() || is_editing {
                    let mid_s = safe_world_to_screen(engine.camera, connector_midpoint(&route));
                    let (pill_w, pill_h) = connector_label_pill_screen_size(&label_str, is_editing);
                    (
                        Some(finite_or_zero(mid_s.x - pill_w * 0.5)),
                        Some(finite_or_zero(mid_s.y - pill_h * 0.5)),
                        Some(pill_w),
                        Some(pill_h),
                    )
                } else {
                    (None, None, None, None)
                };
            Some(ConnectorInspection {
                id: node.id.0.clone(),
                start_x: start_s.x,
                start_y: start_s.y,
                end_x: end_s.x,
                end_y: end_s.y,
                label: label_str,
                label_left,
                label_top,
                label_width,
                label_height,
                is_editing,
            })
        })
        .collect()
}

fn map_snap_guide(g: &crate::select::ScreenSnapGuide) -> SnapGuideInspection {
    if g.is_gap {
        if (g.y1 - g.y2).abs() > (g.x1 - g.x2).abs() {
            SnapGuideInspection {
                axis: "gap_y",
                pos: finite_or_zero(g.y2),
            }
        } else {
            SnapGuideInspection {
                axis: "gap_x",
                pos: finite_or_zero(g.x2),
            }
        }
    } else if (g.x1 - g.x2).abs() <= 1e-3 {
        SnapGuideInspection {
            axis: "x",
            pos: finite_or_zero(g.x1),
        }
    } else {
        SnapGuideInspection {
            axis: "y",
            pos: finite_or_zero(g.y1),
        }
    }
}

fn project_selection(engine: &CanvasEngine) -> SelectionInspection {
    let ov = project_selection_overlay(engine);
    let connector_handles = ov.connector_handles.map_or_else(Vec::new, |ch| {
        vec![
            ConnectorHandleInspection {
                kind: "start",
                x: finite_or_zero(ch.start.x),
                y: finite_or_zero(ch.start.y),
                bound: ch.start_bound,
            },
            ConnectorHandleInspection {
                kind: "end",
                x: finite_or_zero(ch.end.x),
                y: finite_or_zero(ch.end.y),
                bound: ch.end_bound,
            },
        ]
    });
    let snap_guides = ov.snap_guides.iter().map(map_snap_guide).collect();

    SelectionInspection {
        selected_count: ov.selected_ids.len(),
        selected_ids: ov.selected_ids,
        r#box: ov.selection_box.map(|b| SelectionBoxInspection {
            left: finite_or_zero(b.x),
            top: finite_or_zero(b.y),
            width: finite_or_zero(b.width),
            height: finite_or_zero(b.height),
            rotation_rad: finite_or_zero(b.rotation_rad),
        }),
        handles: ov
            .handles
            .into_iter()
            .map(|h| PointHandleInspection {
                kind: h.kind,
                x: finite_or_zero(h.x),
                y: finite_or_zero(h.y),
            })
            .collect(),
        rotate_handle: ov.rotate_handle.map(|p| PointInspection {
            x: finite_or_zero(p.x),
            y: finite_or_zero(p.y),
        }),
        hover_box: ov.hover_box.map(|b| RectInspection {
            left: finite_or_zero(b.x),
            top: finite_or_zero(b.y),
            width: finite_or_zero(b.width),
            height: finite_or_zero(b.height),
        }),
        marquee: ov.marquee.map(|m| RectInspection {
            left: finite_or_zero(m.x),
            top: finite_or_zero(m.y),
            width: finite_or_zero(m.width),
            height: finite_or_zero(m.height),
        }),
        lasso_points: ov
            .lasso_polygon
            .into_iter()
            .map(|p| PointInspection {
                x: finite_or_zero(p.x),
                y: finite_or_zero(p.y),
            })
            .collect(),
        snap_guides,
        connector_handles,
        connector_snap_point: ov.connector_snap_point.map(|p| PointInspection {
            x: finite_or_zero(p.x),
            y: finite_or_zero(p.y),
        }),
    }
}

fn project_media(
    engine: &CanvasEngine,
    scene: &EffectiveScene<'_>,
    nodes: &[&Node],
    zoom: f64,
) -> Vec<MediaInspection> {
    nodes
        .iter()
        .filter_map(|node| {
            let NodeKind::Media { source, is_locked } = &node.kind else {
                return None;
            };
            let bounds = scene.node_bounds_raw(node);
            let tl = safe_world_to_screen(engine.camera, Vec2::new(bounds.x, bounds.y));
            let (kind, sha256, page_index) = match source {
                MediaSource::Image { blob, .. } => ("image", blob.0.clone(), None),
                MediaSource::PdfPage { blob, page_index } => {
                    ("pdf_page", blob.0.clone(), Some(*page_index))
                }
            };
            let status = if source.is_valid() {
                engine
                    .media_statuses
                    .get(&(sha256.to_ascii_lowercase(), page_index))
                    .copied()
                    .unwrap_or(MediaAssetStatus::Loading)
            } else {
                MediaAssetStatus::Error
            };
            Some(MediaInspection {
                id: node.id.0.clone(),
                left: tl.x,
                top: tl.y,
                width: finite_or_zero(bounds.width * zoom),
                height: finite_or_zero(bounds.height * zoom),
                kind,
                sha256,
                page_index,
                is_locked: *is_locked,
                status: status.as_str(),
            })
        })
        .collect()
}

fn project_widgets(engine: &CanvasEngine, viewport: Vec2) -> Vec<WidgetInspection> {
    engine
        .visible_widgets(viewport)
        .into_iter()
        .map(|w| {
            let has_snapshot = w
                .snapshot_data_url
                .as_deref()
                .is_some_and(is_safe_widget_snapshot_url);
            let status = if w.error_message.is_some() {
                "error"
            } else if has_snapshot {
                "snapshot"
            } else {
                "preview"
            };
            WidgetInspection {
                id: w.node_id,
                left: finite_or_zero(w.screen_x),
                top: finite_or_zero(w.screen_y),
                width: finite_or_zero(w.screen_width),
                height: finite_or_zero(w.screen_height),
                active: w.is_interacting,
                has_snapshot,
                status,
            }
        })
        .collect()
}

fn project_peers(engine: &CanvasEngine) -> Vec<PeerInspection> {
    engine
        .peers
        .project_screen(engine.camera)
        .into_iter()
        .filter_map(|p| {
            let (Some(x), Some(y)) = (p.screen_x, p.screen_y) else {
                return None;
            };
            Some(PeerInspection {
                peer_id: p.client_id,
                name: p.display_name,
                x: finite_or_zero(x),
                y: finite_or_zero(y),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ActionId, KeyPress, ToolMode, WidgetCreateSpec};
    use canvas_math::Oklch;
    use canvas_schema::{
        BlobHash, BoardId, ClientId, ClientKind, Command, ConnectorCap, ConnectorEndpoint, NodeId,
        PeerPresence,
    };
    use std::collections::BTreeMap;

    fn make_inspection_test_nodes(sec_id: &NodeId, conn_id: &NodeId) -> Vec<Node> {
        let hash_a = BlobHash("a".repeat(64));
        let hash_b = BlobHash("b".repeat(64));
        vec![
            Node {
                id: sec_id.clone(),
                parent: None,
                bounds: Rect::new(20.0, 20.0, 400.0, 300.0),
                rotation_rad: 0.0,
                z_order: "0a".to_owned(),
                kind: NodeKind::Section {
                    title: "Group Area".to_owned(),
                    fill: Oklch::new(0.62, 0.0, 0.0, 0.14),
                },
                extra: BTreeMap::new(),
            },
            Node {
                id: conn_id.clone(),
                parent: None,
                bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                rotation_rad: 0.0,
                z_order: "a1".to_owned(),
                kind: NodeKind::Connector {
                    start: ConnectorEndpoint::Free {
                        pos: Vec2::new(60.0, 60.0),
                    },
                    end: ConnectorEndpoint::Free {
                        pos: Vec2::new(300.0, 200.0),
                    },
                    color: Oklch::new(0.54, 0.0, 0.0, 1.0),
                    width: 2.5,
                    start_cap: ConnectorCap::None,
                    end_cap: ConnectorCap::Arrow,
                    label: Some("links".to_owned()),
                },
                extra: BTreeMap::new(),
            },
            Node {
                id: NodeId("media-img".to_owned()),
                parent: None,
                bounds: Rect::new(320.0, 40.0, 120.0, 90.0),
                rotation_rad: 0.0,
                z_order: "a2".to_owned(),
                kind: NodeKind::Media {
                    source: MediaSource::Image {
                        blob: hash_a,
                        mime: "image/png".to_owned(),
                    },
                    is_locked: false,
                },
                extra: BTreeMap::new(),
            },
            Node {
                id: NodeId("media-pdf".to_owned()),
                parent: None,
                bounds: Rect::new(320.0, 160.0, 120.0, 160.0),
                rotation_rad: 0.0,
                z_order: "a3".to_owned(),
                kind: NodeKind::Media {
                    source: MediaSource::PdfPage {
                        blob: hash_b,
                        page_index: 2,
                    },
                    is_locked: true,
                },
                extra: BTreeMap::new(),
            },
        ]
    }

    fn assert_card_section_connector_json(val: &serde_json::Value) {
        assert_eq!(val["viewport"]["width"], 1000.0);
        assert_eq!(val["viewport"]["dpr"], 2.0);
        assert_eq!(val["fontGeneration"], 1);
        assert_eq!(val["cards"].as_array().unwrap().len(), 1);
        assert!(val["cards"][0]["rotationRad"].as_f64().unwrap() > 0.2);
        assert!(!val["cards"][0]["runs"].as_array().unwrap().is_empty());
        assert_eq!(val["sections"][0]["isEditing"], true);
        assert_eq!(val["connectors"][0]["isEditing"], true);
        assert!(val["connectors"][0]["labelLeft"].is_f64());
        assert!(val["selection"]["box"].is_object());
        assert_eq!(val["selection"]["handles"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn inspect_viewport_projects_cards_sections_connectors_and_selection() {
        let mut engine = CanvasEngine::new(BoardId("inspect-1".to_owned()));
        engine.set_dpr(2.0);
        let _ = engine.prepare_frame(Vec2::new(1000.0, 700.0));

        let card_id = engine
            .create_card(Rect::new(40.0, 50.0, 200.0, 140.0), "Hello $E=mc^2$")
            .unwrap();
        let mut rot_card = engine.doc().nodes.get(&card_id).unwrap().clone();
        rot_card.rotation_rad = 0.25;
        engine
            .dispatch(&Command::UpdateNodes {
                nodes: vec![rot_card],
                agent_turn: None,
            })
            .unwrap();

        let sec_id = NodeId("sec-1".to_owned());
        let conn_id = NodeId("conn-1".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: make_inspection_test_nodes(&sec_id, &conn_id),
                agent_turn: None,
            })
            .unwrap();

        engine.set_editing_section(Some(sec_id));
        engine.set_editing_connector(Some(conn_id));
        engine.selection.insert(card_id);
        assert!(engine.register_font("sans".to_owned(), vec![1, 2, 3]));

        let val: serde_json::Value = serde_json::to_value(engine.inspect_viewport()).unwrap();
        assert_card_section_connector_json(&val);
    }

    #[test]
    fn inspect_viewport_projects_media_widgets_and_peers() {
        let mut engine = CanvasEngine::new(BoardId("inspect-2".to_owned()));
        let vp = Vec2::new(1000.0, 700.0);
        let _ = engine.prepare_frame(vp);

        let sec_id = NodeId("sec-2".to_owned());
        let conn_id = NodeId("conn-2".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: make_inspection_test_nodes(&sec_id, &conn_id),
                agent_turn: None,
            })
            .unwrap();
        let _ = engine
            .create_widget(
                Rect::new(500.0, 60.0, 220.0, 140.0),
                WidgetCreateSpec {
                    bundle_id: "ai.test".to_owned(),
                    title: Some("Stats".to_owned()),
                    html: None,
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            )
            .unwrap();
        let _ = engine.receive_sync_msg(canvas_schema::SyncServerMsg::PeerPresence {
            peers: vec![PeerPresence {
                client_id: ClientId("peer-2".to_owned()),
                display_name: "Alice".to_owned(),
                is_agent: false,
                client_kind: ClientKind::Web,
                cursor: Some(Vec2::new(250.0, 180.0)),
                tool: "select".to_owned(),
                hue: 180.0,
                wet_ink: None,
                ephemeral: None,
            }],
        });

        let val: serde_json::Value = serde_json::to_value(engine.inspect_viewport()).unwrap();
        assert_eq!(val["media"].as_array().unwrap().len(), 2);
        assert_eq!(val["media"][0]["kind"], "image");
        assert_eq!(val["media"][0]["sha256"], "a".repeat(64));
        assert_eq!(val["media"][1]["kind"], "pdf_page");
        assert_eq!(val["media"][1]["pageIndex"], 2);
        assert_eq!(val["media"][1]["isLocked"], true);
        assert_eq!(val["widgets"][0]["status"], "preview");
        assert_eq!(val["peers"][0]["peerId"], "peer-2");
        assert_eq!(val["peers"][0]["name"], "Alice");

        let _ = engine.run_action(ActionId::ToolSelect, vp);
        let _ = engine.handle_key_down(
            &KeyPress {
                key: "Escape",
                code: "Escape",
                mods: 0,
                now_ms: 1,
            },
            vp,
        );
        assert_eq!(engine.tool_mode, ToolMode::Select);
    }

    #[test]
    fn snap_guide_inspection_distinguishes_horizontal_and_vertical_gaps() {
        let gap_x = map_snap_guide(&crate::select::ScreenSnapGuide {
            x1: 100.0,
            y1: 50.0,
            x2: 140.0,
            y2: 50.0,
            is_gap: true,
        });
        assert_eq!(gap_x.axis, "gap_x");
        assert!((gap_x.pos - 140.0).abs() < 1e-6);

        let gap_y = map_snap_guide(&crate::select::ScreenSnapGuide {
            x1: 50.0,
            y1: 100.0,
            x2: 50.0,
            y2: 160.0,
            is_gap: true,
        });
        assert_eq!(gap_y.axis, "gap_y");
        assert!((gap_y.pos - 160.0).abs() < 1e-6);
    }
}
