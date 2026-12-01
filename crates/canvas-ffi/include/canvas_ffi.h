#ifndef CANVAS_FFI_H
#define CANVAS_FFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct CanvasHandle CanvasHandle;

typedef struct CanvasFrameView {
  double origin_x;
  double origin_y;
  double zoom;
  const float *rect_ptr;
  size_t rect_float_len;
  const float *ink_ptr;
  size_t ink_float_len;
  const float *draw_op_ptr;
  size_t draw_op_float_len;
  size_t node_count;
  uint8_t tool_mode;
  uint8_t eraser_mode;
  float active_pen_width;
  float active_eraser_radius;
  float active_color_r;
  float active_color_g;
  float active_color_b;
  float active_color_a;
  bool can_undo;
  bool can_redo;
  const float *glyph_ptr;
  size_t glyph_float_len;
  const float *slug_curve_ptr;
  size_t slug_curve_float_len;
  const uint32_t *slug_band_ptr;
  size_t slug_band_u32_len;
  uint64_t slug_epoch;
  const float *image_quad_ptr;
  size_t image_quad_float_len;
  uint64_t image_assets_epoch;
} CanvasFrameView;

CanvasHandle *canvas_create(const char *board_id);
void canvas_destroy(CanvasHandle *handle);

void canvas_set_tool_mode(CanvasHandle *handle, uint8_t mode);
void canvas_set_primary_input_coarse(CanvasHandle *handle, bool coarse);
void canvas_set_theme_dark(CanvasHandle *handle, bool is_dark);
bool canvas_register_font(
    CanvasHandle *handle,
    const char *key,
    const uint8_t *bytes_ptr,
    size_t bytes_len
);
bool canvas_needs_redraw(const CanvasHandle *handle);
bool canvas_take_needs_redraw(CanvasHandle *handle);
uint8_t canvas_toggle_eraser(CanvasHandle *handle);
uint8_t canvas_toggle_previous_tool(CanvasHandle *handle);

void canvas_select_pen_preset(CanvasHandle *handle, uint8_t index);
void canvas_set_pen_preset_width(CanvasHandle *handle, uint8_t index, float width);
void canvas_select_eraser_preset(CanvasHandle *handle, uint8_t index);
void canvas_set_eraser_preset_radius(CanvasHandle *handle, uint8_t index, float radius);
void canvas_set_eraser_mode(CanvasHandle *handle, uint8_t mode);
void canvas_select_color(CanvasHandle *handle, size_t index);
size_t canvas_add_color_oklch(CanvasHandle *handle, float l, float c, float h);

void canvas_pan(CanvasHandle *handle, double dx, double dy);
void canvas_zoom(CanvasHandle *handle, double anchor_x, double anchor_y, double factor);
void canvas_reset_camera(CanvasHandle *handle);

void canvas_pointer_down(CanvasHandle *handle, double x, double y, double ts_ms, float pressure);
void canvas_pointer_move_batch(CanvasHandle *handle, const double *packed_xy_ts_p, size_t len);
void canvas_pointer_up(CanvasHandle *handle, double x, double y, double ts_ms, float pressure);
void canvas_pointer_cancel(CanvasHandle *handle);

bool canvas_create_card_centered(CanvasHandle *handle, double viewport_w, double viewport_h);
bool canvas_undo(CanvasHandle *handle);
bool canvas_redo(CanvasHandle *handle);
bool canvas_dispatch_json(CanvasHandle *handle, const char *command_json);

