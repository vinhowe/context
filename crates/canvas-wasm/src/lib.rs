//! Paper-thin `wasm-bindgen` shell over `canvas-engine` for `apps/canvas-web`.
//! Exposes direct numeric hot-path methods and zero-copy linear-memory buffer pointers,
//! with outer-boundary `catch_unwind` containment.

use canvas_engine::{
    ActionId, CanvasEngine, InkOcrResult, InputModality, InvocationSource, KeyPress, ToolMode,
    WidgetCreateSpec,
};
use canvas_layout::{BuiltInMathLayouter, MathLayouter};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, ClientId, ClientKind, Command, ConnectorCap, EraserMode, InputEvent,
    NodeId, StylusSample, SyncServerMsg, TextAlign, TextFont,
};
use canvas_sync::Utf16Splice;
use std::panic::{AssertUnwindSafe, catch_unwind};
use wasm_bindgen::prelude::*;

/// Browser-owned handle to a headless Rust `CanvasEngine`.
#[wasm_bindgen]
#[derive(Debug)]
pub struct WasmCanvas {
    engine: CanvasEngine,
    last_viewport: Vec2,
}

#[wasm_bindgen]
impl WasmCanvas {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(board_id: String) -> Self {
        Self {
            engine: CanvasEngine::new(BoardId(board_id)),
            last_viewport: Vec2::new(1280.0, 800.0),
        }
    }

    #[wasm_bindgen(js_name = setToolMode)]
    pub fn set_tool_mode(&mut self, mode: &str) {
        let next = match mode {
            "ink" => ToolMode::Ink,
            "eraser" => ToolMode::Eraser,
            "hand" => ToolMode::Hand,
            "text" => ToolMode::Text,
            "card" => ToolMode::Card,
            "lasso" => ToolMode::Lasso,
            "section" => ToolMode::Section,
            "connector" => ToolMode::Connector,
            _ => ToolMode::Select,
        };
        self.engine.set_tool_mode(next);
    }

    #[wasm_bindgen(js_name = toolMode)]
    #[must_use]
    pub fn tool_mode(&self) -> String {
        self.engine.tool_mode.as_str().to_owned()
    }

    #[wasm_bindgen(js_name = setPrimaryInputCoarse)]
    pub fn set_primary_input_coarse(&mut self, coarse: bool) {
        self.engine.set_input_modality(if coarse {
            InputModality::Coarse
        } else {
            InputModality::Fine
        });
    }

    #[wasm_bindgen(js_name = toggleEraser)]
    pub fn toggle_eraser(&mut self) -> String {
        let _ = self.engine.toggle_eraser();
        self.tool_mode()
    }

    #[wasm_bindgen(js_name = togglePreviousTool)]
    pub fn toggle_previous_tool(&mut self) -> String {
        let _ = self.engine.toggle_previous_tool();
        self.tool_mode()
    }

    #[wasm_bindgen(js_name = selectPenPreset)]
    pub fn select_pen_preset(&mut self, index: u8) {
        self.engine.prefs.select_pen_preset(index);
    }

    #[wasm_bindgen(js_name = setPenPresetWidth)]
    pub fn set_pen_preset_width(&mut self, index: u8, width: f32) {
        self.engine.prefs.set_pen_preset_width(index, width);
    }

    #[wasm_bindgen(js_name = selectEraserPreset)]
    pub fn select_eraser_preset(&mut self, index: u8) {
        self.engine.prefs.select_eraser_preset(index);
    }

    #[wasm_bindgen(js_name = setEraserPresetRadius)]
    pub fn set_eraser_preset_radius(&mut self, index: u8, radius: f32) {
        self.engine.prefs.set_eraser_preset_radius(index, radius);
    }

    #[wasm_bindgen(js_name = setEraserMode)]
    pub fn set_eraser_mode(&mut self, mode: &str) {
        self.engine.prefs.eraser_mode = if mode == "whole_stroke" {
            EraserMode::WholeStroke
        } else {
            EraserMode::VectorSplit
        };
    }

    #[wasm_bindgen(js_name = selectColor)]
    pub fn select_color(&mut self, index: usize) {
        self.engine.prefs.select_color(index);
    }

