//! Typed JSON RPC entrypoint for cold stateful methods on `CanvasClientCore`.
//!
//! Collapses ~100 cold C-ABI / WASM instance methods into one `call_json` entrypoint while
//! 120Hz frame/input/GPU-pointer/binary-bytes methods stay direct zero-copy bindings.

use crate::CanvasClientCore;
use crate::rpc_schema::{ClientCall, ModeArg};
use canvas_math::Vec2;

fn to_json<T: serde::Serialize>(val: &T) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| "null".to_owned())
}

const fn f64_or_nan(v: Option<f64>) -> f64 {
    match v {
        Some(x) => x,
        None => f64::NAN,
    }
}

const fn f32_or_nan(v: Option<f32>) -> f32 {
    match v {
        Some(x) => x,
        None => f32::NAN,
    }
}

fn null_json() -> String {
    "null".to_owned()
}

impl CanvasClientCore {
    /// Dispatch any cold instance method via a tagged JSON request (`{"op":"..."}`) and return JSON.
    #[must_use]
    pub fn call_json(&mut self, req_json: &str) -> String {
        let Ok(req) = serde_json::from_str::<ClientCall>(req_json) else {
            return null_json();
        };
        self.dispatch_tools_and_prefs(req)
    }

    fn dispatch_tools_and_prefs(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::SetToolMode { mode } => {
                match mode {
                    ModeArg::Str(s) => self.set_tool_mode_str(&s),
                    ModeArg::Code(u) => self.set_tool_mode_u8(u),
                }
                null_json()
            }
            ClientCall::ToolMode => to_json(&self.tool_mode_str()),
            ClientCall::SetPrimaryInputCoarse { coarse } => {
                self.set_primary_input_coarse(coarse);
                null_json()
            }
            ClientCall::ToggleEraser => to_json(&self.toggle_eraser_u8()),
            ClientCall::TogglePreviousTool => to_json(&self.toggle_previous_tool_u8()),
            ClientCall::SelectPenPreset { index } => {
                self.select_pen_preset(index);
                null_json()
            }
            ClientCall::SetPenPresetWidth { index, width } => {
                self.set_pen_preset_width(index, f32_or_nan(width));
                null_json()
            }
            ClientCall::SelectEraserPreset { index } => {
                self.select_eraser_preset(index);
                null_json()
            }
            ClientCall::SetEraserPresetRadius { index, radius } => {
                self.set_eraser_preset_radius(index, f32_or_nan(radius));
                null_json()
            }
            ClientCall::SetEraserMode { mode } => {
                match mode {
                    ModeArg::Str(s) => self.set_eraser_mode_str(&s),
                    ModeArg::Code(u) => self.set_eraser_mode_u8(u),
                }
                null_json()
            }
            ClientCall::SelectColor { index } => {
                self.select_color(index);
                null_json()
            }
            ClientCall::AddColorOklch { l, c, h } => {
                to_json(&self.add_color_oklch(f32_or_nan(l), f32_or_nan(c), f32_or_nan(h)))
            }
            ClientCall::ApplyToolPrefs { prefs_json } => {
                to_json(&self.apply_tool_prefs_json(&prefs_json))
            }
            ClientCall::ToolPrefs => self.tool_prefs_json(),
            ClientCall::ResetCamera => {
                self.reset_camera();
                null_json()
            }
            ClientCall::SetReadOnly { read_only } => {
                self.set_read_only(read_only);
                null_json()
            }
            ClientCall::IsReadOnly => to_json(&self.is_read_only()),
            other => self.dispatch_actions(other),
        }
    }

    fn dispatch_actions(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::CreateCardCentered {
                viewport_w,
                viewport_h,
                label,
            } => to_json(
                &self
                    .create_card_centered_with_label(
                        f64_or_nan(viewport_w),
                        f64_or_nan(viewport_h),
                        &label,
                    )
                    .ok(),
            ),
            ClientCall::Undo => to_json(&self.undo()),
            ClientCall::Redo => to_json(&self.redo()),
            ClientCall::CanUndo => to_json(&self.engine.undo.can_undo()),
            ClientCall::CanRedo => to_json(&self.engine.undo.can_redo()),
            ClientCall::NodeCount => to_json(&self.engine.doc().nodes.len()),
            ClientCall::Dispatch { command_json } => {
                to_json(&self.dispatch_json(&command_json).is_ok())
            }
            ClientCall::SearchActions { query, is_apple } => {
                self.search_actions_json(&query, is_apple)
            }
            ClientCall::RunAction {
                action_id,
                viewport_w,
                viewport_h,
            } => to_json(&self.run_action_str(
                &action_id,
                f64_or_nan(viewport_w),
                f64_or_nan(viewport_h),
            )),
            ClientCall::RunActionWithSource {
                action_id,
                source,
                viewport_w,
                viewport_h,
            } => match source {
                ModeArg::Str(s) => self.run_action_with_source_str_json(
                    &action_id,
                    &s,
                    f64_or_nan(viewport_w),
                    f64_or_nan(viewport_h),
                ),
                ModeArg::Code(u) => self.run_action_with_source_u8_json(
                    &action_id,
                    u,
                    f64_or_nan(viewport_w),
                    f64_or_nan(viewport_h),
                ),
            },
            ClientCall::HandleKeyDown {
                key,
                code,
                mods,
                now_ms,
                viewport_w,
                viewport_h,
            } => {
                let vp = match (viewport_w, viewport_h) {
                    (Some(w), Some(h)) => Vec2::new(w, h),
                    _ => self.last_viewport,
                };
                self.handle_key_down_json((&key, &code), mods, f64_or_nan(now_ms), vp)
            }
            ClientCall::HandleKeyUp { code, now_ms } => {
                self.handle_key_up_json(&code, f64_or_nan(now_ms))
            }
            ClientCall::HitTestSelectionHandle { screen_x, screen_y } => to_json(
                &self.hit_test_selection_handle_str(f64_or_nan(screen_x), f64_or_nan(screen_y)),
            ),
            ClientCall::ResolveDoubleClickAt { screen_x, screen_y } => {
                self.resolve_double_click_at_json(f64_or_nan(screen_x), f64_or_nan(screen_y))
            }
            other => self.dispatch_sync_and_editing(other),
        }
    }

    fn dispatch_sync_and_editing(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::SetClientIdentity {
                client_id,
                display_name,
                client_kind,
            } => {
                self.set_client_identity(&client_id, &display_name, &client_kind);
                null_json()
            }
            ClientCall::SyncConnected => {
                self.sync_connected();
                null_json()
            }
            ClientCall::SyncDisconnected => {
                self.sync_disconnected();
                null_json()
            }
            ClientCall::DrainSyncOutbox => self.drain_sync_outbox_json(),
            ClientCall::ReceiveSyncMsg { msg_json } => {
                to_json(&self.receive_sync_msg_json(&msg_json).unwrap_or(false))
            }
            ClientCall::RemotePeersScreen => self.remote_peers_screen_json(),
            ClientCall::EndEditing => {
                self.end_editing();
                null_json()
            }
            ClientCall::ActiveEditSession => self.active_edit_session_json(),
            ClientCall::ApplyTextSplice {
                node_id,
                utf16_start,
                utf16_delete_len,
                insert_text,
                next_caret,
            } => to_json(&self.apply_text_splice(
                &node_id,
                (utf16_start, utf16_delete_len),
                &insert_text,
                next_caret,
            )),
            ClientCall::LayoutMath {
                latex,
                display_mode,
            } => Self::layout_math_json(&latex, display_mode),
            ClientCall::SelectionOverlay => self.selection_overlay_json(),
            ClientCall::PrepareContextMenuAt {
                screen_x,
                screen_y,
                is_apple,
            } => self.prepare_context_menu_at_json(
                f64_or_nan(screen_x),
                f64_or_nan(screen_y),
                is_apple,
            ),
            other => self.dispatch_style_and_containers(other),
        }
    }

    fn dispatch_style_and_containers(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::SetSelectionFont { font } => {
                self.set_selection_font(&font);
                null_json()
            }
            ClientCall::SetSelectionAlign { align } => {
                self.set_selection_align(&align);
                null_json()
            }
            ClientCall::SetSelectedTextSizing { sizing } => {
                self.set_selected_text_sizing(&sizing);
                null_json()
            }
            ClientCall::SetSelectedTextSize { size_px } => {
                self.set_selected_text_size(f64_or_nan(size_px));
                null_json()
            }
            ClientCall::AdjustSelectionFontSize { delta_px } => {
                self.adjust_selection_font_size(f64_or_nan(delta_px));
                null_json()
            }
            ClientCall::SetSelectionInkColor { l, c, h } => {
                self.set_selection_ink_color(f32_or_nan(l), f32_or_nan(c), f32_or_nan(h));
                null_json()
            }
            ClientCall::AdjustSelectionInkWidth { delta } => {
                self.adjust_selection_ink_width(f32_or_nan(delta));
                null_json()
            }
            ClientCall::VisibleSections {
                viewport_w,
                viewport_h,
            } => self.visible_sections_json(f64_or_nan(viewport_w), f64_or_nan(viewport_h)),
            ClientCall::SetSectionTitle { node_id, title } => {
                to_json(&self.set_section_title(&node_id, &title))
            }
            ClientCall::SetEditingSection { node_id } => {
                self.set_editing_section(node_id.as_deref());
                null_json()
            }
            ClientCall::SetSelectionSectionFill { l, c, h } => {
                self.set_selection_section_fill(f32_or_nan(l), f32_or_nan(c), f32_or_nan(h));
                null_json()
            }
            ClientCall::SetSelectionConnectorColor { l, c, h } => {
                self.set_selection_connector_color(f32_or_nan(l), f32_or_nan(c), f32_or_nan(h));
                null_json()
            }
            ClientCall::AdjustSelectionConnectorWidth { delta } => {
                self.adjust_selection_connector_width(f32_or_nan(delta));
                null_json()
            }
            ClientCall::SetSelectionConnectorCaps { start_cap, end_cap } => {
                self.set_selection_connector_caps(&start_cap, &end_cap);
                null_json()
            }
            ClientCall::VisibleConnectors {
                viewport_w,
                viewport_h,
            } => self.visible_connectors_json(f64_or_nan(viewport_w), f64_or_nan(viewport_h)),
            ClientCall::SetConnectorLabel { node_id, label } => {
                to_json(&self.set_connector_label(&node_id, &label))
            }
            ClientCall::SetEditingConnector { node_id } => {
                self.set_editing_connector(node_id.as_deref());
                null_json()
            }
            other => self.dispatch_widgets_and_media(other),
        }
    }

    fn dispatch_widgets_and_media(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::SetHtmlInCanvasEnabled { enabled } => {
                self.set_html_in_canvas_enabled(enabled);
                null_json()
            }
            ClientCall::SetMediaAssetStatus {
                sha256,
                page_index,
                status,
            } => {
                self.set_media_asset_status(&sha256, page_index, &status);
                null_json()
            }
            ClientCall::ImageAssets => self.image_assets_json(),
            ClientCall::ImageAssetDataUrl { texture_id } => {
                to_json(&self.image_asset_data_url(texture_id))
            }
            ClientCall::InspectViewport => self.inspect_viewport_json(),
            ClientCall::SemanticTree => self.semantic_tree_json(),
            ClientCall::ExportFlightTrace => self.export_flight_trace_json(),
            ClientCall::VisibleWidgets {
                viewport_w,
                viewport_h,
            } => self.visible_widgets_json(f64_or_nan(viewport_w), f64_or_nan(viewport_h)),
            ClientCall::WidgetHtml { node_id } => to_json(&self.widget_html(&node_id)),
            ClientCall::ActiveWidgetSession => self.active_widget_session_json(),
            ClientCall::BeginWidgetInteraction { node_id } => {
                self.begin_widget_interaction_json(&node_id)
            }
            ClientCall::BeginWidgetInteractionAt { world_x, world_y } => {
                self.begin_widget_interaction_at_json(f64_or_nan(world_x), f64_or_nan(world_y))
            }
            ClientCall::EndWidgetInteraction => {
                self.end_widget_interaction();
                null_json()
            }
            other => self.dispatch_widgets_tail(other),
        }
    }

    fn dispatch_widgets_tail(&mut self, req: ClientCall) -> String {
        match req {
            ClientCall::SetWidgetPaused { node_id, paused } => {
                to_json(&self.set_widget_paused(&node_id, paused))
            }
            ClientCall::ToggleWidgetPaused { node_id } => {
                to_json(&self.toggle_widget_paused(&node_id))
            }
            ClientCall::SetWidgetTitle { node_id, title } => {
                to_json(&self.set_widget_title(&node_id, &title))
            }
            ClientCall::SetEditingWidget { node_id } => {
                self.set_editing_widget(node_id.as_deref());
                null_json()
            }
            ClientCall::CreateWidget { spec_json } => {
                to_json(&self.create_widget_json(&spec_json).ok())
            }
            ClientCall::CreateMedia { spec_json } => {
                let s = self.create_media_json(&spec_json);
                if s.is_empty() { null_json() } else { s }
            }
            ClientCall::ResizeNode {
                node_id,
                width,
                height,
            } => to_json(&self.resize_node(&node_id, f64_or_nan(width), f64_or_nan(height))),
            ClientCall::UpdateWidgetState {
                node_id,
                state_json,
                summary,
            } => to_json(&self.update_widget_state(&node_id, &state_json, summary)),
            ClientCall::UpdateWidgetRuntime {
                node_id,
                snapshot_data_url,
                error_message,
            } => to_json(&self.update_widget_runtime(&node_id, snapshot_data_url, error_message)),
            ClientCall::PendingOcrCount => to_json(&self.pending_ocr_count()),
            ClientCall::PendingOcrStrokesLimited { max_strokes } => {
                self.pending_ocr_strokes_limited_json(max_strokes)
            }
            ClientCall::ApplyInkOcr { payload_json } => {
                to_json(&self.apply_ink_ocr_json(&payload_json))
            }
            ClientCall::ApplyInkOcrBatch { payload_json } => {
                to_json(&self.apply_ink_ocr_batch_json(&payload_json))
            }
            _ => null_json(),
        }
    }
}
