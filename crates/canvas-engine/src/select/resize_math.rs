use super::resize::ResizeFlags;
use super::{MIN_CARD_WIDTH, MIN_NODE_SIZE};
use crate::geometry::{LayoutHook, layout_card_cached, node_local_to_world, world_to_node_local};
use crate::state::ResizeHandle;
use canvas_math::{Rect, Vec2};
use canvas_schema::{CardChrome, CardStyle, TextSizing};

#[derive(Debug, Clone, Copy)]
pub(super) struct ResizeOpts {
    pub(super) handle: ResizeHandle,
    pub(super) world_pt: Vec2,
    pub(super) flags: ResizeFlags,
    pub(super) min_size: f64,
}

pub(super) const fn is_width_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::E
            | ResizeHandle::W
            | ResizeHandle::Ne
            | ResizeHandle::Nw
            | ResizeHandle::Se
            | ResizeHandle::Sw
    )
}

pub(super) const fn is_height_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::N
            | ResizeHandle::S
            | ResizeHandle::Ne
            | ResizeHandle::Nw
            | ResizeHandle::Se
            | ResizeHandle::Sw
    )
}

const fn card_min_width(style: CardStyle) -> f64 {
    match style.chrome {
        CardChrome::Card => MIN_CARD_WIDTH,
        CardChrome::Loose => MIN_NODE_SIZE,
    }
}

