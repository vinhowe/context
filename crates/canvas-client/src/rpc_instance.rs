//! Typed JSON RPC entrypoint for cold stateful methods on `CanvasClientCore`.
//!
//! Collapses ~100 cold C-ABI / WASM instance methods into one `call_json` entrypoint while
//! 120Hz frame/input/GPU-pointer/binary-bytes methods stay direct zero-copy bindings.

use crate::media_create::create_media_from_json;
use crate::rpc_helpers::{
    apply_ink_ocr_batch, create_card_centered, create_link_unfurl_rpc, update_link_unfurl_rpc,
};
use crate::rpc_schema::{ClientCall as C, EnumOrFallback};
use crate::widget_spec::parse_widget_create_spec;
use crate::{CanvasClientCore, finite_ms};
use canvas_engine::{
    ActionId, InputModality, InvocationSource, KeyPress, MediaAssetStatus, SelectionHandleHit,
    ToolMode,
};
use canvas_layout::{MathLayouter, RatexMathLayouter};
use canvas_math::Vec2;
use canvas_schema::{ClientId, Command, EraserMode, NodeId, SyncServerMsg, ToolPreferences};
use canvas_sync::Utf16Splice;

fn to_json<T: serde::Serialize + ?Sized>(val: &T) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| "null".to_owned())
}

fn to_json_or<T: serde::Serialize + ?Sized>(val: &T, fallback: &str) -> String {
    serde_json::to_string(val).unwrap_or_else(|_| fallback.to_owned())
}

fn null_json() -> String {
    "null".to_owned()
}

macro_rules! void {
    ($expr:expr) => {{
        $expr;
        null_json()
    }};
}

fn non_empty_node_id(raw: Option<String>) -> Option<NodeId> {
    raw.filter(|s| !s.is_empty()).map(NodeId)
}

impl CanvasClientCore {
    /// Dispatch any cold instance method via a tagged JSON request (`{"op":"..."}`) and return JSON.
    #[must_use]
    pub fn call_json(&mut self, req_json: &str) -> String {
        let Ok(req) = serde_json::from_str::<C>(req_json) else {
            return null_json();
        };
        self.dispatch_tools_and_prefs(req)
    }