char *canvas_search_actions_json(CanvasHandle *handle, const char *query, bool is_apple);
uint8_t canvas_run_action(
    CanvasHandle *handle,
    const char *action_id,
    double viewport_w,
    double viewport_h
);
/* source: 0=shortcut, 1=palette, 2=menu, 3=toolbar */
char *canvas_run_action_with_source_json(
    CanvasHandle *handle,
    const char *action_id,
    uint8_t source,
    double viewport_w,
    double viewport_h
);
uint8_t canvas_handle_key_down(
    CanvasHandle *handle,
    const char *key,
    const char *code,
    uint8_t mods,
    double now_ms,
    double viewport_w,
    double viewport_h
);
char *canvas_handle_key_down_json(
    CanvasHandle *handle,
    const char *key,
    const char *code,
    uint8_t mods,
    double now_ms,
    double viewport_w,
    double viewport_h
);
uint8_t canvas_handle_key_up(CanvasHandle *handle, const char *code, double now_ms);
void canvas_set_read_only(CanvasHandle *handle, bool read_only);
/* 0=none, 1=connector_start, 2=connector_end, 3=rotate_handle, 4=resize, 5=corner_rotate */
uint8_t canvas_hit_test_selection_handle(CanvasHandle *handle, double screen_x, double screen_y);
char *canvas_resolve_double_click_at_json(CanvasHandle *handle, double screen_x, double screen_y);
void canvas_free_string(char *ptr);

void canvas_set_client_identity(
    CanvasHandle *handle,
    const char *client_id,
    const char *display_name,
    const char *client_kind
);
void canvas_sync_connected(CanvasHandle *handle);
void canvas_sync_disconnected(CanvasHandle *handle);
char *canvas_drain_sync_outbox_json(CanvasHandle *handle);
bool canvas_receive_sync_msg_json(CanvasHandle *handle, const char *msg_json);
void canvas_queue_presence(CanvasHandle *handle, double screen_x, double screen_y, bool visible);
/* Bitmask: 1 = cursors_moved, 2 = scene_moved (3 = both). */
uint8_t canvas_step_presence(CanvasHandle *handle, double dt_secs);
char *canvas_remote_peers_screen_json(CanvasHandle *handle);

char *canvas_begin_editing_at(CanvasHandle *handle, double screen_x, double screen_y);
void canvas_end_editing(CanvasHandle *handle);
char *canvas_active_edit_session_json(CanvasHandle *handle);
bool canvas_apply_text_splice(
    CanvasHandle *handle,
    const char *node_id,
    size_t utf16_start,
    size_t utf16_delete_len,
    const char *insert_text,
    size_t next_caret
);
char *canvas_visible_cards_json(CanvasHandle *handle, double viewport_w, double viewport_h);

void canvas_update_hover_screen(CanvasHandle *handle, double screen_x, double screen_y);
void canvas_select_pointer_down(CanvasHandle *handle, double screen_x, double screen_y, bool shift);
void canvas_select_pointer_move(CanvasHandle *handle, double screen_x, double screen_y, bool shift);
void canvas_select_pointer_up(CanvasHandle *handle, double screen_x, double screen_y);
char *canvas_selection_overlay_json(CanvasHandle *handle);
void canvas_set_selection_font(CanvasHandle *handle, const char *font);
void canvas_set_selection_align(CanvasHandle *handle, const char *align);
void canvas_set_selected_text_sizing(CanvasHandle *handle, const char *sizing);
void canvas_set_selected_text_size(CanvasHandle *handle, double size_px);
void canvas_adjust_selection_font_size(CanvasHandle *handle, double delta_px);
void canvas_set_selection_ink_color(CanvasHandle *handle, float l, float c, float h);
void canvas_adjust_selection_ink_width(CanvasHandle *handle, float delta);
char *canvas_visible_sections_json(CanvasHandle *handle, double viewport_w, double viewport_h);
bool canvas_set_section_title(CanvasHandle *handle, const char *node_id, const char *title);
void canvas_set_editing_section(CanvasHandle *handle, const char *node_id);
void canvas_set_selection_section_fill(CanvasHandle *handle, float l, float c, float h);
void canvas_set_selection_connector_color(CanvasHandle *handle, float l, float c, float h);
void canvas_adjust_selection_connector_width(CanvasHandle *handle, float delta);
void canvas_set_selection_connector_caps(
    CanvasHandle *handle,
    const char *start_cap,
    const char *end_cap
);
void canvas_cycle_selection_connector_caps(CanvasHandle *handle);
char *canvas_visible_connectors_json(CanvasHandle *handle, double viewport_w, double viewport_h);
bool canvas_set_connector_label(CanvasHandle *handle, const char *node_id, const char *label);
void canvas_set_editing_connector(CanvasHandle *handle, const char *node_id);
char *canvas_hit_test_connector_at(CanvasHandle *handle, double screen_x, double screen_y);
char *canvas_prepare_context_menu_at_json(
    CanvasHandle *handle,
    double screen_x,
    double screen_y,
    bool is_apple
);
void canvas_pointer_down_unified(
    CanvasHandle *handle,
    double x,
    double y,
    double ts_ms,
    float pressure,
    uint8_t mods,
    bool force_pan
);
void canvas_pointer_move_unified_batch(
    CanvasHandle *handle,
    const double *packed_xy_ts_p,
    size_t len,
    uint8_t mods
);
void canvas_pointer_up_unified(
    CanvasHandle *handle,
    double x,
    double y,
    double ts_ms,
    float pressure
);
void canvas_pointer_hover_unified(
    CanvasHandle *handle,
    double screen_x,
    double screen_y,
    uint8_t mods
);
char *canvas_tool_prefs_json(CanvasHandle *handle);
bool canvas_apply_tool_prefs_json(CanvasHandle *handle, const char *prefs_json);

