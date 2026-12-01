use super::{CanvasHandle, make_sample, sanitize_oklch, with_handle};
use canvas_engine::CanvasEngine;
use canvas_math::Vec2;
use canvas_schema::{ConnectorCap, NodeId, TextAlign, TextFont, TextSizing};
use canvas_sync::Utf16Splice;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;

/// Hit-test a card at `(screen_x, screen_y)` and enter Focus-Swap editing; returns JSON `EditSessionView | null`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_begin_editing_at(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.begin_editing_at(Vec2::new(screen_x, screen_y)))
            .unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_end_editing(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::end_editing);
}

/// Return active Focus-Swap edit session as JSON (`EditSessionView | null`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_active_edit_session_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.active_edit_session()).unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Apply a UTF-16 splice from `UITextView` into `Loro` CRDT and queue sync delta.
///
/// # Safety
/// `node_id` and `insert_text` must be null or valid NUL-terminated UTF-8 C strings.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_apply_text_splice(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    utf16_start: usize,
    utf16_delete_len: usize,
    insert_text: *const c_char,
    next_caret: usize,
) -> bool {
    if node_id.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let text = if insert_text.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(insert_text) }
            .to_str()
            .unwrap_or("")
    };
    with_handle(handle, |eng| {
        eng.apply_text_splice(
            &NodeId(id.to_owned()),
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text: text.to_owned(),
            },
            next_caret,
        )
    })
}

/// Return visible cards with Rust-laid-out Markdown + LaTeX runs as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_cards_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_rendered_cards(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_update_hover_screen(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) {
    with_handle(handle, |eng| {
        eng.update_hover_screen(Vec2::new(screen_x, screen_y));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_down(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    shift: bool,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_down(Vec2::new(screen_x, screen_y), shift);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_move(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    shift: bool,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_move(Vec2::new(screen_x, screen_y), shift);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_up(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_up(Vec2::new(screen_x, screen_y));
    });
}

/// Return current selection box, handles, hover outline, marquee, & snap guides as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_selection_overlay_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.selection_overlay()).unwrap_or_else(|_| "{}".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Set the typography voice (`"serif" | "sans" | "rounded" | "sketch" | "mono"`) on selected cards/loose text.
///
/// # Safety
/// `font` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_font(handle: *mut CanvasHandle, font: *const c_char) {
    if font.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(font) }.to_str().unwrap_or("serif");
    let parsed = match raw {
        "sans" => TextFont::Sans,
        "rounded" => TextFont::Rounded,
        "sketch" => TextFont::Sketch,
        "mono" => TextFont::Mono,
        _ => TextFont::Serif,
    };
    with_handle(handle, |eng| eng.set_selection_font(parsed));
}

/// Set the horizontal alignment (`"left" | "center" | "right"`) on selected cards/loose text.
///
/// # Safety
/// `align` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_align(
    handle: *mut CanvasHandle,
    align: *const c_char,
) {
    if align.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(align) }.to_str().unwrap_or("left");
    let parsed = match raw {
        "center" => TextAlign::Center,
        "right" => TextAlign::Right,
        _ => TextAlign::Left,
    };
    with_handle(handle, |eng| eng.set_selection_align(parsed));
}

