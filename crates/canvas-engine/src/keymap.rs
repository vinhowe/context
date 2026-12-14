use crate::action_toast::{ActionToast, InvocationSource};
use crate::actions::{ALL_ACTIONS, ActionEffect, ActionId};
use crate::{CanvasEngine, ToolMode, ToolState};
use canvas_math::Vec2;
use serde::Serialize;

pub const MOD_PRIMARY: u8 = 1;
pub const MOD_SHIFT: u8 = 2;
pub const MOD_ALT: u8 = 4;
/// Hardware stylus / Apple Pencil pointer bit (`pointerType === "pen"` on Web, `.pencil` on iPad).
pub const MOD_STYLUS: u8 = 8;

const SPRING_HOLD_THRESHOLD_MS: i64 = 180;

/// Active spring-loaded tool hold (e.g., holding `E` to erase temporarily, snapping back on release).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpringHold {
    pub code: String,
    pub previous_tool: ToolMode,
    pub down_ms: i64,
}

/// Normalized platform key-down input (shared across Web DOM `KeyboardEvent` and iPad `UIPress`).
#[derive(Debug, Clone)]
pub struct KeyPress<'a> {
    pub key: &'a str,
    pub code: &'a str,
    pub mods: u8,
    pub now_ms: i64,
}

/// Result returned to thin Web/iPad shells after Rust resolves a key-down or key-up event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KeyOutcome {
    pub handled: bool,
    pub effect: &'static str,
    pub action_id: Option<&'static str>,
    pub space_pan: Option<bool>,
    pub prefs_changed: bool,
    pub toast: Option<ActionToast>,
}

impl KeyOutcome {
    const fn ignored() -> Self {
        Self {
            handled: false,
            effect: "ignored",
            action_id: None,
            space_pan: None,
            prefs_changed: false,
            toast: None,
        }
    }
}

fn handle_editing_key_down(
    engine: &mut CanvasEngine,
    press: &KeyPress<'_>,
    viewport: Vec2,
) -> KeyOutcome {
    if matches!(engine.tool, ToolState::InteractingWidget { .. })
        && (press.mods & MOD_PRIMARY) == 0
        && (press.key == "Escape" || press.code == "Escape")
    {
        engine.end_widget_interaction();
        return KeyOutcome {
            handled: true,
            effect: ActionEffect::Handled.as_str(),
            action_id: None,
            space_pan: None,
            prefs_changed: false,
            toast: None,
        };
    }
    if press.mods == 0 && (press.key == "Escape" || press.code == "Escape") {
        let outcome = engine.execute_action_with_source(
            ActionId::EscapeContext,
            viewport,
            InvocationSource::Shortcut,
        );
        return KeyOutcome {
            handled: outcome.handled,
            effect: outcome.effect,
            action_id: Some(ActionId::EscapeContext.key()),
            space_pan: None,
            prefs_changed: outcome.prefs_changed,
            toast: outcome.toast,
        };
    }
    KeyOutcome::ignored()
}

impl CanvasEngine {
    /// Resolve and execute a normalized key-down against context-gated Figma defaults + user overrides.
    pub fn handle_key_down(&mut self, press: &KeyPress<'_>, viewport: Vec2) -> KeyOutcome {
        let has_primary = (press.mods & MOD_PRIMARY) != 0;
        let has_shift = (press.mods & MOD_SHIFT) != 0;
        let has_alt = (press.mods & MOD_ALT) != 0;

        // 1. Command Palette (`Mod+K` or `Mod+/`) and Show/Hide UI (`Mod+\`) work everywhere
        if has_primary && !has_shift && (press.key.eq_ignore_ascii_case("k") || press.key == "/") {
            return KeyOutcome {
                handled: true,
                effect: ActionEffect::OpenPalette.as_str(),
                action_id: Some(ActionId::OpenCommandPalette.key()),
                space_pan: None,
                prefs_changed: false,
                toast: None,
            };
        }
        if has_primary && !has_shift && !has_alt && (press.key == "\\" || press.code == "Backslash")
        {
            return KeyOutcome {
                handled: true,
                effect: ActionEffect::ToggleUi.as_str(),
                action_id: Some(ActionId::ToggleUi.key()),
                space_pan: None,
                prefs_changed: false,
                toast: None,
            };
        }

        if matches!(
            self.tool,
            ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
        ) {
            return handle_editing_key_down(self, press, viewport);
        }

        // 2. Spring-loaded Space pan (hold Space to pan temporarily)
        if !has_primary && (press.code == "Space" || press.key == " ") {
            if !self.space_pan_active {
                self.space_pan_active = true;
                return KeyOutcome {
                    handled: true,
                    effect: "space_pan",
                    action_id: None,
                    space_pan: Some(true),
                    prefs_changed: false,
                    toast: None,
                };
            }
            return KeyOutcome {
                handled: true,
                effect: "handled",
                action_id: None,
                space_pan: None,
                prefs_changed: false,
                toast: None,
            };
        }

        // 3. Resolve user overrides first, then canonical Figma/FigJam bindings
        let Some(action_id) =
            resolve_override(self, press).or_else(|| resolve_default(self, press))
        else {
            return KeyOutcome::ignored();
        };

        // 4. Spring-loaded hold tracking for bare `E` (hold to erase, snap back on release)
        if !self.action_context.read_only
            && action_id == ActionId::ToolEraser
            && !has_primary
            && !has_shift
            && self.tool_mode != ToolMode::Eraser
            && self.spring_hold.is_none()
        {
            self.spring_hold = Some(SpringHold {
                code: press.code.to_owned(),
                previous_tool: self.tool_mode,
                down_ms: press.now_ms,
            });
        }

        let outcome =
            self.execute_action_with_source(action_id, viewport, InvocationSource::Shortcut);
        KeyOutcome {
            handled: outcome.handled,
            effect: outcome.effect,
            action_id: Some(action_id.key()),
            space_pan: None,
            prefs_changed: outcome.prefs_changed,
            toast: outcome.toast,
        }
    }

