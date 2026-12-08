use crate::geometry::rect_center;
use crate::state::{
    ActiveErase, CreatingConnectorState, DraggingConnectorEndState, DraggingState, ResizingState,
    RotatingState, ToolState, WetInkStroke,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    ConnectorEndpoint, DraftRectKind, EphemeralDraft, EphemeralScene, InkLiveTransform, InkStroke,
    LiveNodePose, Node, NodeKind, TextSizing,
};
use canvas_sync::BoardDoc;

/// Resolved smoothed pose override for a single node at the current animation frame.
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedPose {
    pub bounds: Rect,
    pub rotation_rad: f64,
    pub ink_transform: Option<InkLiveTransform>,
    pub connector_endpoints: Option<(ConnectorEndpoint, ConnectorEndpoint)>,
    pub text_sizing: Option<TextSizing>,
    pub media_crop: Option<Rect>,
}

/// Resolved smoothed in-flight creation draft ready for GPU packing.
#[derive(Debug, Clone)]
pub enum ResolvedDraft<'a> {
    WetInk {
        stroke: &'a InkStroke,
        revealed: f64,
    },
    RectPreview {
        bounds: Rect,
        rect_kind: DraftRectKind,
    },
    ConnectorPreview {
        start: ConnectorEndpoint,
        end: ConnectorEndpoint,
    },
}

/// True when `tool` represents an active manipulation, creation, or dimming gesture that emits
/// an ephemeral peer overlay.
#[must_use]
pub fn tool_has_ephemeral(tool: &ToolState) -> bool {
    match tool {
        ToolState::DrawingInk(_)
        | ToolState::Dragging(_)
        | ToolState::Resizing(_)
        | ToolState::Rotating(_)
        | ToolState::DraggingConnectorEnd(_)
        | ToolState::CreatingCard { .. }
        | ToolState::CreatingText { .. }
        | ToolState::CreatingSection { .. }
        | ToolState::CreatingConnector(_) => true,
        ToolState::Erasing(erase) => !erase.pending_removals.is_empty(),
        ToolState::Idle
        | ToolState::Panning { .. }
        | ToolState::Marquee { .. }
        | ToolState::Lasso { .. }
        | ToolState::EditingText { .. }
        | ToolState::InteractingWidget { .. } => false,
    }
}

/// Derive a compact `EphemeralScene` snapshot directly from the active local `ToolState` + `BoardDoc`.
#[must_use]
pub fn extract_ephemeral_scene(
    doc: &BoardDoc,
    tool: &ToolState,
    gesture_id: u64,
) -> Option<EphemeralScene> {
    let scene = match tool {
        ToolState::Dragging(drag) => extract_drag(doc, drag, gesture_id),
        ToolState::Resizing(res) => extract_resize(doc, res, gesture_id),
        ToolState::Rotating(rot) => extract_rotate(doc, rot, gesture_id),
        ToolState::DraggingConnectorEnd(st) => extract_connector_end(doc, st, gesture_id),
        ToolState::DrawingInk(wet) => extract_wet_ink(wet, gesture_id),
        ToolState::CreatingCard {
            start_world,
            current_world,
        } => extract_rect_draft(
            *start_world,
            *current_world,
            DraftRectKind::Card,
            gesture_id,
        ),
        ToolState::CreatingText {
            start_world,
            current_world,
        } => extract_rect_draft(
            *start_world,
            *current_world,
            DraftRectKind::Text,
            gesture_id,
        ),
        ToolState::CreatingSection {
            start_world,
            current_world,
        } => extract_rect_draft(
            *start_world,
            *current_world,
            DraftRectKind::Section,
            gesture_id,
        ),
        ToolState::CreatingConnector(cc) => extract_connector_draft(cc, gesture_id),
        ToolState::Erasing(erase) => extract_erase(erase, gesture_id),
        _ => return None,
    };
    (!scene.is_empty()).then_some(scene)
}

fn extract_drag(doc: &BoardDoc, drag: &DraggingState, gesture_id: u64) -> EphemeralScene {
    let mut poses = Vec::with_capacity(drag.originals.len());
    for (id, orig) in &drag.originals {
        let Some(cur) = doc.nodes.get(id) else {
            continue;
        };
        let ink_transform = matches!(orig.kind, NodeKind::Ink(_)).then(|| InkLiveTransform {
            dx: drag.current_delta.x,
            dy: drag.current_delta.y,
            pivot: rect_center(orig.bounds),
            d_rot: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
        });
        poses.push(build_pose(cur, ink_transform));
    }
    EphemeralScene {
        gesture_id,
        poses,
        draft: None,
        dimmed: Vec::new(),
    }
}