    fn dispatch_tools_and_prefs(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::SetToolMode { mode } => {
                void!(e.set_tool_mode(mode.resolve(ToolMode::from_u8, |_| ToolMode::Select)))
            }
            C::ToolMode => to_json(e.tool_mode.as_str()),
            C::SetPrimaryInputCoarse { coarse } => void!(e.set_input_modality(if coarse {
                InputModality::Coarse
            } else {
                InputModality::Fine
            })),
            C::ToggleEraser => to_json(&e.toggle_eraser().to_u8()),
            C::TogglePreviousTool => to_json(&e.toggle_previous_tool().to_u8()),
            C::SelectPenPreset { index } => void!(e.prefs.select_pen_preset(index)),
            C::SetPenPresetWidth { index, width } => {
                void!(
                    e.prefs
                        .set_pen_preset_width(index, width.unwrap_or(f32::NAN))
                )
            }
            C::SelectHighlighterPreset { index } => void!(e.prefs.select_highlighter_preset(index)),
            C::SetHighlighterPresetWidth { index, width } => {
                void!(
                    e.prefs
                        .set_highlighter_preset_width(index, width.unwrap_or(f32::NAN))
                )
            }
            C::SelectEraserPreset { index } => void!(e.prefs.select_eraser_preset(index)),
            C::SetEraserPresetRadius { index, radius } => void!(
                e.prefs
                    .set_eraser_preset_radius(index, radius.unwrap_or(f32::NAN))
            ),
            C::SetEraserMode { mode } => {
                void!(
                    e.prefs.eraser_mode =
                        mode.resolve(EraserMode::from_u8, |_| EraserMode::VectorSplit)
                )
            }
            C::SelectColor { index } => void!(e.prefs.select_color(index)),
            C::AddColorOklch(oklch) => {
                let idx = oklch.sanitize(1.0).map_or(e.prefs.active_color_index, |c| {
                    e.prefs.add_color(c.adapt_for_theme(e.is_dark))
                });
                to_json(&idx)
            }
            C::ApplyToolPrefs { prefs_json } => {
                let ok = serde_json::from_str::<ToolPreferences>(&prefs_json)
                    .map(|p| e.prefs = p)
                    .is_ok();
                to_json(&ok)
            }
            C::ToolPrefs => to_json_or(&e.prefs, "{}"),
            C::ResetCamera => void!(e.reset_camera()),
            C::SetCamera {
                origin_x,
                origin_y,
                zoom,
            } => to_json(&e.set_camera(
                origin_x.unwrap_or(f64::NAN),
                origin_y.unwrap_or(f64::NAN),
                zoom.unwrap_or(f64::NAN),
            )),
            C::FitToContent { vp } => to_json(&e.fit_to_content(vp.vec2())),
            C::FitToSelection { vp } => to_json(&e.fit_to_selection(vp.vec2())),
            C::SetReadOnly { read_only } => void!(e.set_read_only(read_only)),
            C::IsReadOnly => to_json(&e.is_read_only()),
            other => self.dispatch_actions(other),
        }
    }

    fn dispatch_actions(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::CreateCardCentered { vp, label } => {
                to_json(&create_card_centered(e, vp.vec2(), &label))
            }
            C::Undo => to_json(&e.undo()),
            C::Redo => to_json(&e.redo()),
            C::CanUndo => to_json(&e.undo.can_undo()),
            C::CanRedo => to_json(&e.undo.can_redo()),
            C::NodeCount => to_json(&e.doc().nodes.len()),
            C::Dispatch { command_json } => to_json(
                &serde_json::from_str::<Command>(&command_json)
                    .is_ok_and(|cmd| e.dispatch(&cmd).is_ok()),
            ),
            C::SearchActions { query, is_apple } => {
                to_json_or(&e.search_actions(&query, is_apple), "[]")
            }
            C::RunAction { action_id, vp } => {
                let eff = ActionId::from_key(&action_id)
                    .map_or("ignored", |id| e.run_action(id, vp.vec2()).as_str());
                to_json(eff)
            }
            C::RunActionWithSource {
                action_id,
                source,
                vp,
            } => {
                const FB: &str =
                    r#"{"effect":"ignored","handled":false,"prefs_changed":false,"toast":null}"#;
                ActionId::from_key(&action_id).map_or_else(
                    || FB.to_owned(),
                    |id| {
                        let src =
                            source.resolve(InvocationSource::from_u8, InvocationSource::parse);
                        to_json_or(&e.execute_action_with_source(id, vp.vec2(), src), FB)
                    },
                )
            }
            C::HandleKeyDown {
                key,
                code,
                mods,
                now_ms,
                viewport_w,
                viewport_h,
            } => {
                const FB: &str = r#"{"handled":false,"effect":"ignored","action_id":null,"space_pan":null,"prefs_changed":false,"toast":null}"#;
                let vp = viewport_w
                    .zip(viewport_h)
                    .map_or(self.last_viewport, |(w, h)| Vec2::new(w, h));
                let kp = KeyPress {
                    key: &key,
                    code: &code,
                    mods,
                    now_ms: finite_ms(now_ms.unwrap_or(f64::NAN)),
                };
                to_json_or(&e.handle_key_down(&kp, vp), FB)
            }
            C::HandleKeyUp { code, now_ms } => to_json_or(
                &e.handle_key_up(&code, finite_ms(now_ms.unwrap_or(f64::NAN))),
                r#"{"handled":false}"#,
            ),
            C::HitTestSelectionHandle(pos) => to_json(
                &e.hit_test_selection_handle(pos.vec2())
                    .map(SelectionHandleHit::as_str),
            ),
            C::ResolveDoubleClickAt(pos) => {
                to_json_or(&e.resolve_double_click_at(pos.vec2()), r#"{"kind":"none"}"#)
            }
            other => self.dispatch_sync_and_editing(other),
        }
    }

    fn dispatch_sync_and_editing(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::SetClientIdentity {
                client_id,
                display_name,
                client_kind,
            } => void!(e.set_client_identity(
                ClientId(client_id),
                display_name,
                client_kind.resolve()
            )),
            C::SyncConnected => void!(e.sync_connected()),
            C::SyncDisconnected => void!(e.sync_disconnected()),
            C::DrainSyncOutbox => to_json_or(&e.drain_sync_outbox(), "[]"),
            C::ReceiveSyncMsg { msg_json } => to_json(
                &serde_json::from_str::<SyncServerMsg>(&msg_json)
                    .is_ok_and(|msg| e.receive_sync_msg(msg)),
            ),
            C::RemotePeersScreen => to_json_or(&e.remote_peers_screen(), "[]"),
            C::EndEditing => void!(e.end_editing()),
            C::ActiveEditSession => to_json(&e.active_edit_session()),
            C::ApplyTextSplice {
                node_id,
                utf16_start,
                utf16_delete_len,
                insert_text,
                next_caret,
            } => to_json(&e.apply_text_splice(
                &NodeId(node_id),
                &Utf16Splice {
                    utf16_start,
                    utf16_delete_len,
                    insert_text,
                },
                next_caret,
            )),
            C::LayoutMath {
                latex,
                display_mode,
            } => to_json_or(&RatexMathLayouter.layout_math(&latex, display_mode), "{}"),
            C::SelectionOverlay => to_json_or(&e.selection_overlay(), "{}"),
            C::PrepareContextMenuAt { pos, is_apple } => {
                to_json_or(&e.prepare_context_menu_at(pos.vec2(), is_apple), "[]")
            }
            other => self.dispatch_style_and_containers(other),
        }
    }

    fn dispatch_style_and_containers(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::SetSelectionFont { font } => void!(e.set_selection_font(font.into_or_default())),
            C::SetSelectionAlign { align } => void!(e.set_selection_align(align.into_or_default())),
            C::SetSelectionVerticalAlign { vertical_align } => {
                void!(e.set_selection_vertical_align(vertical_align.into_or_default()))
            }
            C::SetSelectedTextSizing { sizing } => {
                void!(if let EnumOrFallback::Known(s) = sizing {
                    e.set_selected_text_sizing(s);
                })
            }
            C::SetSelectedTextSize { size_px } => {
                void!(e.set_selected_text_size(size_px.unwrap_or(f64::NAN)))
            }
            C::AdjustSelectionFontSize { delta_px } => {
                void!(e.adjust_selection_font_size(delta_px.unwrap_or(f64::NAN)))
            }
            C::SetSelectionInkColor(oklch) => void!(if let Some(c) = oklch.sanitize(1.0) {
                e.set_selection_ink_color(c);
            }),
            C::AdjustSelectionInkWidth { delta } => {
                void!(e.adjust_selection_ink_width(delta.unwrap_or(f32::NAN)))
            }
            C::VisibleSections(vp) => to_json_or(&e.visible_sections(vp.vec2()), "[]"),
            C::SetSectionTitle { node_id, title } => {
                to_json(&e.set_section_title(&NodeId(node_id), &title))
            }
            C::SetEditingSection { node_id } => {
                void!(e.set_editing_section(non_empty_node_id(node_id)))
            }
            C::SetSelectionSectionFill(oklch) => void!(if let Some(c) = oklch.sanitize(0.16) {
                e.set_selection_section_fill(c);
            }),
            C::SetSelectionSectionHidden { is_hidden } => {
                void!(e.set_selection_section_hidden(is_hidden))
            }
            C::SetSectionHidden { node_id, is_hidden } => {
                to_json(&e.set_section_hidden(&NodeId(node_id), is_hidden))
            }
            C::SetSelectionCardFill { l, c, h, a } => {
                void!(if let Some(col) = crate::sanitize_oklch(
                    l.unwrap_or(0.0),
                    c.unwrap_or(0.0),
                    h.unwrap_or(0.0),
                    a.unwrap_or(1.0),
                ) {
                    e.set_selection_card_fill(col);
                })
            }
            C::SetSelectionCardShape { shape } => {
                void!(e.set_selection_card_shape(shape.into_or_default()))
            }
            C::SetSelectionCardStroke { l, c, h, a, width } => void!({
                let alpha = a.unwrap_or(1.0);
                let w = width.unwrap_or(0.0);
                if alpha <= 0.01 || w <= 0.0 {
                    e.set_selection_card_stroke(canvas_math::Oklch::new(0.0, 0.0, 0.0, 0.0), 0.0);
                } else if let Some(col) = crate::sanitize_oklch(
                    l.unwrap_or(f32::NAN),
                    c.unwrap_or(f32::NAN),
                    h.unwrap_or(f32::NAN),
                    alpha,
                ) {
                    e.set_selection_card_stroke(col, w);
                }
            }),
            C::SetSelectionConnectorColor(oklch) => void!(if let Some(c) = oklch.sanitize(1.0) {
                e.set_selection_connector_color(c);
            }),
            C::AdjustSelectionConnectorWidth { delta } => {
                void!(e.adjust_selection_connector_width(delta.unwrap_or(f32::NAN)))
            }
            C::SetSelectionConnectorCaps { start_cap, end_cap } => {
                void!(e.set_selection_connector_caps(
                    start_cap.into_or_default(),
                    end_cap.into_or_default()
                ))
            }
            C::SetSelectionConnectorRouting { routing } => {
                void!(e.set_selection_connector_routing(routing.into_or_default()))
            }
            other => self.dispatch_widgets_and_media(other),
        }
    }

    fn dispatch_widgets_and_media(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::SetSelectionMediaFrame { frame } => {
                void!(e.set_selection_media_frame(frame.into_or_default()))
            }
            C::SetSelectionLinkUnfurlSize { size } => {
                void!(e.set_selection_link_unfurl_size(size.into_or_default()))
            }
            C::SetSelectionMediaCrop {
                x,
                y,
                width,
                height,
            } => void!(
                e.set_selection_media_crop(
                    x.zip(y)
                        .zip(width.zip(height))
                        .map(|((x, y), (w, h))| canvas_math::Rect::new(x, y, w, h))
                )
            ),
            C::ResetSelectionMediaCrop => void!(e.reset_selection_media_crop()),
            C::SetMediaCropping { active } => void!(e.set_media_cropping(active)),
            C::VisibleConnectors(vp) => to_json_or(&e.visible_connectors(vp.vec2()), "[]"),
            C::SetConnectorLabel { node_id, label } => {
                to_json(&e.set_connector_label(&NodeId(node_id), &label))
            }
            C::SetEditingConnector { node_id } => {
                void!(e.set_editing_connector(non_empty_node_id(node_id)))
            }
            C::SetHtmlInCanvasEnabled { enabled } => void!(e.set_html_in_canvas_enabled(enabled)),
            C::SetMediaAssetStatus {
                sha256,
                page_index,
                status,
            } => void!(if let Some(parsed) = MediaAssetStatus::parse(&status) {
                e.set_media_asset_status(&sha256, page_index, parsed);
            }),
            C::ImageAssets => to_json_or(e.scratch().image_assets(), "[]"),
            C::ImageAssetDataUrl { texture_id } => to_json(&e.image_asset_data_url(texture_id)),
            C::InspectViewport => to_json_or(&e.inspect_viewport(), "{}"),
            C::SemanticTree => to_json_or(&e.semantic_tree(), r#"{"reading_order":[]}"#),
            C::ExportFlightTrace => to_json_or(&e.export_flight_trace(), "[]"),
            C::VisibleWidgets(vp) => to_json_or(&e.visible_widgets(vp.vec2()), "[]"),
            C::WidgetHtml { node_id } => to_json(&e.widget_html(&node_id)),
            C::ActiveWidgetSession => to_json(&e.active_widget_session()),
            C::BeginWidgetInteraction { node_id } => {
                to_json(&e.begin_widget_interaction(&NodeId(node_id)))
            }
            C::BeginWidgetInteractionAt { world_x, world_y } => {
                to_json(&e.begin_widget_interaction_at(Vec2::new(
                    world_x.unwrap_or(f64::NAN),
                    world_y.unwrap_or(f64::NAN),
                )))
            }
            C::EndWidgetInteraction => void!(e.end_widget_interaction()),
            other => self.dispatch_widgets_tail(other),
        }
    }

    fn dispatch_widgets_tail(&mut self, req: C) -> String {
        let e = &mut self.engine;
        match req {
            C::SetWidgetPaused { node_id, paused } => {
                to_json(&e.set_widget_paused(&NodeId(node_id), paused))
            }
            C::ToggleWidgetPaused { node_id } => to_json(&e.toggle_widget_paused(&NodeId(node_id))),
            C::SetWidgetTitle { node_id, title } => {
                to_json(&e.set_widget_title(&NodeId(node_id), &title))
            }
            C::SetEditingWidget { node_id } => {
                void!(e.set_editing_widget(non_empty_node_id(node_id)))
            }
            C::CreateWidget { spec_json } => {
                let id = parse_widget_create_spec(&spec_json, self.last_viewport, e.camera)
                    .ok()
                    .and_then(|(bounds, spec)| e.create_widget(bounds, spec).ok())
                    .map(|id| id.0);
                to_json(&id)
            }
            C::CreateMedia { spec_json } => {
                let s = create_media_from_json(e, &spec_json);
                if s.is_empty() { null_json() } else { s }
            }
            C::ResizeNode {
                node_id,
                width,
                height,
            } => to_json(&e.resize_node(
                &NodeId(node_id),
                width.unwrap_or(f64::NAN),
                height.unwrap_or(f64::NAN),
            )),
            C::UpdateWidgetState {
                node_id,
                state_json,
                summary,
            } => to_json(&e.update_widget_state(&NodeId(node_id), &state_json, summary)),
            C::UpdateWidgetRuntime {
                node_id,
                snapshot_data_url,
                error_message,
            } => to_json(&e.update_widget_runtime(
                &NodeId(node_id),
                snapshot_data_url,
                error_message,
            )),
            C::PendingOcrCount => to_json(&e.pending_ocr_count()),
            C::PendingOcrStrokesLimited { max_strokes } => {
                to_json_or(&e.pending_ocr_strokes_limited(max_strokes), "[]")
            }
            C::ApplyInkOcr { payload_json } => {
                to_json(&crate::rpc_helpers::apply_single_ink_ocr(e, &payload_json))
            }
            C::ApplyInkOcrBatch { payload_json } => to_json(&apply_ink_ocr_batch(e, &payload_json)),
            C::RegisterFavicon { host, sha256, mime } => {
                to_json(&e.register_favicon(&host, &sha256, &mime))
            }
            C::HitTestLinkAt(pos) => to_json(&e.hit_test_link_at(pos.vec2())),
            C::VisibleLinkHosts(vp) => to_json_or(&e.visible_link_hosts(vp.vec2()), "[]"),
            C::CreateLinkUnfurl {
                url,
                screen_x,
                screen_y,
                meta,
            } => to_json(&create_link_unfurl_rpc(e, &url, (screen_x, screen_y), meta)),
            C::UpdateLinkUnfurl { node_id, meta } => {
                to_json(&update_link_unfurl_rpc(e, node_id, meta))
            }
            _ => null_json(),
        }
    }
}