    /// Handle key-up for spring-loaded holds (`Space` pan release, held `E` snap-back).
    pub fn handle_key_up(&mut self, code: &str, now_ms: i64) -> KeyOutcome {
        if (code == "Space" || code == " ") && self.space_pan_active {
            self.space_pan_active = false;
            return KeyOutcome {
                handled: true,
                effect: "space_pan",
                action_id: None,
                space_pan: Some(false),
                prefs_changed: false,
                toast: None,
            };
        }

        if let Some(hold) = self.spring_hold.take() {
            if hold.code == code {
                if now_ms.saturating_sub(hold.down_ms) >= SPRING_HOLD_THRESHOLD_MS {
                    self.set_tool_mode(hold.previous_tool);
                    return KeyOutcome {
                        handled: true,
                        effect: ActionEffect::Handled.as_str(),
                        action_id: None,
                        space_pan: None,
                        prefs_changed: false,
                        toast: None,
                    };
                }
                return KeyOutcome::ignored();
            }
            self.spring_hold = Some(hold);
        }

        KeyOutcome::ignored()
    }
}

fn resolve_override(engine: &CanvasEngine, press: &KeyPress<'_>) -> Option<ActionId> {
    if engine.prefs.keybind_overrides.is_empty() {
        return None;
    }
    let chord = encode_press_chord(press);
    for (action_key, bound) in &engine.prefs.keybind_overrides {
        if bound.eq_ignore_ascii_case(&chord) {
            return ALL_ACTIONS
                .iter()
                .find(|m| m.key == action_key)
                .map(|m| m.id);
        }
    }
    None
}

fn encode_press_chord(press: &KeyPress<'_>) -> String {
    let mut out = String::new();
    if (press.mods & MOD_PRIMARY) != 0 {
        out.push_str("Mod+");
    }
    if (press.mods & MOD_SHIFT) != 0 {
        out.push_str("Shift+");
    }
    if (press.mods & MOD_ALT) != 0 {
        out.push_str("Alt+");
    }
    out.push_str(&press.key.to_uppercase());
    out
}

fn resolve_default(engine: &CanvasEngine, press: &KeyPress<'_>) -> Option<ActionId> {
    if (press.mods & MOD_ALT) != 0 {
        return None;
    }
    let shift = (press.mods & MOD_SHIFT) != 0;
    if (press.mods & MOD_PRIMARY) != 0 {
        return resolve_primary_key(press.key, shift);
    }
    if shift {
        return resolve_shift_key(press.key);
    }
    resolve_positional_code(engine.tool_mode, press.code)
        .or_else(|| resolve_selection_key(engine, press.key))
        .or_else(|| resolve_single_key(engine.tool_mode, press.key))
}

fn resolve_primary_key(key: &str, shift: bool) -> Option<ActionId> {
    match (key.to_ascii_lowercase().as_str(), shift) {
        ("z", false) => Some(ActionId::Undo),
        ("z", true) | ("y", false) => Some(ActionId::Redo),
        ("a", false) => Some(ActionId::SelectAll),
        ("c", false) => Some(ActionId::CopySelection),
        ("x", false) => Some(ActionId::CutSelection),
        ("v", false) => Some(ActionId::PasteSelection),
        ("d", false) => Some(ActionId::DuplicateSelection),
        ("g", false) => Some(ActionId::GroupSelection),
        ("g", true) => Some(ActionId::UngroupSelection),
        ("l", true) => Some(ActionId::ToggleLock),
        ("]", false) => Some(ActionId::BringForward),
        ("[", false) => Some(ActionId::SendBackward),
        ("0", false) => Some(ActionId::ZoomReset),
        ("=" | "+", _) => Some(ActionId::ZoomIn),
        ("-", _) => Some(ActionId::ZoomOut),
        _ => None,
    }
}

