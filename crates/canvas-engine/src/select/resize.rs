use super::drag::collect_selected_originals;
use super::resize_math::{
    ResizeOpts, clamp_card_rect_to_layout, is_height_handle, is_width_handle, resize_axis_aligned,
    resize_card_single_rotated, resize_single_rotated,
};
use super::{MIN_NODE_SIZE, MIN_SECTION_SIZE};
use crate::CanvasEngine;
use crate::geometry::{
    LayoutHook, descendants_of, effective_node_bounds_with_layout, effective_node_rotation,
    layout_card_cached, scale_ink_in_bounds,
};
use crate::state::{ResizeHandle, ResizingState, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{CardChrome, ConnectorEndpoint, Node, NodeId, NodeKind, TextSizing};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::{BTreeMap, BTreeSet};

/// Return `true` when the active selection contains at least one unlocked resizable node.
#[must_use]
pub(super) fn can_resize_selection_in_doc(doc: &BoardDoc, selection: &BTreeSet<NodeId>) -> bool {
    for id in selection {
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if matches!(node.kind, NodeKind::Group) {
            for desc_id in descendants_of(doc, id) {
                if let Some(desc) = doc.nodes.get(&desc_id)
                    && !matches!(desc.kind, NodeKind::Group)
                    && desc.is_resizable()
                {
                    return true;
                }
            }
        } else if node.is_resizable() {
            return true;
        }
    }
    false
}

#[must_use]
pub(super) fn can_resize_selection(engine: &CanvasEngine) -> bool {
    can_resize_selection_in_doc(&engine.sync.view_doc, &engine.selection)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ResizeFlags {
    pub(crate) aspect_lock: bool,
    pub(crate) from_center: bool,
}

fn resize_default_aspect_lock(originals: &BTreeMap<NodeId, Node>) -> bool {
    let mut saw_resizable = false;
    for node in originals.values() {
        if !node.supports_aspect_lock() {
            continue;
        }
        saw_resizable = true;
        if !node.is_aspect_locked() {
            return false;
        }
    }
    saw_resizable
}

pub(super) fn pointer_move_resize(engine: &mut CanvasEngine, world: Vec2, shift: bool, alt: bool) {
    let (state, aspect_lock) = {
        let ToolState::Resizing(res) = &mut engine.tool else {
            return;
        };
        let aspect_lock = resize_default_aspect_lock(&res.originals) || shift;
        res.last_preview = Some((world, aspect_lock, alt));
        (res.clone(), aspect_lock)
    };
    let font_gen = engine.fonts.generation();
    apply_resize_preview(
        &mut engine.sync.view_doc,
        (&engine.sync.text, Some((&engine.layout_runtime, font_gen))),
        &state,
        world,
        ResizeFlags {
            aspect_lock,
            from_center: alt,
        },
    );
}

pub(super) fn begin_resize(
    engine: &mut CanvasEngine,
    handle: ResizeHandle,
    initial_box: Rect,
    group_rotation: f64,
    start_world: Vec2,
) {
    if !can_resize_selection(engine) {
        return;
    }
    // Resizing a single Section resizes ONLY the Section itself without squishing its children!
    let include_section_children = false;
    let originals = collect_selected_originals(engine, include_section_children);
    if originals.is_empty() {
        return;
    }
    let crop_media = originals.len() == 1
        && originals.keys().next().is_some_and(|id| {
            crate::selection_style::selection_media::is_node_cropping(engine, id)
        });
    engine.tool = ToolState::Resizing(ResizingState {
        handle,
        start_world,
        initial_box,
        group_rotation,
        originals,
        last_preview: None,
        crop_media,
    });
}

pub(crate) fn apply_resize_preview(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    res: &ResizingState,
    world: Vec2,
    flags: ResizeFlags,
) {
    let width_dragged = is_width_handle(res.handle);
    if res.originals.len() == 1
        && let Some((id, orig)) = res.originals.iter().next()
    {
        apply_single_resize(
            doc,
            text_and_layout,
            (id, orig),
            res,
            (world, flags, width_dragged),
        );
        return;
    }
    apply_multi_resize(doc, text_and_layout, res, (world, flags, width_dragged));
}

fn apply_single_resize(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    target: (&NodeId, &Node),
    res: &ResizingState,
    drag: (Vec2, ResizeFlags, bool),
) {
    let (text, layout) = text_and_layout;
    let (id, orig) = target;
    let (world, flags, width_dragged) = drag;
    let mut next = orig.clone();
    let opts = ResizeOpts {
        handle: res.handle,
        world_pt: world,
        flags,
        min_size: MIN_NODE_SIZE,
    };
    let next_bounds = match &mut next.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            if width_dragged && style.sizing == TextSizing::AutoWidth {
                style.sizing = TextSizing::AutoHeight;
            }
            let body = text.get_text(text_key);
            let b = resize_card_single_rotated(
                (res.initial_box, orig.rotation_rad),
                opts,
                (&body, *style, layout),
            );
            if is_height_handle(res.handle)
                && style.chrome == CardChrome::Loose
                && style.sizing != TextSizing::Fixed
            {
                let laid = layout_card_cached(&body, b.width, style, layout);
                if b.height > laid.size_height + 1.0 {
                    style.sizing = TextSizing::Fixed;
                }
            }
            b
        }
        NodeKind::Ink(stroke) => {
            let b = resize_single_rotated(orig.bounds, orig.rotation_rad, opts);
            scale_ink_in_bounds(stroke, orig.bounds, b);
            b
        }
        NodeKind::Section { .. } => resize_single_rotated(
            orig.bounds,
            0.0,
            ResizeOpts {
                min_size: MIN_SECTION_SIZE,
                ..opts
            },
        ),
        NodeKind::Media { crop, .. } if res.crop_media => {
            let (b, next_crop) =
                crate::selection_style::selection_media::compute_cropped_resize(orig, res, world);
            *crop = next_crop;
            b
        }
        NodeKind::LinkUnfurl { .. } | NodeKind::Comment(_) => orig.bounds,
        NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::Group
        | NodeKind::Connector { .. } => {
            resize_single_rotated(orig.bounds, effective_node_rotation(orig), opts)
        }
    };
    next.bounds = next_bounds;
    doc.nodes.insert(id.clone(), next);
}

