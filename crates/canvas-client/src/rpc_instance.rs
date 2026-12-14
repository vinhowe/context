//! Typed JSON RPC entrypoint for cold stateful methods on `CanvasClientCore`.
//!
//! Collapses ~100 cold C-ABI / WASM instance methods into one `call_json` entrypoint while
//! 120Hz frame/input/GPU-pointer/binary-bytes methods stay direct zero-copy bindings.

use crate::media_create::create_media_from_json;
use crate::rpc_helpers::{
    LinkUnfurlMetaArgs, apply_ink_ocr_batch, apply_single_ink_ocr, create_card_centered,
    create_link_unfurl_rpc, update_link_unfurl_rpc,
};
use crate::rpc_schema::{
    EnumOrFallback, ModeOrCode, OklchArgs, ScreenPosArgs, ViewportArgs, define_rpc, null_json,
    to_json, to_json_or,
};
use crate::widget_spec::parse_widget_create_spec;
use crate::{CanvasClientCore, finite_ms};
use canvas_engine::{
    ActionId, CanvasEngine, InputModality, InvocationSource, KeyPress, MediaAssetStatus,
    SelectionHandleHit, ToolMode,
};
use canvas_layout::{MathLayouter, RatexMathLayouter};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    CardShape, ClientId, ClientKind, Command, CommentAnchor, ConnectorCap, ConnectorRouting,
    EraserMode, LinkUnfurlSize, MediaFrame, NodeId, SyncServerMsg, TextAlign, TextFont, TextSizing,
    TextVerticalAlign, ToolPreferences,
};
use canvas_sync::Utf16Splice;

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
        let Ok(req) = serde_json::from_str::<ClientCall>(req_json) else {
            return null_json();
        };
        dispatch_instance(&mut self.engine, self.last_viewport, req)
    }
}

