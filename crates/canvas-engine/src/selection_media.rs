use crate::CanvasEngine;
use crate::geometry::{node_local_to_world, world_to_node_local};
use crate::select::MIN_NODE_SIZE;
use crate::selection_style::{
    PropertyFold, PropertyState, fold_active_property, fold_selected_nodes,
    is_selection_style_active, mutate_selected_nodes,
};
use crate::state::{ResizeHandle, ResizingState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{MediaFrame, Node, NodeId, NodeKind, is_valid_media_crop};
use serde::Serialize;

/// Aggregated media presentation & crop state projected when selection includes `NodeKind::Media`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MediaStyleView {
    pub frame: PropertyState<MediaFrame>,
    pub is_cropped: PropertyState<bool>,
    pub is_cropping: bool,
}

#[derive(Default)]
struct MediaStyleFold {
    frame: PropertyFold<MediaFrame>,
    is_cropped: PropertyFold<bool>,
}

/// Returns the single selected unlocked `Media` node ID if eligible for interactive crop mode.
#[must_use]
pub(crate) fn single_croppable_media_id(engine: &CanvasEngine) -> Option<NodeId> {
    if engine.selection.len() != 1 {
        return None;
    }
    let id = engine.selection.iter().next()?;
    let node = engine.sync.view_doc.nodes.get(id)?;
    matches!(
        node.kind,
        NodeKind::Media {
            is_locked: false,
            ..
        }
    )
    .then(|| id.clone())
}

/// Returns `true` when interactive crop mode is actively bound to `node_id`.
#[must_use]
pub(crate) fn is_node_cropping(engine: &CanvasEngine, node_id: &NodeId) -> bool {
    engine.inline_edit.cropping_media.as_ref() == Some(node_id)
        && single_croppable_media_id(engine).as_ref() == Some(node_id)
}

/// Aggregated lock state projected when the selection targets one or more `Media` nodes.
#[must_use]
pub fn selected_media_lock(engine: &CanvasEngine) -> Option<PropertyState<bool>> {
    fold_active_property(
        engine,
        |node| match &node.kind {
            NodeKind::Media { is_locked, .. } => Some(*is_locked),
            _ => None,
        },
        |a, b| a == b,
    )
}

#[must_use]
pub fn selected_media_style(engine: &CanvasEngine) -> Option<MediaStyleView> {
    if !is_selection_style_active(engine) {
        return None;
    }
    let fold = fold_selected_nodes(engine, |acc: &mut MediaStyleFold, node| {
        if let NodeKind::Media { crop, frame, .. } = &node.kind {
            acc.frame.push_eq(*frame);
            acc.is_cropped.push_eq(crop.is_some());
        }
    });
    let is_cropping = single_croppable_media_id(engine)
        .is_some_and(|id| engine.inline_edit.cropping_media.as_ref() == Some(&id));
    Some(MediaStyleView {
        frame: fold.frame.finish()?,
        is_cropped: fold.is_cropped.finish()?,
        is_cropping,
    })
}

fn normalize_crop(crop: Option<Rect>) -> Option<Rect> {
    let rect = crop.filter(|&c| is_valid_media_crop(c))?;
    let uv_x = rect.x.clamp(0.0, 0.99);
    let uv_y = rect.y.clamp(0.0, 0.99);
    let uv_w = rect.width.clamp(0.01, 1.0 - uv_x);
    let uv_h = rect.height.clamp(0.01, 1.0 - uv_y);
    if uv_x < 1e-3 && uv_y < 1e-3 && (1.0 - uv_w) < 1e-3 && (1.0 - uv_h) < 1e-3 {
        None
    } else {
        Some(Rect::new(uv_x, uv_y, uv_w, uv_h))
    }
}

/// Set frame treatment (`None`, `Subtle`, `Photo`) across targeted `Media` nodes atomically.
pub fn set_selection_media_frame(engine: &mut CanvasEngine, frame: MediaFrame) {
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Media { .. }),
        |_, next| {
            if let NodeKind::Media { frame: f, .. } = &mut next.kind {
                *f = frame;
            }
            true
        },
    );
}

/// Set normalized `0..1` UV crop rect across targeted unlocked `Media` nodes atomically.
pub fn set_selection_media_crop(engine: &mut CanvasEngine, crop: Option<Rect>) {
    let clean = normalize_crop(crop);
    mutate_selected_nodes(
        engine,
        |n| {
            matches!(
                n.kind,
                NodeKind::Media {
                    is_locked: false,
                    ..
                }
            )
        },
        |_, next| {
            if let NodeKind::Media { crop: c, .. } = &mut next.kind {
                *c = clean;
            }
            true
        },
    );
}