fn apply_multi_resize(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    res: &ResizingState,
    drag: (Vec2, ResizeFlags, bool),
) {
    let (text, layout) = text_and_layout;
    let (world, flags, width_dragged) = drag;
    let next_group = resize_axis_aligned(res.initial_box, res.handle, world, flags);
    let sx = if res.initial_box.width > 1e-4 {
        next_group.width / res.initial_box.width
    } else {
        1.0
    };
    let sy = if res.initial_box.height > 1e-4 {
        next_group.height / res.initial_box.height
    } else {
        1.0
    };
    let orig_effs: Vec<(&NodeId, &Node, Rect)> = res
        .originals
        .iter()
        .map(|(id, orig)| {
            let eff = if matches!(orig.kind, NodeKind::Group) {
                orig.bounds
            } else {
                effective_node_bounds_with_layout(doc, text, orig, layout)
            };
            (id, orig, eff)
        })
        .collect();
    for (id, orig, orig_eff) in orig_effs {
        if matches!(orig.kind, NodeKind::Group) {
            let mut next = orig.clone();
            next.bounds = next_group;
            doc.nodes.insert(id.clone(), next);
            continue;
        }
        let mut b = Rect::new(
            next_group.x + (orig_eff.x - res.initial_box.x) * sx,
            next_group.y + (orig_eff.y - res.initial_box.y) * sy,
            (orig_eff.width * sx).max(MIN_NODE_SIZE),
            (orig_eff.height * sy).max(MIN_NODE_SIZE),
        );
        let mut next = orig.clone();
        match &mut next.kind {
            NodeKind::Ink(stroke) => scale_ink_in_bounds(stroke, orig.bounds, b),
            NodeKind::Card {
                text_key, style, ..
            } => {
                if width_dragged && style.sizing == TextSizing::AutoWidth {
                    style.sizing = TextSizing::AutoHeight;
                }
                if style.sizing != TextSizing::Fixed {
                    let body = text.get_text(text_key);
                    b = clamp_card_rect_to_layout(b, &body, style, layout);
                }
            }
            NodeKind::Connector { start, end, .. } => {
                scale_free_endpoint(start, res.initial_box, next_group, (sx, sy));
                scale_free_endpoint(end, res.initial_box, next_group, (sx, sy));
            }
            NodeKind::LinkUnfurl { .. } => {
                let cx =
                    next_group.x + (orig_eff.x + orig_eff.width * 0.5 - res.initial_box.x) * sx;
                let cy =
                    next_group.y + (orig_eff.y + orig_eff.height * 0.5 - res.initial_box.y) * sy;
                b = Rect::new(
                    cx - orig_eff.width * 0.5,
                    cy - orig_eff.height * 0.5,
                    orig_eff.width,
                    orig_eff.height,
                );
            }
            NodeKind::Section { .. }
            | NodeKind::Group
            | NodeKind::Media { .. }
            | NodeKind::Widget { .. }
            | NodeKind::Comment(_) => {}
        }
        next.bounds = b;
        doc.nodes.insert(id.clone(), next);
    }
}

fn scale_free_endpoint(ep: &mut ConnectorEndpoint, old: Rect, new: Rect, scale: (f64, f64)) {
    if let ConnectorEndpoint::Free { pos } = ep {
        pos.x = new.x + (pos.x - old.x) * scale.0;
        pos.y = new.y + (pos.y - old.y) * scale.1;
    }
}