define_rpc! {
    enum ClientCall;
    fn dispatch_instance(e: &mut CanvasEngine, last_viewport: Vec2) {
        // --- Tools & Preferences ---
        SetToolMode { mode: ModeOrCode<ToolMode> } =>
            void!(e.set_tool_mode(mode.resolve(ToolMode::from_u8, |_| ToolMode::Select))),
        ToolMode => to_json(e.tool_mode.as_str()),
        SetPrimaryInputCoarse { coarse: bool } => void!(e.set_input_modality(if coarse {
            InputModality::Coarse
        } else {
            InputModality::Fine
        })),
        ToggleEraser => to_json(&e.toggle_eraser().to_u8()),
        TogglePreviousTool => to_json(&e.toggle_previous_tool().to_u8()),
        SelectPenPreset { index: u8 } => void!(e.prefs.select_pen_preset(index)),
        SetPenPresetWidth { index: u8, width: Option<f32> } =>
            void!(e.prefs.set_pen_preset_width(index, width.unwrap_or(f32::NAN))),
        SelectHighlighterPreset { index: u8 } => void!(e.prefs.select_highlighter_preset(index)),
        SetHighlighterPresetWidth { index: u8, width: Option<f32> } =>
            void!(e.prefs.set_highlighter_preset_width(index, width.unwrap_or(f32::NAN))),
        SelectEraserPreset { index: u8 } => void!(e.prefs.select_eraser_preset(index)),
        SetEraserPresetRadius { index: u8, radius: Option<f32> } =>
            void!(e.prefs.set_eraser_preset_radius(index, radius.unwrap_or(f32::NAN))),
        SetEraserMode { mode: ModeOrCode<EraserMode> } =>
            void!(e.prefs.eraser_mode = mode.resolve(EraserMode::from_u8, |_| EraserMode::VectorSplit)),
        SelectColor { index: usize } => void!(e.prefs.select_color(index)),
        AddColorOklch(oklch: OklchArgs) => {
            let idx = oklch.sanitize(1.0).map_or(e.prefs.active_color_index, |c| {
                e.prefs.add_color(c.adapt_for_theme(e.is_dark))
            });
            to_json(&idx)
        },
        ApplyToolPrefs { prefs_json: String } => {
            let ok = serde_json::from_str::<ToolPreferences>(&prefs_json)
                .map(|p| e.prefs = p)
                .is_ok();
            to_json(&ok)
        },
        ToolPrefs => to_json_or(&e.prefs, "{}"),
        ResetCamera => void!(e.reset_camera()),
        SetCamera { origin_x: Option<f64>, origin_y: Option<f64>, zoom: Option<f64> } => to_json(
            &e.set_camera(
                origin_x.unwrap_or(f64::NAN),
                origin_y.unwrap_or(f64::NAN),
                zoom.unwrap_or(f64::NAN),
            ),
        ),
        FitToContent { #[serde(flatten)] vp: ViewportArgs } => to_json(&e.fit_to_content(vp.vec2())),
        FitToSelection { #[serde(flatten)] vp: ViewportArgs } => to_json(&e.fit_to_selection(vp.vec2())),
        SetReadOnly { read_only: bool } => void!(e.set_read_only(read_only)),
        IsReadOnly => to_json(&e.is_read_only()),

        // --- Actions, History & Input ---
        CreateCardCentered { #[serde(flatten)] vp: ViewportArgs, #[serde(default)] label: String } =>
            to_json(&create_card_centered(e, vp.vec2(), &label)),
        Undo => to_json(&e.undo()),
        Redo => to_json(&e.redo()),
        CanUndo => to_json(&e.undo.can_undo()),
        CanRedo => to_json(&e.undo.can_redo()),
        NodeCount => to_json(&e.doc().nodes.len()),
        Dispatch { command_json: String } => to_json(
            &serde_json::from_str::<Command>(&command_json)
                .is_ok_and(|cmd| e.dispatch(&cmd).is_ok()),
        ),
        SearchActions { query: String, is_apple: bool } =>
            to_json_or(&e.search_actions(&query, is_apple), "[]"),
        RunAction { action_id: String, #[serde(flatten)] vp: ViewportArgs } => {
            let eff = ActionId::from_key(&action_id)
                .map_or("ignored", |id| e.run_action(id, vp.vec2()).as_str());
            to_json(eff)
        },
        RunActionWithSource {
            action_id: String,
            source: ModeOrCode<InvocationSource>,
            #[serde(flatten)] vp: ViewportArgs,
        } => {
            const FB: &str =
                r#"{"effect":"ignored","handled":false,"prefs_changed":false,"toast":null}"#;
            ActionId::from_key(&action_id).map_or_else(
                || FB.to_owned(),
                |id| {
                    let src = source.resolve(InvocationSource::from_u8, InvocationSource::parse);
                    to_json_or(&e.execute_action_with_source(id, vp.vec2(), src), FB)
                },
            )
        },
        HandleKeyDown {
            key: String,
            code: String,
            mods: u8,
            now_ms: Option<f64>,
            viewport_w: Option<f64>,
            viewport_h: Option<f64>,
        } => {
            const FB: &str = r#"{"handled":false,"effect":"ignored","action_id":null,"space_pan":null,"prefs_changed":false,"toast":null}"#;
            let vp = viewport_w
                .zip(viewport_h)
                .map_or(last_viewport, |(w, h)| Vec2::new(w, h));
            let kp = KeyPress {
                key: &key,
                code: &code,
                mods,
                now_ms: finite_ms(now_ms.unwrap_or(f64::NAN)),
            };
            to_json_or(&e.handle_key_down(&kp, vp), FB)
        },
        HandleKeyUp { code: String, now_ms: Option<f64> } => to_json_or(
            &e.handle_key_up(&code, finite_ms(now_ms.unwrap_or(f64::NAN))),
            r#"{"handled":false}"#,
        ),
        HitTestSelectionHandle(pos: ScreenPosArgs) => to_json(
            &e.hit_test_selection_handle(pos.vec2())
                .map(SelectionHandleHit::as_str),
        ),
        ResolveDoubleClickAt(pos: ScreenPosArgs) =>
            to_json_or(&e.resolve_double_click_at(pos.vec2()), r#"{"kind":"none"}"#),

        // --- Sync, Editing & Overlay ---
        SetClientIdentity {
            client_id: String,
            display_name: String,
            client_kind: EnumOrFallback<ClientKind>,
        } => void!(e.set_client_identity(ClientId(client_id), display_name, client_kind.resolve())),
        SyncConnected => void!(e.sync_connected()),
        SyncDisconnected => void!(e.sync_disconnected()),
        DrainSyncOutbox => to_json_or(&e.drain_sync_outbox(), "[]"),
        ReceiveSyncMsg { msg_json: String } => to_json(
            &serde_json::from_str::<SyncServerMsg>(&msg_json)
                .is_ok_and(|msg| e.receive_sync_msg(msg)),
        ),
        RemotePeersScreen => to_json_or(&e.remote_peers_screen(), "[]"),
        EndEditing => void!(e.end_editing()),
        ActiveEditSession => to_json(&e.active_edit_session()),
        ApplyTextSplice {
            node_id: String,
            utf16_start: usize,
            utf16_delete_len: usize,
            insert_text: String,
            next_caret: usize,
        } => to_json(&e.apply_text_splice(
            &NodeId(node_id),
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text,
            },
            next_caret,
        )),
        LayoutMath { latex: String, display_mode: bool } =>
            to_json_or(&RatexMathLayouter.layout_math(&latex, display_mode), "{}"),
        SelectionOverlay => to_json_or(&e.selection_overlay(), "{}"),
        PrepareContextMenuAt { #[serde(flatten)] pos: ScreenPosArgs, is_apple: bool } =>
            to_json_or(&e.prepare_context_menu_at(pos.vec2(), is_apple), "[]"),

        // --- Selection Style & Containers ---
        SetSelectionFont { font: EnumOrFallback<TextFont> } =>
            void!(e.set_selection_font(font.into_or_default())),
        SetSelectionAlign { align: EnumOrFallback<TextAlign> } =>
            void!(e.set_selection_align(align.into_or_default())),
        SetSelectionVerticalAlign { vertical_align: EnumOrFallback<TextVerticalAlign> } =>
            void!(e.set_selection_vertical_align(vertical_align.into_or_default())),
        SetSelectedTextSizing { sizing: EnumOrFallback<TextSizing> } => void!(
            if let EnumOrFallback::Known(s) = sizing {
                e.set_selected_text_sizing(s);
            }
        ),
        SetSelectedTextSize { size_px: Option<f64> } =>
            void!(e.set_selected_text_size(size_px.unwrap_or(f64::NAN))),
        AdjustSelectionFontSize { delta_px: Option<f64> } =>
            void!(e.adjust_selection_font_size(delta_px.unwrap_or(f64::NAN))),
        SetSelectionInkColor(oklch: OklchArgs) => void!(
            if let Some(c) = oklch.sanitize(1.0) {
                e.set_selection_ink_color(c);
            }
        ),
        AdjustSelectionInkWidth { delta: Option<f32> } =>
            void!(e.adjust_selection_ink_width(delta.unwrap_or(f32::NAN))),
        VisibleSections(vp: ViewportArgs) => to_json_or(&e.visible_sections(vp.vec2()), "[]"),
        SetSectionTitle { node_id: String, title: String } =>
            to_json(&e.set_section_title(&NodeId(node_id), &title)),
        SetEditingSection { node_id: Option<String> } =>
            void!(e.set_editing_section(non_empty_node_id(node_id))),
        SetSelectionSectionFill(oklch: OklchArgs) => void!(
            if let Some(c) = oklch.sanitize(0.16) {
                e.set_selection_section_fill(c);
            }
        ),
        SetSelectionSectionHidden { is_hidden: bool } =>
            void!(e.set_selection_section_hidden(is_hidden)),
        SetSectionHidden { node_id: String, is_hidden: bool } =>
            to_json(&e.set_section_hidden(&NodeId(node_id), is_hidden)),
        SetSelectionCardFill { l: Option<f32>, c: Option<f32>, h: Option<f32>, a: Option<f32> } => void!(
            if let Some(col) = crate::sanitize_oklch(
                l.unwrap_or(0.0),
                c.unwrap_or(0.0),
                h.unwrap_or(0.0),
                a.unwrap_or(1.0),
            ) {
                e.set_selection_card_fill(col);
            }
        ),
        SetSelectionCardShape { shape: EnumOrFallback<CardShape> } =>
            void!(e.set_selection_card_shape(shape.into_or_default())),
        SetSelectionCardStroke {
            l: Option<f32>,
            c: Option<f32>,
            h: Option<f32>,
            a: Option<f32>,
            width: Option<f32>,
        } => void!({
            let alpha = a.unwrap_or(1.0);
            let w = width.unwrap_or(0.0);
            if alpha <= 0.01 || w <= 0.0 {
                e.set_selection_card_stroke(Oklch::new(0.0, 0.0, 0.0, 0.0), 0.0);
            } else if let Some(col) = crate::sanitize_oklch(
                l.unwrap_or(f32::NAN),
                c.unwrap_or(f32::NAN),
                h.unwrap_or(f32::NAN),
                alpha,
            ) {
                e.set_selection_card_stroke(col, w);
            }
        }),
        SetSelectionConnectorColor(oklch: OklchArgs) => void!(
            if let Some(c) = oklch.sanitize(1.0) {
                e.set_selection_connector_color(c);
            }
        ),
        AdjustSelectionConnectorWidth { delta: Option<f32> } =>
            void!(e.adjust_selection_connector_width(delta.unwrap_or(f32::NAN))),
        SetSelectionConnectorCaps {
            start_cap: EnumOrFallback<ConnectorCap>,
            end_cap: EnumOrFallback<ConnectorCap>,
        } => void!(e.set_selection_connector_caps(
            start_cap.into_or_default(),
            end_cap.into_or_default(),
        )),
        SetSelectionConnectorRouting { routing: EnumOrFallback<ConnectorRouting> } =>
            void!(e.set_selection_connector_routing(routing.into_or_default())),

        // --- Media, Inspection, Widgets, OCR & Links ---
        SetSelectionMediaFrame { frame: EnumOrFallback<MediaFrame> } =>
            void!(e.set_selection_media_frame(frame.into_or_default())),
        SetSelectionLinkUnfurlSize { size: EnumOrFallback<LinkUnfurlSize> } =>
            void!(e.set_selection_link_unfurl_size(size.into_or_default())),
        SetSelectionMediaCrop {
            x: Option<f64>,
            y: Option<f64>,
            width: Option<f64>,
            height: Option<f64>,
        } => void!(e.set_selection_media_crop(
            x.zip(y)
                .zip(width.zip(height))
                .map(|((x, y), (w, h))| Rect::new(x, y, w, h)),
        )),
        ResetSelectionMediaCrop => void!(e.reset_selection_media_crop()),
        SetMediaCropping { active: bool } => void!(e.set_media_cropping(active)),
        VisibleConnectors(vp: ViewportArgs) => to_json_or(&e.visible_connectors(vp.vec2()), "[]"),
        SetConnectorLabel { node_id: String, label: String } =>
            to_json(&e.set_connector_label(&NodeId(node_id), &label)),
        SetEditingConnector { node_id: Option<String> } =>
            void!(e.set_editing_connector(non_empty_node_id(node_id))),
        SetHtmlInCanvasEnabled { enabled: bool } => void!(e.set_html_in_canvas_enabled(enabled)),
        SetMediaAssetStatus { sha256: String, page_index: Option<u32>, status: String } => void!(
            if let Some(parsed) = MediaAssetStatus::parse(&status) {
                e.set_media_asset_status(&sha256, page_index, parsed);
            }
        ),
        ImageAssets => to_json_or(e.scratch().image_assets(), "[]"),
        ImageAssetDataUrl { texture_id: u32 } => to_json(&e.image_asset_data_url(texture_id)),
        InspectViewport => to_json_or(&e.inspect_viewport(), "{}"),
        SemanticTree => to_json_or(&e.semantic_tree(), r#"{"reading_order":[]}"#),
        ExportFlightTrace => to_json_or(&e.export_flight_trace(), "[]"),
        VisibleWidgets(vp: ViewportArgs) => to_json_or(&e.visible_widgets(vp.vec2()), "[]"),
        WidgetHtml { node_id: String } => to_json(&e.widget_html(&node_id)),
        ActiveWidgetSession => to_json(&e.active_widget_session()),
        BeginWidgetInteraction { node_id: String } =>
            to_json(&e.begin_widget_interaction(&NodeId(node_id))),
        BeginWidgetInteractionAt { world_x: Option<f64>, world_y: Option<f64> } => to_json(
            &e.begin_widget_interaction_at(Vec2::new(
                world_x.unwrap_or(f64::NAN),
                world_y.unwrap_or(f64::NAN),
            )),
        ),
        EndWidgetInteraction => void!(e.end_widget_interaction()),
        SetWidgetPaused { node_id: String, paused: bool } =>
            to_json(&e.set_widget_paused(&NodeId(node_id), paused)),
        ToggleWidgetPaused { node_id: String } =>
            to_json(&e.toggle_widget_paused(&NodeId(node_id))),
        SetWidgetTitle { node_id: String, title: String } =>
            to_json(&e.set_widget_title(&NodeId(node_id), &title)),
        SetEditingWidget { node_id: Option<String> } =>
            void!(e.set_editing_widget(non_empty_node_id(node_id))),
        CreateWidget { spec_json: String } => {
            let id = parse_widget_create_spec(&spec_json, last_viewport, e.camera)
                .ok()
                .and_then(|(bounds, spec)| e.create_widget(bounds, spec).ok())
                .map(|id| id.0);
            to_json(&id)
        },
        CreateMedia { spec_json: String } => {
            let s = create_media_from_json(e, &spec_json);
            if s.is_empty() { null_json() } else { s }
        },
        ResizeNode { node_id: String, width: Option<f64>, height: Option<f64> } => to_json(
            &e.resize_node(
                &NodeId(node_id),
                width.unwrap_or(f64::NAN),
                height.unwrap_or(f64::NAN),
            ),
        ),
        UpdateWidgetState { node_id: String, state_json: String, summary: Option<String> } =>
            to_json(&e.update_widget_state(&NodeId(node_id), &state_json, summary)),
        UpdateWidgetRuntime {
            node_id: String,
            snapshot_data_url: Option<String>,
            error_message: Option<String>,
        } => to_json(&e.update_widget_runtime(&NodeId(node_id), snapshot_data_url, error_message)),
        PendingOcrCount => to_json(&e.pending_ocr_count()),
        PendingOcrStrokesLimited { max_strokes: usize } =>
            to_json_or(&e.pending_ocr_strokes_limited(max_strokes), "[]"),
        ApplyInkOcr { payload_json: String } => to_json(&apply_single_ink_ocr(e, &payload_json)),
        ApplyInkOcrBatch { payload_json: String } => to_json(&apply_ink_ocr_batch(e, &payload_json)),
        RegisterFavicon { host: String, sha256: String, mime: String } =>
            to_json(&e.register_favicon(&host, &sha256, &mime)),
        HitTestLinkAt(pos: ScreenPosArgs) => to_json(&e.hit_test_link_at(pos.vec2())),
        VisibleLinkHosts(vp: ViewportArgs) => to_json_or(&e.visible_link_hosts(vp.vec2()), "[]"),
        CreateLinkUnfurl {
            url: String,
            #[serde(default)] screen_x: Option<f64>,
            #[serde(default)] screen_y: Option<f64>,
            #[serde(flatten)] meta: LinkUnfurlMetaArgs,
        } => to_json(&create_link_unfurl_rpc(e, &url, (screen_x, screen_y), meta)),
        UpdateLinkUnfurl { node_id: String, #[serde(flatten)] meta: LinkUnfurlMetaArgs } =>
            to_json(&update_link_unfurl_rpc(e, node_id, meta)),

        // --- Spatial Comments ---
        VisibleComments {
            #[serde(flatten)] vp: ViewportArgs,
            #[serde(default)] show_resolved: bool,
            #[serde(default)] active_node_id: Option<String>,
        } => {
            let active = non_empty_node_id(active_node_id);
            to_json_or(
                &e.visible_comments(vp.vec2(), show_resolved, active.as_ref()),
                r#"{"comments_visible":true,"open_count":0,"resolved_count":0,"clusters":[]}"#,
            )
        },
        ListComments { #[serde(default)] filter: Option<String> } =>
            to_json_or(&e.list_comments(filter.as_deref()), "[]"),
        CommentThread { node_id: String } =>
            to_json(&e.comment_thread(&NodeId(node_id))),
        PreviewCommentAnchor(pos: ScreenPosArgs) =>
            to_json(&e.preview_comment_anchor(pos.vec2())),
        ProjectCommentAnchor {
            world_x: f64,
            world_y: f64,
            #[serde(default)] node_id: Option<String>,
            #[serde(default)] u: Option<f64>,
            #[serde(default)] v: Option<f64>,
        } => {
            let fallback = Vec2::new(world_x, world_y);
            let anchor = match (non_empty_node_id(node_id), u, v) {
                (Some(id), Some(u), Some(v)) => CommentAnchor::Node {
                    node_id: id,
                    offset: Vec2::new(u, v),
                },
                _ => CommentAnchor::World { pos: fallback },
            };
            to_json(&e.project_comment_anchor(&anchor, fallback))
        },
        CreateCommentAt {
            #[serde(flatten)] pos: ScreenPosArgs,
            #[serde(default)] world_x: Option<f64>,
            #[serde(default)] world_y: Option<f64>,
            body: String,
            #[serde(default)] now_ms: Option<f64>,
        } => {
            let now = finite_ms(now_ms.unwrap_or(0.0));
            let res = if let (Some(wx), Some(wy)) = (world_x, world_y) {
                e.create_comment_at_world(Vec2::new(wx, wy), &body, now)
            } else {
                e.create_comment_at(pos.vec2(), &body, now)
            };
            to_json(&res)
        },
        ReplyComment {
            node_id: String,
            body: String,
            #[serde(default)] now_ms: Option<f64>,
        } => to_json(&e.reply_comment(
            &NodeId(node_id),
            &body,
            finite_ms(now_ms.unwrap_or(0.0)),
        )),
        EditCommentMessage {
            node_id: String,
            message_id: String,
            body: String,
            #[serde(default)] now_ms: Option<f64>,
        } => to_json(&e.edit_comment_message(
            &NodeId(node_id),
            &message_id,
            &body,
            finite_ms(now_ms.unwrap_or(0.0)),
        )),
        DeleteCommentMessage { node_id: String, message_id: String } =>
            to_json(&e.delete_comment_message(&NodeId(node_id), &message_id)),
        DeleteCommentThread { node_id: String } =>
            to_json(&e.delete_comment_thread(&NodeId(node_id))),
        ToggleCommentReaction { node_id: String, message_id: String, emoji: String } =>
            to_json(&e.toggle_comment_reaction(&NodeId(node_id), &message_id, &emoji)),
        SetCommentResolved {
            node_id: String,
            resolved: bool,
            #[serde(default)] now_ms: Option<f64>,
        } => to_json(&e.set_comment_resolved(
            &NodeId(node_id),
            resolved,
            finite_ms(now_ms.unwrap_or(0.0)),
        )),
        MoveCommentAnchor { node_id: String, #[serde(flatten)] pos: ScreenPosArgs } =>
            to_json(&e.move_comment_anchor(&NodeId(node_id), pos.vec2())),
        FocusComment { node_id: String, #[serde(flatten)] vp: ViewportArgs } =>
            to_json(&e.focus_comment(&NodeId(node_id), vp.vec2())),
        SetCommentsVisible { visible: bool } => void!(e.set_comments_visible(visible)),
        CommentsVisible => to_json(&e.comments_visible()),
    }
}