fn extract_resize(doc: &BoardDoc, res: &ResizingState, gesture_id: u64) -> EphemeralScene {
    let mut poses = Vec::with_capacity(res.originals.len());
    for (id, orig) in &res.originals {
        let Some(cur) = doc.nodes.get(id) else {
            continue;
        };
        let ink_transform = matches!(orig.kind, NodeKind::Ink(_)).then(|| {
            let orig_c = rect_center(orig.bounds);
            let cur_c = rect_center(cur.bounds);
            let sx = if orig.bounds.width > 1e-4 {
                cur.bounds.width / orig.bounds.width
            } else {
                1.0
            };
            let sy = if orig.bounds.height > 1e-4 {
                cur.bounds.height / orig.bounds.height
            } else {
                1.0
            };
            InkLiveTransform {
                dx: cur_c.x - orig_c.x,
                dy: cur_c.y - orig_c.y,
                pivot: orig_c,
                d_rot: 0.0,
                scale_x: sx,
                scale_y: sy,
            }
        });
        poses.push(build_pose(cur, ink_transform));
    }
    EphemeralScene {
        gesture_id,
        poses,
        draft: None,
        dimmed: Vec::new(),
    }
}

fn extract_rotate(doc: &BoardDoc, rot: &RotatingState, gesture_id: u64) -> EphemeralScene {
    let mut poses = Vec::with_capacity(rot.originals.len());
    for (id, orig) in &rot.originals {
        let Some(cur) = doc.nodes.get(id) else {
            continue;
        };
        let ink_transform = matches!(orig.kind, NodeKind::Ink(_)).then_some(InkLiveTransform {
            dx: 0.0,
            dy: 0.0,
            pivot: rot.pivot_world,
            d_rot: rot.delta_rad,
            scale_x: 1.0,
            scale_y: 1.0,
        });
        poses.push(build_pose(cur, ink_transform));
    }
    EphemeralScene {
        gesture_id,
        poses,
        draft: None,
        dimmed: Vec::new(),
    }
}

fn extract_connector_end(
    doc: &BoardDoc,
    st: &DraggingConnectorEndState,
    gesture_id: u64,
) -> EphemeralScene {
    let poses = doc
        .nodes
        .get(&st.node_id)
        .map(|cur| vec![build_pose(cur, None)])
        .unwrap_or_default();
    EphemeralScene {
        gesture_id,
        poses,
        draft: None,
        dimmed: Vec::new(),
    }
}

fn extract_wet_ink(wet: &WetInkStroke, gesture_id: u64) -> EphemeralScene {
    let stroke = InkStroke {
        origin: wet.origin,
        created_at_ms: wet.created_at_ms,
        color: wet.color,
        base_width: wet.base_width,
        points: wet.points.clone(),
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    EphemeralScene {
        gesture_id,
        poses: Vec::new(),
        draft: Some(EphemeralDraft::WetInk { stroke }),
        dimmed: Vec::new(),
    }
}

fn extract_rect_draft(
    start: Vec2,
    current: Vec2,
    rect_kind: DraftRectKind,
    gesture_id: u64,
) -> EphemeralScene {
    let min_x = start.x.min(current.x);
    let min_y = start.y.min(current.y);
    let bounds = Rect::new(
        min_x,
        min_y,
        (start.x - current.x).abs(),
        (start.y - current.y).abs(),
    );
    let draft = (bounds.width >= 2.0 || bounds.height >= 2.0)
        .then_some(EphemeralDraft::RectPreview { bounds, rect_kind });
    EphemeralScene {
        gesture_id,
        poses: Vec::new(),
        draft,
        dimmed: Vec::new(),
    }
}

fn extract_connector_draft(cc: &CreatingConnectorState, gesture_id: u64) -> EphemeralScene {
    let end = cc.hover_target.as_ref().map_or(
        ConnectorEndpoint::Free {
            pos: cc.current_world,
        },
        |(ep, _)| ep.clone(),
    );
    EphemeralScene {
        gesture_id,
        poses: Vec::new(),
        draft: Some(EphemeralDraft::ConnectorPreview {
            start: cc.start.clone(),
            end,
        }),
        dimmed: Vec::new(),
    }
}

fn extract_erase(erase: &ActiveErase, gesture_id: u64) -> EphemeralScene {
    EphemeralScene {
        gesture_id,
        poses: Vec::new(),
        draft: None,
        dimmed: erase.pending_removals.iter().cloned().collect(),
    }
}

fn build_pose(cur: &Node, ink_transform: Option<InkLiveTransform>) -> LiveNodePose {
    let (connector_endpoints, text_sizing, media_crop) = match &cur.kind {
        NodeKind::Connector { start, end, .. } => (Some((start.clone(), end.clone())), None, None),
        NodeKind::Card { style, .. } => (None, Some(style.sizing), None),
        NodeKind::Media { crop, .. } => (None, None, *crop),
        _ => (None, None, None),
    };
    LiveNodePose {
        node_id: cur.id.clone(),
        bounds: cur.bounds,
        rotation_rad: cur.rotation_rad,
        ink_transform,
        connector_endpoints,
        text_sizing,
        media_crop,
    }
}