/// Clear non-destructive crop across targeted unlocked `Media` nodes and restore their full uncropped bounds.
pub fn reset_selection_media_crop(engine: &mut CanvasEngine) {
    engine.inline_edit.cropping_media = None;
    mutate_selected_nodes(
        engine,
        |n| {
            matches!(
                n.kind,
                NodeKind::Media {
                    is_locked: false,
                    crop: Some(_),
                    ..
                }
            )
        },
        |_, next| {
            let NodeKind::Media { crop, .. } = &mut next.kind else {
                return false;
            };
            let Some(old) = crop.take() else {
                return false;
            };
            if old.width > 1e-3 && old.height > 1e-3 {
                let full_w = next.bounds.width / old.width;
                let full_h = next.bounds.height / old.height;
                let full_center_local = Vec2::new((0.5 - old.x) * full_w, (0.5 - old.y) * full_h);
                let world_center =
                    node_local_to_world(full_center_local, next.bounds, next.rotation_rad);
                next.bounds = Rect::new(
                    world_center.x - full_w * 0.5,
                    world_center.y - full_h * 0.5,
                    full_w,
                    full_h,
                );
            }
            true
        },
    );
}

/// Compute updated `(bounds, crop)` while dragging a resize handle in interactive media crop mode.
#[must_use]
pub(crate) fn compute_cropped_resize(
    orig: &Node,
    res: &ResizingState,
    world: Vec2,
) -> (Rect, Option<Rect>) {
    let orig_crop = match &orig.kind {
        NodeKind::Media { crop: Some(c), .. } if is_valid_media_crop(*c) => *c,
        _ => Rect::new(0.0, 0.0, 1.0, 1.0),
    };
    let full_w = orig.bounds.width / orig_crop.width.max(0.01);
    let full_h = orig.bounds.height / orig_crop.height.max(0.01);
    let min_left = -orig_crop.x * full_w;
    let min_top = -orig_crop.y * full_h;
    let max_right = min_left + full_w;
    let max_bottom = min_top + full_h;
    let min_w = MIN_NODE_SIZE.min(full_w * 0.5).max(full_w * 0.01);
    let min_h = MIN_NODE_SIZE.min(full_h * 0.5).max(full_h * 0.01);

    let local = world_to_node_local(world, orig.bounds, orig.rotation_rad);
    let mut left = 0.0;
    let mut top = 0.0;
    let mut right = orig.bounds.width;
    let mut bottom = orig.bounds.height;

    match res.handle {
        ResizeHandle::W | ResizeHandle::Nw | ResizeHandle::Sw => {
            left = local.x.clamp(min_left, right - min_w);
        }
        ResizeHandle::E | ResizeHandle::Ne | ResizeHandle::Se => {
            right = local.x.clamp(left + min_w, max_right);
        }
        ResizeHandle::N | ResizeHandle::S => {}
    }
    match res.handle {
        ResizeHandle::N | ResizeHandle::Nw | ResizeHandle::Ne => {
            top = local.y.clamp(min_top, bottom - min_h);
        }
        ResizeHandle::S | ResizeHandle::Sw | ResizeHandle::Se => {
            bottom = local.y.clamp(top + min_h, max_bottom);
        }
        ResizeHandle::E | ResizeHandle::W => {}
    }

    let new_w = (right - left).max(min_w);
    let new_h = (bottom - top).max(min_h);
    let world_center = node_local_to_world(
        Vec2::new((left + right) * 0.5, (top + bottom) * 0.5),
        orig.bounds,
        orig.rotation_rad,
    );
    let next_bounds = Rect::new(
        world_center.x - new_w * 0.5,
        world_center.y - new_h * 0.5,
        new_w,
        new_h,
    );
    let next_crop = normalize_crop(Some(Rect::new(
        (left - min_left) / full_w,
        (top - min_top) / full_h,
        new_w / full_w,
        new_h / full_h,
    )));
    (next_bounds, next_crop)
}

impl CanvasEngine {
    pub fn set_selection_media_frame(&mut self, frame: MediaFrame) {
        set_selection_media_frame(self, frame);
    }

    pub fn set_selection_media_crop(&mut self, crop: Option<Rect>) {
        set_selection_media_crop(self, crop);
    }

    pub fn reset_selection_media_crop(&mut self) {
        reset_selection_media_crop(self);
    }

    pub fn set_media_cropping(&mut self, active: bool) {
        self.inline_edit.cropping_media = if active {
            single_croppable_media_id(self)
        } else {
            None
        };
        self.needs_redraw = true;
    }
}
