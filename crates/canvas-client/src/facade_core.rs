//! Core tool, preset, camera, pointer, undo, action, and keymap methods on `CanvasClientCore`.

use crate::{CanvasClientCore, decode_packed_samples, make_sample, sanitize_oklch};
use canvas_engine::{
    ActionId, InputModality, InvocationSource, KeyPress, SelectionHandleHit, ToolMode,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, EraserMode, InputEvent};

impl CanvasClientCore {
    pub fn set_tool_mode_u8(&mut self, mode: u8) {
        self.engine.set_tool_mode(ToolMode::from_u8(mode));
    }

    pub fn set_tool_mode_str(&mut self, mode: &str) {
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

    #[must_use]
    pub fn tool_mode_str(&self) -> String {
        self.engine.tool_mode.as_str().to_owned()
    }

    pub fn set_primary_input_coarse(&mut self, coarse: bool) {
        self.engine.set_input_modality(if coarse {
            InputModality::Coarse
        } else {
            InputModality::Fine
        });
    }

    pub fn set_theme_dark(&mut self, is_dark: bool) {
        self.engine.set_theme_dark(is_dark);
    }

    pub fn register_font(&mut self, key: String, bytes: Vec<u8>) -> bool {
        self.engine.register_font(key, bytes)
    }

    #[must_use]
    pub const fn needs_redraw(&self) -> bool {
        self.engine.needs_redraw()
    }

    pub fn take_needs_redraw(&mut self) -> bool {
        self.engine.take_needs_redraw()
    }

    pub fn toggle_eraser_u8(&mut self) -> u8 {
        self.engine.toggle_eraser().to_u8()
    }

    pub fn toggle_eraser_str(&mut self) -> String {
        let _ = self.engine.toggle_eraser();
        self.tool_mode_str()
    }

    pub fn toggle_previous_tool_u8(&mut self) -> u8 {
        self.engine.toggle_previous_tool().to_u8()
    }

    pub fn toggle_previous_tool_str(&mut self) -> String {
        let _ = self.engine.toggle_previous_tool();
        self.tool_mode_str()
    }

    pub fn select_pen_preset(&mut self, index: u8) {
        self.engine.prefs.select_pen_preset(index);
    }

    pub fn set_pen_preset_width(&mut self, index: u8, width: f32) {
        self.engine.prefs.set_pen_preset_width(index, width);
    }

    pub fn select_eraser_preset(&mut self, index: u8) {
        self.engine.prefs.select_eraser_preset(index);
    }

    pub fn set_eraser_preset_radius(&mut self, index: u8, radius: f32) {
        self.engine.prefs.set_eraser_preset_radius(index, radius);
    }

    pub fn set_eraser_mode_u8(&mut self, mode: u8) {
        self.engine.prefs.eraser_mode = EraserMode::from_u8(mode);
    }

    pub fn set_eraser_mode_str(&mut self, mode: &str) {
        self.engine.prefs.eraser_mode = if mode == "whole_stroke" {
            EraserMode::WholeStroke
        } else {
            EraserMode::VectorSplit
        };
    }

    pub fn select_color(&mut self, index: usize) {
        self.engine.prefs.select_color(index);
    }

    pub fn add_color_oklch(&mut self, l: f32, c: f32, h: f32) -> usize {
        let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
            return self.engine.prefs.active_color_index;
        };
        self.engine.prefs.add_color(clean)
    }

    pub const fn set_vim_mode(&mut self, enabled: bool) {
        self.engine.prefs.vim_mode = enabled;
    }

