use crate::actions::{ALL_ACTIONS, ActionEffect, ActionId, run_action};
use crate::{CanvasEngine, ToolMode, ToolState};
use canvas_math::Vec2;
use serde::Serialize;

pub const MOD_PRIMARY: u8 = 1;
pub const MOD_SHIFT: u8 = 2;
pub const MOD_ALT: u8 = 4;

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
}

impl KeyOutcome {
    const fn ignored() -> Self {
        Self {
            handled: false,
            effect: "ignored",
            action_id: None,
            space_pan: None,
        }
    }
}

/// Resolve and execute a normalized key-down against context-gated Figma defaults + user overrides.
pub fn handle_key_down(
    engine: &mut CanvasEngine,
    press: &KeyPress<'_>,
    viewport: Vec2,
) -> KeyOutcome {
    let editing = matches!(
        engine.tool,
        ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
    );
    let has_primary = (press.mods & MOD_PRIMARY) != 0;
    let has_shift = (press.mods & MOD_SHIFT) != 0;

    // 1. Command Palette works everywhere (`Mod+K` or `Mod+/`)
    if has_primary && !has_shift && (press.key.eq_ignore_ascii_case("k") || press.key == "/") {
        return KeyOutcome {
            handled: true,
            effect: ActionEffect::OpenPalette.as_str(),
            action_id: Some(ActionId::OpenCommandPalette.key()),
            space_pan: None,
        };
    }

    if editing && !has_primary {
        return KeyOutcome::ignored();
    }

    // 2. Spring-loaded Space pan (hold Space to pan temporarily)
    if !has_primary && (press.code == "Space" || press.key == " ") {
        if !engine.space_pan_active {
            engine.space_pan_active = true;
            return KeyOutcome {
                handled: true,
                effect: "space_pan",
                action_id: None,
                space_pan: Some(true),
            };
        }
        return KeyOutcome {
            handled: true,
            effect: "handled",
            action_id: None,
            space_pan: None,
        };
    }

    // 3. Resolve user overrides first, then canonical Figma/FigJam bindings
    let Some(action_id) =
        resolve_override(engine, press).or_else(|| resolve_default(engine, press))
    else {
        return KeyOutcome::ignored();
    };

    // 4. Spring-loaded hold tracking for bare `E` (hold to erase, snap back on release)
    if action_id == ActionId::ToolEraser
        && !has_primary
        && !has_shift
        && engine.tool_mode != ToolMode::Eraser
        && engine.spring_hold.is_none()
    {
        engine.spring_hold = Some(SpringHold {
            code: press.code.to_owned(),
            previous_tool: engine.tool_mode,
            down_ms: press.now_ms,
        });
    }

    let effect = run_action(engine, action_id, viewport);
    KeyOutcome {
        handled: effect != ActionEffect::Ignored,
        effect: effect.as_str(),
        action_id: Some(action_id.key()),
        space_pan: None,
    }
}

/// Handle key-up for spring-loaded holds (`Space` pan release, held `E` snap-back).
pub fn handle_key_up(engine: &mut CanvasEngine, code: &str, now_ms: i64) -> KeyOutcome {
    if (code == "Space" || code == " ") && engine.space_pan_active {
        engine.space_pan_active = false;
        return KeyOutcome {
            handled: true,
            effect: "space_pan",
            action_id: None,
            space_pan: Some(false),
        };
    }

    if let Some(hold) = engine.spring_hold.take() {
        if hold.code == code {
            if now_ms.saturating_sub(hold.down_ms) >= SPRING_HOLD_THRESHOLD_MS {
                engine.set_tool_mode(hold.previous_tool);
                return KeyOutcome {
                    handled: true,
                    effect: ActionEffect::Handled.as_str(),
                    action_id: None,
                    space_pan: None,
                };
            }
            return KeyOutcome::ignored();
        }
        engine.spring_hold = Some(hold);
    }

    KeyOutcome::ignored()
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
    let primary = (press.mods & MOD_PRIMARY) != 0;
    let shift = (press.mods & MOD_SHIFT) != 0;
    let alt = (press.mods & MOD_ALT) != 0;
    if alt {
        return None;
    }

    if primary {
        return match (press.key.to_ascii_lowercase().as_str(), shift) {
            ("z", false) => Some(ActionId::Undo),
            ("z", true) | ("y", false) => Some(ActionId::Redo),
            ("0", false) => Some(ActionId::ZoomReset),
            ("=" | "+", _) => Some(ActionId::ZoomIn),
            ("-", _) => Some(ActionId::ZoomOut),
            _ => None,
        };
    }

    if shift {
        return match press.key.to_ascii_lowercase().as_str() {
            "e" => Some(ActionId::ToggleEraserMode),
            "0" | ")" => Some(ActionId::ZoomReset),
            _ => None,
        };
    }

    // Positional physical keys (`1..3`, `[`, `]`) context-gated by active tool mode
    match press.code {
        "Digit1" => return preset_for_tool(engine.tool_mode, 0),
        "Digit2" => return preset_for_tool(engine.tool_mode, 1),
        "Digit3" => return preset_for_tool(engine.tool_mode, 2),
        "BracketLeft" if matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Eraser) => {
            return Some(ActionId::ToolSizeDecrease);
        }
        "BracketRight" if matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Eraser) => {
            return Some(ActionId::ToolSizeIncrease);
        }
        _ => {}
    }

    // Layout-aware single-letter Figma/FigJam bindings
    match press.key.to_ascii_lowercase().as_str() {
        "v" | "h" => Some(ActionId::ToolSelect),
        "p" => Some(ActionId::ToolInk),
        "e" => Some(ActionId::ToolEraser),
        "s" => Some(ActionId::CreateCard),
        "=" | "+" => Some(ActionId::ZoomIn),
        "-" => Some(ActionId::ZoomOut),
        "[" if matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Eraser) => {
            Some(ActionId::ToolSizeDecrease)
        }
        "]" if matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Eraser) => {
            Some(ActionId::ToolSizeIncrease)
        }
        "1" => preset_for_tool(engine.tool_mode, 0),
        "2" => preset_for_tool(engine.tool_mode, 1),
        "3" => preset_for_tool(engine.tool_mode, 2),
        _ => None,
    }
}

const fn preset_for_tool(mode: ToolMode, slot: u8) -> Option<ActionId> {
    match mode {
        ToolMode::Ink => Some(ActionId::SelectPenPreset(slot)),
        ToolMode::Eraser => Some(ActionId::SelectEraserPreset(slot)),
        ToolMode::Select => None,
    }
}