    #[wasm_bindgen(js_name = addColorOklch)]
    pub fn add_color_oklch(&mut self, l: f32, c: f32, h: f32) -> usize {
        self.engine
            .prefs
            .add_color(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 1.0))
    }

    #[wasm_bindgen(js_name = setVimMode)]
    pub fn set_vim_mode(&mut self, enabled: bool) {
        self.engine.prefs.vim_mode = enabled;
    }

    /// Hydrate per-user `ToolPreferences` from synced JSON (returns `true` on valid payload).
    #[wasm_bindgen(js_name = applyToolPrefsJson)]
    pub fn apply_tool_prefs_json(&mut self, prefs_json: &str) -> bool {
        let Ok(prefs) = serde_json::from_str::<canvas_schema::ToolPreferences>(prefs_json) else {
            return false;
        };
        self.engine.prefs = prefs;
        true
    }

    /// Return current syncable `ToolPreferences` as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = toolPrefsJson)]
    pub fn tool_prefs_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.prefs)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = activePenWidth)]
    #[must_use]
    pub fn active_pen_width(&self) -> f32 {
        self.engine.prefs.active_pen_width()
    }

    #[wasm_bindgen(js_name = activeEraserRadius)]
    #[must_use]
    pub fn active_eraser_radius(&self) -> f32 {
        self.engine.prefs.active_eraser_radius()
    }

    #[wasm_bindgen(js_name = pan)]
    pub fn pan(&mut self, dx: f64, dy: f64) {
        self.engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(dx, dy),
        });
    }

    #[wasm_bindgen(js_name = zoom)]
    pub fn zoom(&mut self, anchor_x: f64, anchor_y: f64, factor: f64) {
        self.engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(anchor_x, anchor_y),
            factor,
        });
    }

    #[wasm_bindgen(js_name = resetCamera)]
    pub fn reset_camera(&mut self) {
        self.engine.reset_camera();
    }

    #[wasm_bindgen(js_name = pointerDown)]
    pub fn pointer_down(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .handle_input(&InputEvent::PointerDown(make_sample(x, y, ts_ms, pressure)));
    }

    /// Feed a flat batch of coalesced samples packed as `[x, y, ts_ms, pressure, ...]`.
    #[wasm_bindgen(js_name = pointerMoveBatch)]
    pub fn pointer_move_batch(&mut self, packed: &[f64]) {
        let mut samples = Vec::with_capacity(packed.len() / 4);
        for chunk in packed.chunks_exact(4) {
            if let [x, y, ts_ms, pressure] = *chunk {
                #[allow(clippy::cast_possible_truncation)]
                samples.push(make_sample(x, y, ts_ms, pressure as f32));
            }
        }
        if !samples.is_empty() {
            self.engine.handle_input(&InputEvent::PointerMove(samples));
        }
    }

    #[wasm_bindgen(js_name = pointerUp)]
    pub fn pointer_up(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .handle_input(&InputEvent::PointerUp(make_sample(x, y, ts_ms, pressure)));
    }

    #[wasm_bindgen(js_name = pointerCancel)]
    pub fn pointer_cancel(&mut self) {
        self.engine.handle_input(&InputEvent::PointerCancel);
    }

    /// Create a card near the center of the current viewport.
    ///
    /// # Errors
    /// Returns a JS string error if command validation fails.
    #[wasm_bindgen(js_name = createCardCentered)]
    pub fn create_card_centered(
        &mut self,
        viewport_w: f64,
        viewport_h: f64,
        label: &str,
    ) -> Result<String, JsValue> {
        let count = self.engine.doc().nodes.len();
        #[allow(clippy::cast_precision_loss)]
        let stagger = ((count % 5) as f64) * 24.0;
        let center = self
            .engine
            .camera
            .screen_to_world(Vec2::new(viewport_w * 0.5, viewport_h * 0.5));
        let bounds = Rect::new(
            center.x - 120.0 + stagger,
            center.y - 65.0 + stagger,
            240.0,
            130.0,
        );
        self.engine
            .create_card(bounds, label)
            .map(|id| id.0)
            .map_err(|rej| JsValue::from_str(&format!("rejected: {rej:?}")))
    }

    #[wasm_bindgen(js_name = undo)]
    pub fn undo(&mut self) -> bool {
        self.engine.undo()
    }

    #[wasm_bindgen(js_name = redo)]
    pub fn redo(&mut self) -> bool {
        self.engine.redo()
    }

    #[wasm_bindgen(js_name = canUndo)]
    #[must_use]
    pub fn can_undo(&self) -> bool {
        self.engine.undo.can_undo()
    }

    #[wasm_bindgen(js_name = canRedo)]
    #[must_use]
    pub fn can_redo(&self) -> bool {
        self.engine.undo.can_redo()
    }

    #[wasm_bindgen(js_name = nodeCount)]
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.engine.doc().nodes.len()
    }

    /// Rebuild flat GPU instance buffers for the current viewport (zero heap allocs once warm).
    #[wasm_bindgen(js_name = prepareFrame)]
    pub fn prepare_frame(&mut self, viewport_w: f64, viewport_h: f64) {
        self.last_viewport = Vec2::new(viewport_w, viewport_h);
        let _ = self.engine.prepare_frame(self.last_viewport);
    }

    /// Byte offset into WASM linear memory for the 48-byte aligned rect instance `Float32Array`.
    #[wasm_bindgen(js_name = rectDataPtr)]
    #[must_use]
    pub fn rect_data_ptr(&self) -> usize {
        self.engine.scratch().rect_floats().as_ptr() as usize
    }

    #[wasm_bindgen(js_name = rectFloatCount)]
    #[must_use]
    pub fn rect_float_count(&self) -> usize {
        self.engine.scratch().rect_floats().len()
    }

    /// Byte offset into WASM linear memory for the 48-byte aligned ink capsule `Float32Array`.
    #[wasm_bindgen(js_name = inkDataPtr)]
    #[must_use]
    pub fn ink_data_ptr(&self) -> usize {
        self.engine.scratch().ink_floats().as_ptr() as usize
    }

    #[wasm_bindgen(js_name = inkFloatCount)]
    #[must_use]
    pub fn ink_float_count(&self) -> usize {
        self.engine.scratch().ink_floats().len()
    }

    /// Update active canvas color scheme (`true` = dark, `false` = light).
    #[wasm_bindgen(js_name = setThemeDark)]
    pub fn set_theme_dark(&mut self, is_dark: bool) {
        self.engine.set_theme_dark(is_dark);
    }

    /// Register raw TrueType/OpenType font bytes into the engine's shared font registry.
    #[wasm_bindgen(js_name = registerFont)]
    pub fn register_font(&mut self, key: &str, bytes: &[u8]) -> bool {
        self.engine.register_font(key.to_owned(), bytes.to_vec())
    }

    /// Byte offset into WASM linear memory for unified z-ordered GPU draw commands (`8 x f32` per op).
    #[wasm_bindgen(js_name = drawOpDataPtr)]
    #[must_use]
    pub fn draw_op_data_ptr(&self) -> usize {
        self.engine.scratch().draw_ops().as_ptr() as usize
    }

    #[wasm_bindgen(js_name = drawOpFloatCount)]
    #[must_use]
    pub fn draw_op_float_count(&self) -> usize {
        self.engine.scratch().draw_ops().len()
    }

    #[wasm_bindgen(js_name = cameraOriginX)]
    #[must_use]
    pub fn camera_origin_x(&self) -> f64 {
        self.engine.camera.origin.x
    }

    #[wasm_bindgen(js_name = cameraOriginY)]
    #[must_use]
    pub fn camera_origin_y(&self) -> f64 {
        self.engine.camera.origin.y
    }

    #[wasm_bindgen(js_name = cameraZoom)]
    #[must_use]
    pub fn camera_zoom(&self) -> f64 {
        self.engine.camera.zoom
    }

    /// Dispatch a JSON-encoded `Command`; returns `Ok(())` or a JSON error string.
    ///
    /// # Errors
    /// Returns a JS string error if the command is invalid or rejected.
    #[wasm_bindgen(js_name = dispatchJson)]
    pub fn dispatch_json(&mut self, command_json: &str) -> Result<(), JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let cmd: Command = serde_json::from_str(command_json)
                .map_err(|e| JsValue::from_str(&format!("invalid command JSON: {e}")))?;
            self.engine
                .dispatch(&cmd)
                .map_err(|rej| JsValue::from_str(&format!("rejected: {rej:?}")))
        }))
        .unwrap_or_else(|_| Err(JsValue::from_str("internal engine panic contained")))
    }

    /// Export the Flight Recorder trace as JSON for instant deterministic regression replay.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = exportFlightTraceJson)]
    pub fn export_flight_trace_json(&self) -> Result<String, JsValue> {
        serde_json::to_string_pretty(&self.engine.export_flight_trace())
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Return the Semantic A11y/AI tree as JSON for the hidden ARIA container.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = semanticTreeJson)]
    pub fn semantic_tree_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.semantic_tree())
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Fuzzy-search all context-appropriate actions for the Command Palette as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = searchActionsJson)]
    pub fn search_actions_json(&self, query: &str, is_apple: bool) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.search_actions(query, is_apple))
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Execute a registered action by key (`"handled" | "open_palette" | "export_trace" | "ignored"`).
    #[wasm_bindgen(js_name = runAction)]
    pub fn run_action(&mut self, action_id: &str, viewport_w: f64, viewport_h: f64) -> String {
        let Some(id) = ActionId::from_key(action_id) else {
            return "ignored".to_owned();
        };
        self.engine
            .run_action(id, Vec2::new(viewport_w, viewport_h))
            .as_str()
            .to_owned()
    }

    /// Execute a registered action with its `InvocationSource` (`"shortcut" | "palette" | "menu" | "toolbar"`),
    /// returning JSON `ActionOutcome` including any Feedback Delta `ActionToast`.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = runActionWithSourceJson)]
    pub fn run_action_with_source_json(
        &mut self,
        action_id: &str,
        source: &str,
        viewport_w: f64,
        viewport_h: f64,
    ) -> Result<String, JsValue> {
        let Some(id) = ActionId::from_key(action_id) else {
            return Ok(r#"{"effect":"ignored","handled":false,"toast":null}"#.to_owned());
        };
        let out = self.engine.execute_action_with_source(
            id,
            Vec2::new(viewport_w, viewport_h),
            InvocationSource::parse(source),
        );
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Resolve and execute a normalized key-down event against the Rust keymap.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[allow(clippy::cast_possible_truncation)]
    #[wasm_bindgen(js_name = handleKeyDown)]
    pub fn handle_key_down(
        &mut self,
        key: &str,
        code: &str,
        mods: u8,
        now_ms: f64,
    ) -> Result<String, JsValue> {
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        let out = self.engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms: ts,
            },
            self.last_viewport,
        );
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Handle key-up for spring-loaded holds (`Space` pan release, held `E` snap-back).
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[allow(clippy::cast_possible_truncation)]
    #[wasm_bindgen(js_name = handleKeyUp)]
    pub fn handle_key_up(&mut self, code: &str, now_ms: f64) -> Result<String, JsValue> {
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        let out = self.engine.handle_key_up(code, ts);
        serde_json::to_string(&out).map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Set or clear a user keybind override (`chord == ""` removes the override).
    #[wasm_bindgen(js_name = setKeybindOverride)]
    pub fn set_keybind_override(&mut self, action_id: &str, chord: &str) {
        if chord.trim().is_empty() {
            self.engine.prefs.keybind_overrides.remove(action_id);
        } else {
            self.engine
                .prefs
                .keybind_overrides
                .insert(action_id.to_owned(), chord.trim().to_owned());
        }
    }

    #[wasm_bindgen(js_name = setClientIdentity)]
    pub fn set_client_identity(&mut self, client_id: &str, display_name: &str, client_kind: &str) {
        self.engine.set_client_identity(
            ClientId(client_id.to_owned()),
            display_name.to_owned(),
            ClientKind::parse(client_kind),
        );
    }

    #[wasm_bindgen(js_name = syncConnected)]
    pub fn sync_connected(&mut self) {
        self.engine.sync_connected();
    }

    #[wasm_bindgen(js_name = syncDisconnected)]
    pub fn sync_disconnected(&mut self) {
        self.engine.sync_disconnected();
    }

    /// Drain queued outbound sync protocol messages as a JSON array.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = drainSyncOutboxJson)]
    pub fn drain_sync_outbox_json(&mut self) -> Result<String, JsValue> {
        let msgs = self.engine.drain_sync_outbox();
        serde_json::to_string(&msgs)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Feed a JSON-encoded `SyncServerMsg`; returns `true` if the view or peer presence changed.
    ///
    /// # Errors
    /// Returns a JS string error if the server message is invalid JSON.
    #[wasm_bindgen(js_name = receiveSyncMsgJson)]
    pub fn receive_sync_msg_json(&mut self, msg_json: &str) -> Result<bool, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let msg: SyncServerMsg = serde_json::from_str(msg_json)
                .map_err(|e| JsValue::from_str(&format!("invalid sync msg JSON: {e}")))?;
            Ok(self.engine.receive_sync_msg(msg))
        }))
        .unwrap_or_else(|_| Err(JsValue::from_str("internal sync panic contained")))
    }

    #[wasm_bindgen(js_name = queuePresence)]
    pub fn queue_presence(&mut self, screen_x: f64, screen_y: f64, visible: bool) {
        let pos = if visible {
            Some(Vec2::new(screen_x, screen_y))
        } else {
            None
        };
        self.engine.queue_presence_screen(pos);
    }

    /// Advance remote cursor & ephemeral scene springs (`bit 1 = cursors_moved`, `bit 2 = scene_moved`).
    #[wasm_bindgen(js_name = stepPresence)]
    pub fn step_presence(&mut self, dt_secs: f64) -> u8 {
        self.engine.step_presence(dt_secs).to_bits()
    }

    /// Return remote peers projected into screen coordinates as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = remotePeersScreenJson)]
    pub fn remote_peers_screen_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.remote_peers_screen())
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = syncPendingCount)]
    #[must_use]
    pub fn sync_pending_count(&self) -> usize {
        self.engine.sync.pending_count()
    }

    #[wasm_bindgen(js_name = undoAgentTurn)]
    pub fn undo_agent_turn(&mut self, turn_id: &str) -> bool {
        self.engine
            .undo_agent_turn(&AgentTurnId(turn_id.to_owned()))
    }

    /// Hit-test a card at `(screen_x, screen_y)` and enter Focus-Swap editing; returns JSON `EditSessionView | null`.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = beginEditingAt)]
    pub fn begin_editing_at(&mut self, screen_x: f64, screen_y: f64) -> Result<String, JsValue> {
        let session = self.engine.begin_editing_at(Vec2::new(screen_x, screen_y));
        serde_json::to_string(&session)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Enter Focus-Swap editing on a specific card node ID; returns JSON `EditSessionView | null`.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = beginEditingNode)]
    pub fn begin_editing_node(&mut self, node_id: &str) -> Result<String, JsValue> {
        let session = self.engine.begin_editing_node(&NodeId(node_id.to_owned()));
        serde_json::to_string(&session)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = endEditing)]
    pub fn end_editing(&mut self) {
        self.engine.end_editing();
    }

    /// Return the current Focus-Swap editing session as JSON (`EditSessionView | null`).
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = activeEditSessionJson)]
    pub fn active_edit_session_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.active_edit_session())
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Apply a native UTF-16 splice from DOM `<textarea>` into `Loro` CRDT and queue sync delta.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = applyTextSplice)]
    pub fn apply_text_splice(
        &mut self,
        node_id: &str,
        utf16_start: usize,
        utf16_delete_len: usize,
        insert_text: &str,
        next_caret: usize,
    ) -> bool {
        self.engine.apply_text_splice(
            &NodeId(node_id.to_owned()),
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text: insert_text.to_owned(),
            },
            next_caret,
        )
    }

    /// Return all visible cards with deterministic Rust Markdown + LaTeX layout runs as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = visibleCardsJson)]
    pub fn visible_cards_json(&self, viewport_w: f64, viewport_h: f64) -> Result<String, JsValue> {
        let cards = self
            .engine
            .visible_rendered_cards(Vec2::new(viewport_w, viewport_h));
        serde_json::to_string(&cards)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    /// Lay out a single LaTeX expression deterministically via Rust `BuiltInMathLayouter` as JSON.
    /// Used by Obsidian-style Live Preview widgets so edit-mode math matches at-rest math identically.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = layoutMathJson)]
    pub fn layout_math_json(&self, latex: &str, display_mode: bool) -> Result<String, JsValue> {
        let laid = BuiltInMathLayouter.layout_math(latex, display_mode);
        serde_json::to_string(&laid)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = updateHoverScreen)]
    pub fn update_hover_screen(&mut self, screen_x: f64, screen_y: f64) {
        self.engine
            .update_hover_screen(Vec2::new(screen_x, screen_y));
    }

    #[wasm_bindgen(js_name = selectPointerDown)]
    pub fn select_pointer_down(&mut self, screen_x: f64, screen_y: f64, shift: bool) {
        self.engine
            .select_pointer_down(Vec2::new(screen_x, screen_y), shift);
    }

    #[wasm_bindgen(js_name = selectPointerMove)]
    pub fn select_pointer_move(&mut self, screen_x: f64, screen_y: f64, shift: bool) {
        self.engine
            .select_pointer_move(Vec2::new(screen_x, screen_y), shift);
    }

    #[wasm_bindgen(js_name = selectPointerUp)]
    pub fn select_pointer_up(&mut self, screen_x: f64, screen_y: f64) {
        self.engine.select_pointer_up(Vec2::new(screen_x, screen_y));
    }

    /// Return current Rust-projected selection box, handles, hover outline, marquee, & snap guides.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = selectionOverlayJson)]
    pub fn selection_overlay_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.engine.selection_overlay())
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = setSelectionFont)]
    pub fn set_selection_font(&mut self, font: &str) {
        let parsed = match font {
            "sans" => TextFont::Sans,
            "rounded" => TextFont::Rounded,
            "sketch" => TextFont::Sketch,
            "mono" => TextFont::Mono,
            _ => TextFont::Serif,
        };
        self.engine.set_selection_font(parsed);
    }

    #[wasm_bindgen(js_name = setSelectionAlign)]
    pub fn set_selection_align(&mut self, align: &str) {
        let parsed = match align {
            "center" => TextAlign::Center,
            "right" => TextAlign::Right,
            _ => TextAlign::Left,
        };
        self.engine.set_selection_align(parsed);
    }

    #[wasm_bindgen(js_name = adjustSelectionFontSize)]
    pub fn adjust_selection_font_size(&mut self, delta_px: f64) {
        self.engine.adjust_selection_font_size(delta_px);
    }

    #[wasm_bindgen(js_name = setSelectionInkColor)]
    pub fn set_selection_ink_color(&mut self, l: f32, c: f32, h: f32) {
        self.engine
            .set_selection_ink_color(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 1.0));
    }

    #[wasm_bindgen(js_name = adjustSelectionInkWidth)]
    pub fn adjust_selection_ink_width(&mut self, delta: f32) {
        self.engine.adjust_selection_ink_width(delta);
    }

    /// Return all visible `FigJam` Sections with screen-space header geometry as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = visibleSectionsJson)]
    pub fn visible_sections_json(
        &self,
        viewport_w: f64,
        viewport_h: f64,
    ) -> Result<String, JsValue> {
        let sections = self
            .engine
            .visible_sections(Vec2::new(viewport_w, viewport_h));
        serde_json::to_string(&sections)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[wasm_bindgen(js_name = setSectionTitle)]
    pub fn set_section_title(&mut self, node_id: &str, title: &str) -> bool {
        self.engine
            .set_section_title(&NodeId(node_id.to_owned()), title)
    }

    #[wasm_bindgen(js_name = setSelectionSectionFill)]
    pub fn set_selection_section_fill(&mut self, l: f32, c: f32, h: f32) {
        self.engine
            .set_selection_section_fill(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 0.16));
    }

    #[wasm_bindgen(js_name = setSelectionConnectorColor)]
    pub fn set_selection_connector_color(&mut self, l: f32, c: f32, h: f32) {
        self.engine.set_selection_connector_color(Oklch::new(
            l.clamp(0.0, 1.0),
            c.max(0.0),
            h,
            1.0,
        ));
    }

    #[wasm_bindgen(js_name = adjustSelectionConnectorWidth)]
    pub fn adjust_selection_connector_width(&mut self, delta: f32) {
        self.engine.adjust_selection_connector_width(delta);
    }

    #[wasm_bindgen(js_name = setSelectionConnectorCaps)]
    pub fn set_selection_connector_caps(&mut self, start_cap: &str, end_cap: &str) {
        let parse_cap = |raw: &str| match raw {
            "arrow" => ConnectorCap::Arrow,
            _ => ConnectorCap::None,
        };
        self.engine
            .set_selection_connector_caps(parse_cap(start_cap), parse_cap(end_cap));
    }

    #[wasm_bindgen(js_name = cycleSelectionConnectorCaps)]
    pub fn cycle_selection_connector_caps(&mut self) {
        self.engine.cycle_selection_connector_caps();
    }

    /// Return all visible `FigJam` Connectors with screen-space mid-line label anchors as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = visibleConnectorsJson)]
    pub fn visible_connectors_json(
        &self,
        viewport_w: f64,
        viewport_h: f64,
    ) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let conns = self
                .engine
                .visible_connectors(Vec2::new(viewport_w, viewport_h));
            serde_json::to_string(&conns)
                .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
        }))
        .unwrap_or_else(|_| Err(JsValue::from_str("internal connector projection panic")))
    }

    #[wasm_bindgen(js_name = setConnectorLabel)]
    pub fn set_connector_label(&mut self, node_id: &str, label: &str) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .set_connector_label(&NodeId(node_id.to_owned()), label)
        }))
        .unwrap_or(false)
    }

    #[must_use]
    #[wasm_bindgen(js_name = hitTestConnectorAt)]
    pub fn hit_test_connector_at(&self, screen_x: f64, screen_y: f64) -> Option<String> {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .hit_test_connector_at(Vec2::new(screen_x, screen_y))
                .map(|id| id.0)
        }))
        .ok()
        .flatten()
    }

    /// Prepare selection at `(screen_x, screen_y)` and return canonical Rust context-menu actions as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails.
    #[wasm_bindgen(js_name = prepareContextMenuAtJson)]
    pub fn prepare_context_menu_at_json(
        &mut self,
        screen_x: f64,
        screen_y: f64,
        is_apple: bool,
    ) -> Result<String, JsValue> {
        let actions = self
            .engine
            .prepare_context_menu_at(Vec2::new(screen_x, screen_y), is_apple);
        serde_json::to_string(&actions)
            .map_err(|e| JsValue::from_str(&format!("serialize error: {e}")))
    }

    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = pointerDownUnified)]
    pub fn pointer_down_unified(
        &mut self,
        x: f64,
        y: f64,
        ts_ms: f64,
        pressure: f32,
        mods: u8,
        force_pan: bool,
    ) {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .pointer_down_unified(make_sample(x, y, ts_ms, pressure), mods, force_pan);
        }));
    }

    #[wasm_bindgen(js_name = pointerMoveUnifiedBatch)]
    pub fn pointer_move_unified_batch(&mut self, packed: &[f64], mods: u8) {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let mut samples = Vec::with_capacity(packed.len() / 4);
            for chunk in packed.chunks_exact(4) {
                if let [x, y, ts_ms, pressure] = *chunk {
                    #[allow(clippy::cast_possible_truncation)]
                    samples.push(make_sample(x, y, ts_ms, pressure as f32));
                }
            }
            if !samples.is_empty() {
                self.engine.pointer_move_unified(&samples, mods);
            }
        }));
    }

    #[wasm_bindgen(js_name = pointerUpUnified)]
    pub fn pointer_up_unified(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .pointer_up_unified(make_sample(x, y, ts_ms, pressure));
    }

    #[wasm_bindgen(js_name = pointerHoverUnified)]
    pub fn pointer_hover_unified(&mut self, screen_x: f64, screen_y: f64, mods: u8) {
        self.engine
            .pointer_hover_unified_mods(Vec2::new(screen_x, screen_y), mods);
    }

    /// Return all visible AI widgets projected into screen coordinates as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails or a panic is contained.
    #[wasm_bindgen(js_name = visibleWidgetsJson)]
    pub fn visible_widgets_json(
        &self,
        viewport_w: f64,
        viewport_h: f64,
    ) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let widgets = self
                .engine
                .visible_widgets(Vec2::new(viewport_w, viewport_h));
            serde_json::to_string(&widgets).map_err(|e| format!("serialize error: {e}"))
        }))
        .unwrap_or_else(|_| Err("internal widget projection panic contained".to_owned()))
        .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Return the currently active widget interaction session as JSON (`VisibleWidget | null`).
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails or a panic is contained.
    #[wasm_bindgen(js_name = activeWidgetSessionJson)]
    pub fn active_widget_session_json(&self) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            serde_json::to_string(&self.engine.active_widget_session())
                .map_err(|e| format!("serialize error: {e}"))
        }))
        .unwrap_or_else(|_| Err("internal widget session panic contained".to_owned()))
        .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Enter `InteractingWidget` mode for `node_id` and return JSON `VisibleWidget | null`.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails or a panic is contained.
    #[wasm_bindgen(js_name = beginWidgetInteraction)]
    pub fn begin_widget_interaction(&mut self, node_id: &str) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let session = self
                .engine
                .begin_widget_interaction(&NodeId(node_id.to_owned()));
            serde_json::to_string(&session).map_err(|e| format!("serialize error: {e}"))
        }))
        .unwrap_or_else(|_| Err("internal widget interaction panic contained".to_owned()))
        .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Hit-test a widget at world coordinates `(world_x, world_y)` and activate it; returns JSON `VisibleWidget | null`.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails or a panic is contained.
    #[wasm_bindgen(js_name = beginWidgetInteractionAt)]
    pub fn begin_widget_interaction_at(
        &mut self,
        world_x: f64,
        world_y: f64,
    ) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            let session = self
                .engine
                .begin_widget_interaction_at(Vec2::new(world_x, world_y));
            serde_json::to_string(&session).map_err(|e| format!("serialize error: {e}"))
        }))
        .unwrap_or_else(|_| Err("internal widget hit-test panic contained".to_owned()))
        .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Exit `InteractingWidget` mode while preserving widget selection.
    #[wasm_bindgen(js_name = endWidgetInteraction)]
    pub fn end_widget_interaction(&mut self) {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            self.engine.end_widget_interaction();
        }));
    }

    /// Create a widget from JSON (`{ bundle_id, title?, html?, state_json?, summary?, bounds? }`); returns `node_id`.
    ///
    /// # Errors
    /// Returns a JS string error if JSON parsing fails, validation rejects it, or a panic is contained.
    #[wasm_bindgen(js_name = createWidgetJson)]
    pub fn create_widget_json(&mut self, spec_json: &str) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| self.create_widget_inner(spec_json)))
            .unwrap_or_else(|_| Err("internal widget create panic contained".to_owned()))
            .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Update widget `state_json` (and optional `summary`) via undoable `Command::UpdateNodes`.
    #[wasm_bindgen(js_name = updateWidgetState)]
    pub fn update_widget_state(
        &mut self,
        node_id: &str,
        state_json: &str,
        summary: Option<String>,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine
                .update_widget_state(&NodeId(node_id.to_owned()), state_json, summary)
        }))
        .unwrap_or(false)
    }

    /// Update passive widget runtime metadata (`snapshot_data_url` / `error_message`) without polluting undo.
    #[wasm_bindgen(js_name = updateWidgetRuntime)]
    pub fn update_widget_runtime(
        &mut self,
        node_id: &str,
        snapshot_data_url: Option<String>,
        error_message: Option<String>,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            self.engine.update_widget_runtime(
                &NodeId(node_id.to_owned()),
                snapshot_data_url,
                error_message,
            )
        }))
        .unwrap_or(false)
    }

    /// Return ink strokes pending background OCR as JSON.
    ///
    /// # Errors
    /// Returns a JS string error if serialization fails or a panic is contained.
    #[wasm_bindgen(js_name = pendingOcrStrokesJson)]
    pub fn pending_ocr_strokes_json(&self) -> Result<String, JsValue> {
        catch_unwind(AssertUnwindSafe(|| {
            serde_json::to_string(&self.engine.pending_ocr_strokes())
                .map_err(|e| format!("serialize error: {e}"))
        }))
        .unwrap_or_else(|_| Err("internal pending OCR panic contained".to_owned()))
        .map_err(|msg| JsValue::from_str(&msg))
    }

    /// Write background handwriting OCR text back onto an ink stroke without polluting undo.
    #[allow(clippy::too_many_arguments, clippy::cast_possible_truncation)]
    #[wasm_bindgen(js_name = applyInkOcr)]
    pub fn apply_ink_ocr(
        &mut self,
        node_id: &str,
        ocr_text: &str,
        confidence: f32,
        lang: Option<String>,
        updated_at_ms: f64,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            let ts = if updated_at_ms.is_finite() {
                updated_at_ms as i64
            } else {
                0
            };
            self.engine.apply_ink_ocr(
                &NodeId(node_id.to_owned()),
                InkOcrResult {
                    ocr_text: ocr_text.to_owned(),
                    confidence,
                    lang,
                    updated_at_ms: ts,
                },
            )
        }))
        .unwrap_or(false)
    }
}