pub(super) fn clamp_card_rect_to_layout(
    mut rect: Rect,
    text: &str,
    style: &CardStyle,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    let min_w = card_min_width(*style);
    let cand_w = rect.width.max(min_w);
    let mut laid = layout_card_cached(text, cand_w, style, layout);
    let actual_w = cand_w.max(laid.size_width);
    if actual_w > cand_w + 0.5 {
        laid = layout_card_cached(text, actual_w, style, layout);
    }
    rect.width = actual_w;
    rect.height = match style.chrome {
        CardChrome::Card => rect.height.max(laid.size_height).max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    rect
}

fn apply_aspect_lock(
    orig: Rect,
    handle: ResizeHandle,
    from_center: bool,
    min: (f64, f64),
    bounds: (&mut f64, &mut f64, &mut f64, &mut f64),
) {
    let (l, r, t, b) = bounds;
    if orig.width <= 1e-4 || orig.height <= 1e-4 || !is_corner_handle(handle) {
        return;
    }
    let ratio = orig.width / orig.height;
    let (min_w, min_h) = min;
    let sx = (*r - *l) / orig.width;
    let sy = (*b - *t) / orig.height;
    let scale = if (sx - 1.0).abs() >= (sy - 1.0).abs() {
        sx
    } else {
        sy
    };
    let eff_min_w = min_w.max(min_h * ratio);
    let mut target_w = (orig.width * scale).max(eff_min_w);
    let mut target_h = target_w / ratio;
    if target_h < min_h {
        target_h = min_h;
        target_w = (min_h * ratio).max(min_w);
    }
    if from_center {
        let cx = orig.width * 0.5;
        let cy = orig.height * 0.5;
        *l = cx - target_w * 0.5;
        *r = cx + target_w * 0.5;
        *t = cy - target_h * 0.5;
        *b = cy + target_h * 0.5;
        return;
    }
    match handle {
        ResizeHandle::Nw => {
            *l = *r - target_w;
            *t = *b - target_h;
        }
        ResizeHandle::Ne => {
            *r = *l + target_w;
            *t = *b - target_h;
        }
        ResizeHandle::Sw => {
            *l = *r - target_w;
            *b = *t + target_h;
        }
        ResizeHandle::Se => {
            *r = *l + target_w;
            *b = *t + target_h;
        }
        ResizeHandle::N | ResizeHandle::S | ResizeHandle::E | ResizeHandle::W => {}
    }
}

fn apply_card_aspect_lock(
    orig: Rect,
    opts: ResizeOpts,
    card: (&str, CardStyle, Option<LayoutHook<'_>>),
    bounds: (&mut f64, &mut f64, &mut f64, &mut f64),
    mins: &mut (f64, f64),
) {
    let (l, r, t, b) = bounds;
    let min_w = card_min_width(card.1);
    let prev_w = (*r - *l).max(min_w);
    apply_aspect_lock(
        orig,
        opts.handle,
        opts.flags.from_center,
        *mins,
        (l, r, t, b),
    );
    let locked_w = *r - *l;
    if (locked_w - prev_w).abs() > 0.5 {
        let laid = layout_card_cached(card.0, locked_w, &card.1, card.2);
        mins.0 = laid.size_width.max(min_w);
        mins.1 = match card.1.chrome {
            CardChrome::Card => laid.size_height.max(MIN_NODE_SIZE),
            CardChrome::Loose => laid.size_height,
        };
        if locked_w < mins.0 || (*b - *t) < mins.1 {
            apply_aspect_lock(
                orig,
                opts.handle,
                opts.flags.from_center,
                *mins,
                (l, r, t, b),
            );
        }
    }
}

fn adjust_horizontal_edges(
    handle: ResizeHandle,
    local_x: f64,
    orig_w: f64,
    min_w: f64,
    from_center: bool,
) -> (f64, f64) {
    let cx = orig_w * 0.5;
    match handle {
        ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W => {
            if from_center {
                let hw = (cx - local_x).max(min_w * 0.5);
                (cx - hw, cx + hw)
            } else {
                (local_x.min(orig_w - min_w), orig_w)
            }
        }
        ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::E => {
            if from_center {
                let hw = (local_x - cx).max(min_w * 0.5);
                (cx - hw, cx + hw)
            } else {
                (0.0, local_x.max(min_w))
            }
        }
        ResizeHandle::N | ResizeHandle::S => (0.0, orig_w),
    }
}

fn adjust_vertical_edges(
    handle: ResizeHandle,
    local_y: f64,
    orig_h: f64,
    min_h: f64,
    from_center: bool,
) -> (f64, f64) {
    let cy = orig_h * 0.5;
    match handle {
        ResizeHandle::Nw | ResizeHandle::N | ResizeHandle::Ne => {
            if from_center {
                let hh = (cy - local_y).max(min_h * 0.5);
                (cy - hh, cy + hh)
            } else {
                (local_y.min(orig_h - min_h), orig_h)
            }
        }
        ResizeHandle::Sw | ResizeHandle::S | ResizeHandle::Se => {
            if from_center {
                let hh = (local_y - cy).max(min_h * 0.5);
                (cy - hh, cy + hh)
            } else {
                (0.0, local_y.max(min_h))
            }
        }
        ResizeHandle::E | ResizeHandle::W => {
            if orig_h < min_h {
                if from_center {
                    (cy - min_h * 0.5, cy + min_h * 0.5)
                } else {
                    (0.0, min_h)
                }
            } else {
                (0.0, orig_h)
            }
        }
    }
}

fn finalize_rotated_rect(
    orig: Rect,
    rot: f64,
    edges: (f64, f64, f64, f64),
    min: (f64, f64),
) -> Rect {
    let (l, t, r, b) = edges;
    let next_w = (r - l).max(min.0);
    let next_h = (b - t).max(min.1);
    let local_center = Vec2::new((l + r) * 0.5, (t + b) * 0.5);
    let world_center = node_local_to_world(local_center, orig, rot);
    Rect::new(
        world_center.x - next_w * 0.5,
        world_center.y - next_h * 0.5,
        next_w,
        next_h,
    )
}

pub(super) fn resize_card_single_rotated(
    box_pose: (Rect, f64),
    opts: ResizeOpts,
    card: (&str, CardStyle, Option<LayoutHook<'_>>),
) -> Rect {
    let (orig, rot) = box_pose;
    let (text, style, layout) = card;
    if style.sizing == TextSizing::Fixed {
        return resize_single_rotated(orig, rot, opts);
    }
    let min_w = card_min_width(style);
    let local = world_to_node_local(opts.world_pt, orig, rot);
    let (mut l, mut r) = adjust_horizontal_edges(
        opts.handle,
        local.x,
        orig.width,
        min_w,
        opts.flags.from_center,
    );

    let cand_w = (r - l).max(min_w);
    let mut laid = layout_card_cached(text, cand_w, &style, layout);
    let actual_min_w = laid.size_width.max(min_w);
    if r - l < actual_min_w {
        if opts.flags.from_center {
            let cx = orig.width * 0.5;
            l = cx - actual_min_w * 0.5;
            r = cx + actual_min_w * 0.5;
        } else if matches!(
            opts.handle,
            ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W
        ) {
            l = r - actual_min_w;
        } else {
            r = l + actual_min_w;
        }
        if actual_min_w > cand_w + 0.5 {
            laid = layout_card_cached(text, actual_min_w, &style, layout);
        }
    }

    let actual_min_h = match style.chrome {
        CardChrome::Card => laid.size_height.max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    let mut mins = (actual_min_w, actual_min_h);
    let (mut t, mut b) = if style.chrome == CardChrome::Loose
        && matches!(opts.handle, ResizeHandle::E | ResizeHandle::W)
    {
        if opts.flags.from_center {
            let cy = orig.height * 0.5;
            (cy - actual_min_h * 0.5, cy + actual_min_h * 0.5)
        } else {
            (0.0, actual_min_h)
        }
    } else {
        adjust_vertical_edges(
            opts.handle,
            local.y,
            orig.height,
            mins.1,
            opts.flags.from_center,
        )
    };
    if opts.flags.aspect_lock {
        apply_card_aspect_lock(
            orig,
            opts,
            (text, style, layout),
            (&mut l, &mut r, &mut t, &mut b),
            &mut mins,
        );
    }
    finalize_rotated_rect(orig, rot, (l, t, r, b), mins)
}

pub(super) fn resize_single_rotated(orig: Rect, rot: f64, opts: ResizeOpts) -> Rect {
    let local = world_to_node_local(opts.world_pt, orig, rot);
    let (mut l, mut r) = adjust_horizontal_edges(
        opts.handle,
        local.x,
        orig.width,
        opts.min_size,
        opts.flags.from_center,
    );
    let (mut t, mut b) = adjust_vertical_edges(
        opts.handle,
        local.y,
        orig.height,
        opts.min_size,
        opts.flags.from_center,
    );
    if opts.flags.aspect_lock {
        apply_aspect_lock(
            orig,
            opts.handle,
            opts.flags.from_center,
            (opts.min_size, opts.min_size),
            (&mut l, &mut r, &mut t, &mut b),
        );
    }
    finalize_rotated_rect(orig, rot, (l, t, r, b), (opts.min_size, opts.min_size))
}

pub(super) fn resize_axis_aligned(
    orig: Rect,
    handle: ResizeHandle,
    world_pt: Vec2,
    flags: ResizeFlags,
) -> Rect {
    resize_single_rotated(
        orig,
        0.0,
        ResizeOpts {
            handle,
            world_pt,
            flags,
            min_size: MIN_NODE_SIZE,
        },
    )
}

const fn is_corner_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::Nw | ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::Sw
    )
}
