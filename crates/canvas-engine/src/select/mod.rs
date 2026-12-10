mod commit;
mod context_menu;
mod create;
mod drag;
mod handles;
mod marquee;
mod overlay;
mod pointer;
mod resize;
mod resize_math;
mod rotate;
mod snap;

use crate::selection_style::{
    ConnectorStyleView, InkStyleView, PropertyState, SectionStyleView, TextStyleView,
};
use crate::state::ResizeHandle;
use canvas_math::{Camera, Rect, Vec2};
use serde::Serialize;

pub use crate::clipboard::duplicate_selection;
pub use commit::{delete_selection, nudge_selection, reorder_selection};
pub use context_menu::prepare_context_menu_at;
pub(crate) use drag::{apply_drag_preview, sync_snapshot_links};
pub use handles::hit_test_selection_handle;
pub(crate) use marquee::pointer_move_lasso_batch;
pub use overlay::project_selection_overlay;
pub(crate) use overlay::{
    FrameSelectionChrome, SelectionChromeInput, project_frame_selection_chrome,
};
pub use pointer::{cancel_select_gesture, pointer_down, pointer_move, pointer_up, update_hover};
pub(crate) use resize::{ResizeFlags, apply_resize_preview};
pub(crate) use rotate::apply_rotate_preview;

pub(super) const MIN_NODE_SIZE: f64 = 24.0;

pub(super) const MIN_CARD_WIDTH: f64 = 120.0;

pub(super) const MIN_SECTION_SIZE: f64 = 120.0;

/// Screen-space oriented bounding box for selection & hover outlines.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation_rad: f64,
}

/// Screen-space position of one resize handle.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenHandle {
    pub kind: ResizeHandle,
    pub x: f64,
    pub y: f64,
}

/// Screen-space smart-snap alignment or equal-gap guide line.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenSnapGuide {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub is_gap: bool,
}

/// Screen-space start/end drag handles projected when a single `Connector` is selected.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ConnectorHandlesView {
    pub start: Vec2,
    pub end: Vec2,
    pub start_bound: bool,
    pub end_bound: bool,
}

/// Single contextual action projected from `ActionRegistry` for selection bars & context menus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContextAction {
    pub id: String,
    pub copy_id: String,
    pub fallback_title: String,
    pub shortcut: Option<String>,
    pub destructive: bool,
}

/// Complete Rust-projected overlay & contextual capability state for Web & iPad selection surfaces.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SelectionOverlayView {
    pub selected_ids: Vec<String>,
    pub selection_box: Option<ScreenBox>,
    pub handles: Vec<ScreenHandle>,
    pub rotate_handle: Option<Vec2>,
    pub hover_box: Option<ScreenBox>,
    pub marquee: Option<Rect>,
    pub lasso_polygon: Vec<Vec2>,
    pub creating_text: Option<Rect>,
    pub creating_card: Option<Rect>,
    pub creating_section: Option<Rect>,
    pub connector_handles: Option<ConnectorHandlesView>,
    pub connector_snap_point: Option<Vec2>,
    pub snap_guides: Vec<ScreenSnapGuide>,
    pub active_text_style: Option<TextStyleView>,
    pub active_card_style: Option<crate::CardStyleView>,
    pub active_ink_style: Option<InkStyleView>,
    pub active_section_style: Option<SectionStyleView>,
    pub active_connector_style: Option<ConnectorStyleView>,
    pub active_media_style: Option<crate::selection_style::MediaStyleView>,
    pub active_link_unfurl_style: Option<crate::LinkUnfurlStyleView>,
    pub active_media_lock: Option<PropertyState<bool>>,
    pub active_aspect_lock: Option<PropertyState<bool>>,
    pub can_group: bool,
    pub can_ungroup: bool,
    pub context_actions: Vec<ContextAction>,
    pub hover_cursor: &'static str,
}

pub(super) fn world_rect_to_screen(cam: Camera, r: Rect) -> Rect {
    let tl = cam.world_to_screen(Vec2::new(r.x, r.y));
    let z = Camera::clamped_zoom(cam.zoom);
    Rect::new(tl.x, tl.y, r.width * z, r.height * z)
}

pub(super) fn rect_from_points(a: Vec2, b: Vec2) -> Rect {
    Rect::new(
        a.x.min(b.x),
        a.y.min(b.y),
        (b.x - a.x).abs(),
        (b.y - a.y).abs(),
    )
}