impl WasmCanvas {
    fn create_widget_inner(&mut self, spec_json: &str) -> Result<String, String> {
        let (bounds, spec) =
            parse_widget_create_spec(spec_json, self.last_viewport, self.engine.camera)?;
        self.engine
            .create_widget(bounds, spec)
            .map(|id| id.0)
            .map_err(|rej| format!("rejected: {rej:?}"))
    }
}

fn parse_widget_create_spec(
    spec_json: &str,
    viewport: Vec2,
    camera: Camera,
) -> Result<(Rect, WidgetCreateSpec), String> {
    let val: serde_json::Value =
        serde_json::from_str(spec_json).map_err(|e| format!("invalid widget spec JSON: {e}"))?;
    let bundle_id = val
        .get("bundle_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `bundle_id`".to_owned())?
        .to_owned();
    let title = val
        .get("title")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let html = val
        .get("html")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let summary = val
        .get("summary")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let state_json = match val.get("state_json") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => "{}".to_owned(),
    };
    let bounds = resolve_widget_bounds(&val, viewport, camera)?;
    Ok((
        bounds,
        WidgetCreateSpec {
            bundle_id,
            title,
            html,
            state_json,
            summary,
        },
    ))
}

fn resolve_widget_bounds(
    val: &serde_json::Value,
    viewport: Vec2,
    camera: Camera,
) -> Result<Rect, String> {
    if let Some(b) = val.get("bounds") {
        return serde_json::from_value::<Rect>(b.clone())
            .map_err(|e| format!("invalid widget bounds: {e}"));
    }
    let width = val
        .get("width")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(320.0);
    let height = val
        .get("height")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(220.0);
    if let (Some(x), Some(y)) = (
        val.get("x").and_then(serde_json::Value::as_f64),
        val.get("y").and_then(serde_json::Value::as_f64),
    ) {
        return Ok(Rect::new(x, y, width, height));
    }
    let center = camera.screen_to_world(Vec2::new(viewport.x * 0.5, viewport.y * 0.5));
    Ok(Rect::new(
        center.x - width * 0.5,
        center.y - height * 0.5,
        width,
        height,
    ))
}