    pub fn pan(&mut self, dx: f64, dy: f64) {
        self.engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(dx, dy),
        });
    }

    pub fn zoom(&mut self, anchor_x: f64, anchor_y: f64, factor: f64) {
        self.engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(anchor_x, anchor_y),
            factor,
        });
    }

    pub fn reset_camera(&mut self) {
        self.engine.reset_camera();
    }

    pub fn pointer_down(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .handle_input(&InputEvent::PointerDown(make_sample(x, y, ts_ms, pressure)));
    }

    pub fn pointer_move_batch(&mut self, packed: &[f64]) {
        let samples = decode_packed_samples(packed);
        if !samples.is_empty() {
            self.engine.handle_input(&InputEvent::PointerMove(samples));
        }
    }

    pub fn pointer_up(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .handle_input(&InputEvent::PointerUp(make_sample(x, y, ts_ms, pressure)));
    }

    pub fn pointer_cancel(&mut self) {
        self.engine.handle_input(&InputEvent::PointerCancel);
    }

    pub fn pointer_down_unified(
        &mut self,
        pos: (f64, f64),
        ts_ms: f64,
        pressure: f32,
        mods_and_pan: (u8, bool),
    ) {
        let (x, y) = pos;
        let (mods, force_pan) = mods_and_pan;
        self.engine
            .pointer_down_unified(make_sample(x, y, ts_ms, pressure), mods, force_pan);
    }

    pub fn pointer_move_unified_batch(&mut self, packed: &[f64], mods: u8) {
        let samples = decode_packed_samples(packed);
        if !samples.is_empty() {
            self.engine.pointer_move_unified(&samples, mods);
        }
    }

    pub fn pointer_up_unified(&mut self, x: f64, y: f64, ts_ms: f64, pressure: f32) {
        self.engine
            .pointer_up_unified(make_sample(x, y, ts_ms, pressure));
    }

    pub fn pointer_hover_unified(&mut self, screen_x: f64, screen_y: f64, mods: u8) {
        self.engine
            .pointer_hover_unified_mods(Vec2::new(screen_x, screen_y), mods);
    }

    pub fn clear_hover(&mut self) {
        self.engine.clear_hover();
    }

    /// Create a staggered centered card (selects & enters Focus-Swap edit mode); returns `Ok(id)` or `Err`.
    ///
    /// # Errors
    /// Returns a formatted rejection error if the card cannot be created (e.g. read-only mode).
    pub fn create_card_centered_with_label(
        &mut self,
        viewport_w: f64,
        viewport_h: f64,
        label: &str,
    ) -> Result<String, String> {
        let count = self.engine.doc().nodes.len();
        let stagger = f64::from(u32::try_from(count % 5).unwrap_or(0)) * 24.0;
        let center = self
            .engine
            .camera
            .screen_to_world(Vec2::new(viewport_w * 0.5, viewport_h * 0.5));
        let bounds = Rect::new(
            center.x - 150.0 + stagger,
            center.y - 75.0 + stagger,
            300.0,
            150.0,
        );
        self.engine
            .create_card(bounds, label)
            .map(|id| {
                self.engine.selection.clear();
                self.engine.selection.insert(id.clone());
                let _ = self.engine.begin_editing_node(&id);
                id.0
            })
            .map_err(|rej| format!("create_card rejected: {rej:?}"))
    }

    pub fn undo(&mut self) -> bool {
        self.engine.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.engine.redo()
    }

    /// Parse and dispatch a JSON-encoded `Command`.
    ///
    /// # Errors
    /// Returns a descriptive error string when JSON is invalid or the command is rejected.
    pub fn dispatch_json(&mut self, command_json: &str) -> Result<(), String> {
        let cmd: Command =
            serde_json::from_str(command_json).map_err(|e| format!("invalid command JSON: {e}"))?;
        self.engine
            .dispatch(&cmd)
            .map_err(|rej| format!("command rejected: {rej:?}"))
    }

    #[must_use]
    pub fn search_actions_json(&self, query: &str, is_apple: bool) -> String {
        serde_json::to_string(&self.engine.search_actions(query, is_apple))
            .unwrap_or_else(|_| "[]".to_owned())
    }

    pub fn run_action_u8(&mut self, action_id: &str, viewport_w: f64, viewport_h: f64) -> u8 {
        let Some(id) = ActionId::from_key(action_id) else {
            return 0;
        };
        self.engine
            .run_action(id, Vec2::new(viewport_w, viewport_h))
            .to_u8()
    }

    pub fn run_action_str(&mut self, action_id: &str, viewport_w: f64, viewport_h: f64) -> String {
        let Some(id) = ActionId::from_key(action_id) else {
            return "ignored".to_owned();
        };
        self.engine
            .run_action(id, Vec2::new(viewport_w, viewport_h))
            .as_str()
            .to_owned()
    }

    pub fn run_action_with_source_u8_json(
        &mut self,
        action_id: &str,
        source: u8,
        viewport_w: f64,
        viewport_h: f64,
    ) -> String {
        const FALLBACK: &str =
            r#"{"effect":"ignored","handled":false,"prefs_changed":false,"toast":null}"#;
        let Some(id) = ActionId::from_key(action_id) else {
            return FALLBACK.to_owned();
        };
        let out = self.engine.execute_action_with_source(
            id,
            Vec2::new(viewport_w, viewport_h),
            InvocationSource::from_u8(source),
        );
        serde_json::to_string(&out).unwrap_or_else(|_| FALLBACK.to_owned())
    }

    pub fn run_action_with_source_str_json(
        &mut self,
        action_id: &str,
        source: &str,
        viewport_w: f64,
        viewport_h: f64,
    ) -> String {
        const FALLBACK: &str =
            r#"{"effect":"ignored","handled":false,"prefs_changed":false,"toast":null}"#;
        let Some(id) = ActionId::from_key(action_id) else {
            return FALLBACK.to_owned();
        };
        let out = self.engine.execute_action_with_source(
            id,
            Vec2::new(viewport_w, viewport_h),
            InvocationSource::parse(source),
        );
        serde_json::to_string(&out).unwrap_or_else(|_| FALLBACK.to_owned())
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "finite ms timestamp fits i64"
    )]
    pub fn handle_key_down_json(
        &mut self,
        key_and_code: (&str, &str),
        mods: u8,
        now_ms: f64,
        viewport: Vec2,
    ) -> String {
        const FALLBACK: &str = r#"{"handled":false,"effect":"ignored","action_id":null,"space_pan":null,"prefs_changed":false,"toast":null}"#;
        let (key, code) = key_and_code;
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        let out = self.engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms: ts,
            },
            viewport,
        );
        serde_json::to_string(&out).unwrap_or_else(|_| FALLBACK.to_owned())
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "finite ms timestamp fits i64"
    )]
    pub fn handle_key_down_u8(
        &mut self,
        key_and_code: (&str, &str),
        mods: u8,
        now_ms: f64,
        viewport: Vec2,
    ) -> u8 {
        let (key, code) = key_and_code;
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        let out = self.engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms: ts,
            },
            viewport,
        );
        if out.space_pan == Some(true) {
            return 4;
        }
        match out.effect {
            "handled" => 1,
            "open_palette" => 2,
            "export_trace" => 3,
            "edit_connector_label" => 6,
            "toggle_ui" => 7,
            _ => 0,
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "finite ms timestamp fits i64"
    )]
    pub fn handle_key_up_u8(&mut self, code: &str, now_ms: f64) -> u8 {
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        let out = self.engine.handle_key_up(code, ts);
        if out.space_pan == Some(false) {
            return 5;
        }
        u8::from(out.handled)
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "finite ms timestamp fits i64"
    )]
    pub fn handle_key_up_json(&mut self, code: &str, now_ms: f64) -> String {
        let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
        serde_json::to_string(&self.engine.handle_key_up(code, ts))
            .unwrap_or_else(|_| r#"{"handled":false}"#.to_owned())
    }

    pub const fn set_read_only(&mut self, read_only: bool) {
        self.engine.set_read_only(read_only);
    }

    #[must_use]
    pub const fn is_read_only(&self) -> bool {
        self.engine.is_read_only()
    }

    #[must_use]
    pub fn hit_test_selection_handle_u8(&self, screen_x: f64, screen_y: f64) -> u8 {
        self.engine
            .hit_test_selection_handle(Vec2::new(screen_x, screen_y))
            .map_or(0, SelectionHandleHit::to_u8)
    }

    #[must_use]
    pub fn hit_test_selection_handle_str(&self, screen_x: f64, screen_y: f64) -> Option<String> {
        self.engine
            .hit_test_selection_handle(Vec2::new(screen_x, screen_y))
            .map(|hit| SelectionHandleHit::as_str(hit).to_owned())
    }

    pub fn resolve_double_click_at_json(&mut self, screen_x: f64, screen_y: f64) -> String {
        serde_json::to_string(
            &self
                .engine
                .resolve_double_click_at(Vec2::new(screen_x, screen_y)),
        )
        .unwrap_or_else(|_| r#"{"kind":"none"}"#.to_owned())
    }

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
}