/// Set the Figma text sizing mode (`"auto_width" | "auto_height" | "fixed"`) on selected cards/loose text.
///
/// # Safety
/// `sizing` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selected_text_sizing(
    handle: *mut CanvasHandle,
    sizing: *const c_char,
) {
    if sizing.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(sizing) }.to_str().unwrap_or("");
    let parsed = match raw {
        "auto_width" => TextSizing::AutoWidth,
        "auto_height" => TextSizing::AutoHeight,
        "fixed" => TextSizing::Fixed,
        _ => return,
    };
    with_handle(handle, |eng| eng.set_selected_text_sizing(parsed));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selected_text_size(handle: *mut CanvasHandle, size_px: f64) {
    with_handle(handle, |eng| eng.set_selected_text_size(size_px));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_font_size(handle: *mut CanvasHandle, delta_px: f64) {
    with_handle(handle, |eng| eng.adjust_selection_font_size(delta_px));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_ink_color(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_ink_color(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_ink_width(handle: *mut CanvasHandle, delta: f32) {
    with_handle(handle, |eng| eng.adjust_selection_ink_width(delta));
}

/// Return all visible `FigJam` Sections with screen-space header geometry as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_sections_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_sections(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Rename a Section node by ID.
///
/// # Safety
/// `node_id` and `title` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_section_title(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    title: *const c_char,
) -> bool {
    if node_id.is_null() || title.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let title_s = unsafe { CStr::from_ptr(title) }.to_str().unwrap_or("");
    with_handle(handle, |eng| {
        eng.set_section_title(&NodeId(id.to_owned()), title_s)
    })
}

/// Set or clear the inline-edited `Section` ID (triggers `needs_redraw` when changed).
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_editing_section(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) {
    let parsed = if node_id.is_null() {
        None
    } else {
        let Ok(s) = unsafe { CStr::from_ptr(node_id) }.to_str() else {
            return;
        };
        (!s.is_empty()).then(|| NodeId(s.to_owned()))
    };
    with_handle(handle, |eng| {
        eng.set_editing_section(parsed);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_section_fill(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 0.16) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_section_fill(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_connector_color(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_connector_color(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_connector_width(handle: *mut CanvasHandle, delta: f32) {
    with_handle(handle, |eng| eng.adjust_selection_connector_width(delta));
}

/// Set start and end connector arrowheads (`"none" | "arrow"`) uniformly across selected connectors.
///
/// # Safety
/// `start_cap` and `end_cap` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_connector_caps(
    handle: *mut CanvasHandle,
    start_cap: *const c_char,
    end_cap: *const c_char,
) {
    if start_cap.is_null() || end_cap.is_null() {
        return;
    }
    let start_raw = unsafe { CStr::from_ptr(start_cap) }
        .to_str()
        .unwrap_or("none");
    let end_raw = unsafe { CStr::from_ptr(end_cap) }
        .to_str()
        .unwrap_or("none");
    let parse_cap = |raw: &str| match raw {
        "arrow" => ConnectorCap::Arrow,
        _ => ConnectorCap::None,
    };
    with_handle(handle, |eng| {
        eng.set_selection_connector_caps(parse_cap(start_raw), parse_cap(end_raw));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_cycle_selection_connector_caps(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::cycle_selection_connector_caps);
}

/// Return visible `FigJam` Connectors with screen-space mid-line label anchors as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_connectors_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_connectors(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Set or clear a Connector's mid-line label by ID.
///
/// # Safety
/// `node_id` and `label` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_connector_label(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    label: *const c_char,
) -> bool {
    if node_id.is_null() || label.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let label_s = unsafe { CStr::from_ptr(label) }.to_str().unwrap_or("");
    with_handle(handle, |eng| {
        eng.set_connector_label(&NodeId(id.to_owned()), label_s)
    })
}

/// Set or clear the inline-edited `Connector` ID (triggers `needs_redraw` when changed).
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_editing_connector(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) {
    let parsed = if node_id.is_null() {
        None
    } else {
        let Ok(s) = unsafe { CStr::from_ptr(node_id) }.to_str() else {
            return;
        };
        (!s.is_empty()).then(|| NodeId(s.to_owned()))
    };
    with_handle(handle, |eng| {
        eng.set_editing_connector(parsed);
    });
}

/// Hit-test a connector at `(screen_x, screen_y)`; returns node ID C string or null (caller frees with `canvas_free_string`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_hit_test_connector_at(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> *mut c_char {
    let hit = with_handle(handle, |eng| {
        eng.hit_test_connector_at(Vec2::new(screen_x, screen_y))
            .map(|id| id.0)
    });
    match hit.and_then(|id| CString::new(id).ok()) {
        Some(cs) => cs.into_raw(),
        None => ptr::null_mut(),
    }
}

/// Prepare selection at `(screen_x, screen_y)` and return canonical context-menu actions as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_prepare_context_menu_at_json(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    is_apple: bool,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.prepare_context_menu_at(Vec2::new(screen_x, screen_y), is_apple))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_down_unified(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
    mods: u8,
    force_pan: bool,
) {
    with_handle(handle, |eng| {
        eng.pointer_down_unified(make_sample(x, y, ts_ms, pressure), mods, force_pan);
    });
}

/// Feed a flat batch of coalesced samples `[x, y, ts_ms, pressure, ...]` into unified pointer routing.
///
/// # Safety
/// If `len > 0`, `packed_xy_ts_p` must point to `len` readable `f64` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_pointer_move_unified_batch(
    handle: *mut CanvasHandle,
    packed_xy_ts_p: *const f64,
    len: usize,
    mods: u8,
) {
    if packed_xy_ts_p.is_null() || len < 4 {
        return;
    }
    with_handle(handle, |eng| {
        let slice = unsafe { core::slice::from_raw_parts(packed_xy_ts_p, len) };
        let mut samples = Vec::with_capacity(len / 4);
        for chunk in slice.chunks_exact(4) {
            if let [x, y, ts_ms, pressure] = *chunk {
                #[allow(clippy::cast_possible_truncation)]
                samples.push(make_sample(x, y, ts_ms, pressure as f32));
            }
        }
        if !samples.is_empty() {
            eng.pointer_move_unified(&samples, mods);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_up_unified(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
) {
    with_handle(handle, |eng| {
        eng.pointer_up_unified(make_sample(x, y, ts_ms, pressure));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_hover_unified(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    mods: u8,
) {
    with_handle(handle, |eng| {
        eng.pointer_hover_unified_mods(Vec2::new(screen_x, screen_y), mods);
    });
}