#[allow(clippy::cast_possible_truncation)]
fn make_sample(x: f64, y: f64, ts_ms: f64, pressure: f32) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: if ts_ms.is_finite() { ts_ms as i64 } else { 0 },
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_widget_and_ocr_helpers_round_trip_and_contain_errors() {
        let mut wasm = WasmCanvas::new("wasm-test".to_owned());
        let wid = wasm
            .create_widget_inner(
                r#"{"bundle_id":"ai.chart","title":"Sales","state_json":{"q":4},"bounds":{"x":10,"y":20,"width":260,"height":180}}"#,
            )
            .unwrap();
        assert!(wasm.update_widget_state(&wid, r#"{"q":5}"#, Some("updated".to_owned())));
        assert!(!wasm.update_widget_state(&wid, "{bad-json", None));
        assert!(!wasm.update_widget_runtime(&wid, Some("javascript:alert(1)".to_owned()), None));
        assert!(wasm.update_widget_runtime(
            &wid,
            Some("data:image/png;base64,iVBORw0KGgo=".to_owned()),
            None,
        ));
        assert_eq!(
            wasm.engine.visible_widgets(Vec2::new(800.0, 600.0)).len(),
            1
        );
        assert!(
            wasm.engine
                .begin_widget_interaction_at(Vec2::new(40.0, 40.0))
                .is_some()
        );
        wasm.end_widget_interaction();
        assert!(wasm.engine.active_widget_session().is_none());

        // Add ink stroke and write OCR via WasmCanvas::apply_ink_ocr.
        wasm.set_tool_mode("ink");
        wasm.pointer_down(10.0, 10.0, 100.0, 0.6);
        wasm.pointer_move_batch(&[30.0, 15.0, 110.0, 0.7]);
        wasm.pointer_up(50.0, 20.0, 120.0, 0.5);
        let pending = wasm.engine.pending_ocr_strokes();
        assert_eq!(pending.len(), 1);
        assert!(wasm.apply_ink_ocr(
            &pending[0].node_id,
            "Hello OCR",
            0.95,
            Some("en".to_owned()),
            999.0,
        ));
        assert!(wasm.engine.pending_ocr_strokes().is_empty());
    }
}