CanvasFrameView canvas_prepare_frame(CanvasHandle *handle, double viewport_w, double viewport_h);
void canvas_set_dpr(CanvasHandle *handle, double dpr);
void canvas_set_media_asset_status(
    CanvasHandle *handle,
    const char *sha256,
    bool has_page_index,
    uint32_t page_index,
    const char *status
);
char *canvas_image_assets_json(CanvasHandle *handle);
char *canvas_inspect_viewport_json(CanvasHandle *handle);

char *canvas_semantic_tree_json(CanvasHandle *handle);
uint64_t canvas_semantic_hash(CanvasHandle *handle);
char *canvas_visible_widgets_json(CanvasHandle *handle, double viewport_w, double viewport_h);
char *canvas_active_widget_session_json(CanvasHandle *handle);
char *canvas_begin_widget_interaction(CanvasHandle *handle, const char *node_id);
char *canvas_begin_widget_interaction_at(CanvasHandle *handle, double world_x, double world_y);
void canvas_end_widget_interaction(CanvasHandle *handle);
char *canvas_create_widget_json(CanvasHandle *handle, const char *spec_json);
char *canvas_create_media_json(CanvasHandle *handle, const char *spec_json);
bool canvas_update_widget_state(
    CanvasHandle *handle,
    const char *node_id,
    const char *state_json,
    const char *summary
);
bool canvas_update_widget_runtime(
    CanvasHandle *handle,
    const char *node_id,
    const char *snapshot_data_url,
    const char *error_message
);
char *canvas_pending_ocr_strokes_json(CanvasHandle *handle);
size_t canvas_pending_ocr_count(CanvasHandle *handle);
char *canvas_pending_ocr_strokes_limited_json(CanvasHandle *handle, size_t max_strokes);
bool canvas_apply_ink_ocr_json(CanvasHandle *handle, const char *payload_json);
size_t canvas_apply_ink_ocr_batch_json(CanvasHandle *handle, const char *payload_json);
bool canvas_receive_snapshot_bin(CanvasHandle *handle, const uint8_t *ptr, size_t len);
uint8_t *canvas_export_snapshot_bin(CanvasHandle *handle, size_t *out_len);
void canvas_free_bytes(uint8_t *ptr, size_t len);
uint64_t canvas_last_seen_seq(CanvasHandle *handle);
uint32_t canvas_frame_overlay_flags(CanvasHandle *handle);

#ifdef __cplusplus
}
#endif

#endif