fn resolve_shift_key(key: &str) -> Option<ActionId> {
    match key {
        "Tab" => Some(ActionId::SelectPrevSibling),
        "ArrowLeft" => Some(ActionId::NudgeLeftFast),
        "ArrowRight" => Some(ActionId::NudgeRightFast),
        "ArrowUp" => Some(ActionId::NudgeUpFast),
        "ArrowDown" => Some(ActionId::NudgeDownFast),
        "e" | "E" => Some(ActionId::ToggleEraserMode),
        "c" | "C" => Some(ActionId::ToggleCommentsVisibility),
        "p" | "P" => Some(ActionId::ToolHighlighter),
        "s" | "S" => Some(ActionId::ToolSection),
        "0" | ")" => Some(ActionId::ZoomReset),
        "1" | "!" => Some(ActionId::ZoomFit),
        "2" | "@" => Some(ActionId::ZoomSelection),
        _ => None,
    }
}

const fn resolve_positional_code(mode: ToolMode, code: &str) -> Option<ActionId> {
    let sized = matches!(
        mode,
        ToolMode::Ink | ToolMode::Highlighter | ToolMode::Eraser
    );
    match code.as_bytes() {
        b"Digit1" => preset_for_tool(mode, 0),
        b"Digit2" => preset_for_tool(mode, 1),
        b"Digit3" => preset_for_tool(mode, 2),
        b"BracketLeft" if sized => Some(ActionId::ToolSizeDecrease),
        b"BracketRight" if sized => Some(ActionId::ToolSizeIncrease),
        _ => None,
    }
}

fn resolve_selection_key(engine: &CanvasEngine, key: &str) -> Option<ActionId> {
    match key {
        "Escape" => return Some(ActionId::EscapeContext),
        "Tab" => return Some(ActionId::SelectNextSibling),
        _ => {}
    }
    if engine.selection.is_empty() {
        if engine.action_context.read_only && matches!(key, "Delete" | "Backspace") {
            return Some(ActionId::DeleteSelection);
        }
        return None;
    }
    match key {
        "Delete" | "Backspace" => Some(ActionId::DeleteSelection),
        "Enter" if engine.selection.len() == 1 => Some(ActionId::EnterSelection),
        "ArrowLeft" => Some(ActionId::NudgeLeft),
        "ArrowRight" => Some(ActionId::NudgeRight),
        "ArrowUp" => Some(ActionId::NudgeUp),
        "ArrowDown" => Some(ActionId::NudgeDown),
        _ => None,
    }
}

fn resolve_single_key(mode: ToolMode, key: &str) -> Option<ActionId> {
    let sized = matches!(
        mode,
        ToolMode::Ink | ToolMode::Highlighter | ToolMode::Eraser
    );
    match key.to_ascii_lowercase().as_str() {
        "v" => Some(ActionId::ToolSelect),
        "h" => Some(ActionId::ToolHand),
        "t" => Some(ActionId::ToolText),
        "p" => Some(ActionId::ToolInk),
        "e" => Some(ActionId::ToolEraser),
        "l" => Some(ActionId::ToolLasso),
        "a" | "x" => Some(ActionId::ToolConnector),
        "c" => Some(ActionId::ToolComment),
        "s" => Some(ActionId::ToolCard),
        "=" | "+" => Some(ActionId::ZoomIn),
        "-" => Some(ActionId::ZoomOut),
        "[" if sized => Some(ActionId::ToolSizeDecrease),
        "]" if sized => Some(ActionId::ToolSizeIncrease),
        "1" => preset_for_tool(mode, 0),
        "2" => preset_for_tool(mode, 1),
        "3" => preset_for_tool(mode, 2),
        _ => None,
    }
}

const fn preset_for_tool(mode: ToolMode, slot: u8) -> Option<ActionId> {
    match mode {
        ToolMode::Ink | ToolMode::Highlighter => Some(ActionId::SelectPenPreset(slot)),
        ToolMode::Eraser => Some(ActionId::SelectEraserPreset(slot)),
        ToolMode::Select
        | ToolMode::Hand
        | ToolMode::Text
        | ToolMode::Card
        | ToolMode::Lasso
        | ToolMode::Section
        | ToolMode::Connector
        | ToolMode::Comment => None,
    }
}
