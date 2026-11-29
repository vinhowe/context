use crate::hierarchy::{
    can_group_selection, can_ungroup_selection, group_selection, ungroup_selection,
};
use crate::select::{delete_selection, duplicate_selection, nudge_selection, reorder_selection};
use crate::selection_style::{
    PropertyState, aggregate_text_style, cycle_selection_connector_caps, selected_style_target_ids,
    toggle_selected_chrome,
};
use crate::{CanvasEngine, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::EraserMode;
use serde::Serialize;

/// Canonical, exhaustive enum of user-invocable canvas actions (single source of truth
/// driving toolbars, context menus, keybinds, Command Palette, and iPad `UIKeyCommand` HUD).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ActionId {
    ToolSelect,
    ToolHand,
    ToolText,
    ToolInk,
    ToolEraser,
    ToolLasso,
    ToolSection,
    ToolConnector,
    ToggleEraserMode,
    SetEraserModePixel,
    SetEraserModeStroke,
    SelectPenPreset(u8),
    SelectEraserPreset(u8),
    ToolSizeDecrease,
    ToolSizeIncrease,
    CreateCard,
    SelectAll,
    ClearSelection,
    DeleteSelection,
    DuplicateSelection,
    GroupSelection,
    UngroupSelection,
    CycleConnectorCaps,
    NudgeLeft,
    NudgeRight,
    NudgeUp,
    NudgeDown,
    NudgeLeftFast,
    NudgeRightFast,
    NudgeUpFast,
    NudgeDownFast,
    BringForward,
    SendBackward,
    ToggleCardChrome,
    EditSelectedCard,
    Undo,
    Redo,
    ZoomReset,
    ZoomIn,
    ZoomOut,
    ToggleVimMode,
    OpenCommandPalette,
    ExportFlightTrace,
}

/// Outcome of executing an action through the unified choke point.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionEffect {
    Ignored,
    Handled,
    OpenPalette,
    ExportTrace,
}

impl ActionEffect {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Ignored => 0,
            Self::Handled => 1,
            Self::OpenPalette => 2,
            Self::ExportTrace => 3,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ignored => "ignored",
            Self::Handled => "handled",
            Self::OpenPalette => "open_palette",
            Self::ExportTrace => "export_trace",
        }
    }
}

/// Availability of an action in the current `CanvasEngine` context.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionAvailability {
    Enabled,
    Disabled(&'static str),
    Hidden,
}

/// Semantic indicator kind for stateful Command Palette actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionCheckKind {
    /// Independent boolean toggle (renders as an inline checkbox).
    Checkbox,
    /// Mutually exclusive 1-of-N mode (renders as an active-only borderless checkmark).
    Radio,
}

/// Live state for stateful Command Palette actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ActionCheckState {
    pub kind: ActionCheckKind,
    pub checked: bool,
    #[serde(default)]
    pub mixed: bool,
}

/// Serializable descriptor returned to Web & iPad Command Palette / `UIKeyCommand` projectors.
#[derive(Debug, Clone, Serialize)]
pub struct ActionDescriptor {
    pub id: String,
    pub copy_id: String,
    pub fallback_title: String,
    pub category: String,
    pub shortcut: Option<String>,
    pub enabled: bool,
    pub disabled_reason_copy_id: Option<String>,
    /// Live state for stateful Command Palette items (`None` for one-shot commands & cycles).
    pub check: Option<ActionCheckState>,
    /// For modifier-chord actions: single-char key for iPadOS `UIKeyCommand`.
    pub ui_key_input: Option<String>,
    /// Bitmask for `UIKeyCommand`: `1 = Mod(⌘)`, `2 = Shift`, `4 = Alt`.
    pub ui_key_mods: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct ActionMeta {
    pub id: ActionId,
    pub key: &'static str,
    pub copy_id: &'static str,
    pub fallback_title: &'static str,
    pub category: &'static str,
    pub keywords: &'static [&'static str],
    pub default_chord: Option<&'static str>,
    pub ui_key_input: Option<&'static str>,
    pub ui_key_mods: u8,
}

pub const ALL_ACTIONS: &[ActionMeta] = &[
    ActionMeta {
        id: ActionId::ToolSelect,
        key: "tool.select",
        copy_id: "action.tool_select",
        fallback_title: "Select Tool",
        category: "Tools",
        keywords: &["select", "pointer", "move", "cursor", "resize"],
        default_chord: Some("V"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolHand,
        key: "tool.hand",
        copy_id: "action.tool_hand",
        fallback_title: "Hand / Pan Tool",
        category: "Tools",
        keywords: &["hand", "pan", "grab", "scroll"],
        default_chord: Some("H"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolText,
        key: "tool.text",
        copy_id: "action.tool_text",
        fallback_title: "Loose Text Tool",
        category: "Tools",
        keywords: &["text", "type", "label", "loose", "typography"],
        default_chord: Some("T"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolInk,
        key: "tool.ink",
        copy_id: "action.tool_ink",
        fallback_title: "Ink Pen Tool",
        category: "Tools",
        keywords: &["pen", "draw", "pencil", "marker", "sketch", "write"],
        default_chord: Some("P"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolEraser,
        key: "tool.eraser",
        copy_id: "action.tool_eraser",
        fallback_title: "Eraser Tool",
        category: "Tools",
        keywords: &["erase", "rub", "delete", "clear", "remove"],
        default_chord: Some("E"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolLasso,
        key: "tool.lasso",
        copy_id: "action.tool_lasso",
        fallback_title: "Lasso Select Tool",
        category: "Tools",
        keywords: &["lasso", "freehand", "loop", "select", "circle"],
        default_chord: Some("L"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolSection,
        key: "tool.section",
        copy_id: "action.tool_section",
        fallback_title: "Section Tool",
        category: "Tools",
        keywords: &["section", "frame", "region", "container", "figjam"],
        default_chord: Some("Shift+S"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolConnector,
        key: "tool.connector",
        copy_id: "action.tool_connector",
        fallback_title: "Elbow Connector Tool",
        category: "Tools",
        keywords: &["connector", "arrow", "elbow", "line", "link", "edge"],
        default_chord: Some("A"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToggleEraserMode,
        key: "eraser.toggle_mode",
        copy_id: "action.toggle_eraser_mode",
        fallback_title: "Switch Eraser Mode",
        category: "Eraser",
        keywords: &[
            "toggle", "switch", "eraser", "pixel", "vector", "split", "whole", "object", "stroke",
        ],
        default_chord: Some("Shift+E"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SetEraserModePixel,
        key: "eraser.mode_pixel",
        copy_id: "action.eraser_pixel",
        fallback_title: "Pixel eraser",
        category: "Eraser",
        keywords: &[
            "eraser",
            "vector",
            "split",
            "precision",
            "partial",
            "pixel",
            "mode",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SetEraserModeStroke,
        key: "eraser.mode_stroke",
        copy_id: "action.eraser_stroke",
        fallback_title: "Stroke eraser",
        category: "Eraser",
        keywords: &[
            "eraser",
            "whole",
            "object",
            "continuous",
            "stroke",
            "full",
            "mode",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectPenPreset(0),
        key: "pen.preset_1",
        copy_id: "action.pen_preset_1",
        fallback_title: "Pen Size Preset 1",
        category: "Ink",
        keywords: &["fine", "thin", "small", "width", "size", "1"],
        default_chord: Some("1"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectPenPreset(1),
        key: "pen.preset_2",
        copy_id: "action.pen_preset_2",
        fallback_title: "Pen Size Preset 2",
        category: "Ink",
        keywords: &["medium", "normal", "width", "size", "2"],
        default_chord: Some("2"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectPenPreset(2),
        key: "pen.preset_3",
        copy_id: "action.pen_preset_3",
        fallback_title: "Pen Size Preset 3",
        category: "Ink",
        keywords: &["thick", "bold", "large", "width", "size", "3"],
        default_chord: Some("3"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectEraserPreset(0),
        key: "eraser.preset_1",
        copy_id: "action.eraser_preset_1",
        fallback_title: "Eraser Radius Preset 1",
        category: "Eraser",
        keywords: &["small", "fine", "radius", "size", "1"],
        default_chord: Some("1"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectEraserPreset(1),
        key: "eraser.preset_2",
        copy_id: "action.eraser_preset_2",
        fallback_title: "Eraser Radius Preset 2",
        category: "Eraser",
        keywords: &["medium", "radius", "size", "2"],
        default_chord: Some("2"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectEraserPreset(2),
        key: "eraser.preset_3",
        copy_id: "action.eraser_preset_3",
        fallback_title: "Eraser Radius Preset 3",
        category: "Eraser",
        keywords: &["large", "big", "radius", "size", "3"],
        default_chord: Some("3"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolSizeDecrease,
        key: "tool.size_decrease",
        copy_id: "action.tool_size_decrease",
        fallback_title: "Decrease Pen / Eraser Size",
        category: "Tools",
        keywords: &["smaller", "thinner", "shrink", "width", "radius", "bracket"],
        default_chord: Some("["),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::ToolSizeIncrease,
        key: "tool.size_increase",
        copy_id: "action.tool_size_increase",
        fallback_title: "Increase Pen / Eraser Size",
        category: "Tools",
        keywords: &[
            "larger", "thicker", "bigger", "grow", "width", "radius", "bracket",
        ],
        default_chord: Some("]"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::CreateCard,
        key: "board.create_card",
        copy_id: "action.create_card",
        fallback_title: "New Card",
        category: "Board",
        keywords: &["sticky", "note", "card", "add", "create", "box"],
        default_chord: Some("S"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::SelectAll,
        key: "edit.select_all",
        copy_id: "action.select_all",
        fallback_title: "Select All",
        category: "Edit",
        keywords: &["all", "select", "every"],
        default_chord: Some("Mod+A"),
        ui_key_input: Some("a"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ClearSelection,
        key: "edit.clear_selection",
        copy_id: "action.clear_selection",
        fallback_title: "Clear Selection",
        category: "Edit",
        keywords: &["deselect", "clear", "none", "escape"],
        default_chord: Some("Escape"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::DeleteSelection,
        key: "edit.delete_selection",
        copy_id: "action.delete_selection",
        fallback_title: "Delete Selected",
        category: "Edit",
        keywords: &["delete", "remove", "trash", "backspace"],
        default_chord: Some("Backspace"),
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::DuplicateSelection,
        key: "edit.duplicate_selection",
        copy_id: "action.duplicate_selection",
        fallback_title: "Duplicate Selected",
        category: "Edit",
        keywords: &["duplicate", "clone", "copy"],
        default_chord: Some("Mod+D"),
        ui_key_input: Some("d"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::GroupSelection,
        key: "arrange.group",
        copy_id: "action.group_selection",
        fallback_title: "Group Selection",
        category: "Arrange",
        keywords: &["group", "combine", "bundle", "nest"],
        default_chord: Some("Mod+G"),
        ui_key_input: Some("g"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::UngroupSelection,
        key: "arrange.ungroup",
        copy_id: "action.ungroup_selection",
        fallback_title: "Ungroup Selection",
        category: "Arrange",
        keywords: &["ungroup", "split", "dissolve", "unparent"],
        default_chord: Some("Mod+Shift+G"),
        ui_key_input: Some("g"),
        ui_key_mods: 3,
    },
    ActionMeta {
        id: ActionId::CycleConnectorCaps,
        key: "connector.cycle_caps",
        copy_id: "action.cycle_connector_caps",
        fallback_title: "Cycle Connector Arrows",
        category: "Arrange",
        keywords: &[
            "cycle",
            "toggle",
            "arrow",
            "arrowhead",
            "connector",
            "cap",
            "direction",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::BringForward,
        key: "arrange.bring_forward",
        copy_id: "action.bring_forward",
        fallback_title: "Bring to Front",
        category: "Arrange",
        keywords: &["front", "forward", "top", "layer", "z"],
        default_chord: Some("Mod+]"),
        ui_key_input: Some("]"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::SendBackward,
        key: "arrange.send_backward",
        copy_id: "action.send_backward",
        fallback_title: "Send to Back",
        category: "Arrange",
        keywords: &["back", "backward", "bottom", "layer", "z"],
        default_chord: Some("Mod+["),
        ui_key_input: Some("["),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ToggleCardChrome,
        key: "editor.toggle_card_chrome",
        copy_id: "action.toggle_card_chrome",
        fallback_title: "Card frame",
        category: "Editor",
        keywords: &[
            "toggle",
            "card",
            "border",
            "frame",
            "chrome",
            "loose",
            "text",
            "borderless",
            "convert",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::Undo,
        key: "edit.undo",
        copy_id: "action.undo",
        fallback_title: "Undo",
        category: "Edit",
        keywords: &["revert", "back", "history"],
        default_chord: Some("Mod+Z"),
        ui_key_input: Some("z"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::Redo,
        key: "edit.redo",
        copy_id: "action.redo",
        fallback_title: "Redo",
        category: "Edit",
        keywords: &["forward", "history", "repeat"],
        default_chord: Some("Mod+Shift+Z"),
        ui_key_input: Some("z"),
        ui_key_mods: 3,
    },
    ActionMeta {
        id: ActionId::ZoomReset,
        key: "view.zoom_reset",
        copy_id: "action.zoom_reset",
        fallback_title: "Zoom to 100%",
        category: "View",
        keywords: &["reset", "actual", "100%", "camera", "origin"],
        default_chord: Some("Mod+0"),
        ui_key_input: Some("0"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ZoomIn,
        key: "view.zoom_in",
        copy_id: "action.zoom_in",
        fallback_title: "Zoom In",
        category: "View",
        keywords: &["magnify", "closer", "plus", "bigger"],
        default_chord: Some("Mod+="),
        ui_key_input: Some("="),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ZoomOut,
        key: "view.zoom_out",
        copy_id: "action.zoom_out",
        fallback_title: "Zoom Out",
        category: "View",
        keywords: &["farther", "minus", "smaller"],
        default_chord: Some("Mod+-"),
        ui_key_input: Some("-"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ToggleVimMode,
        key: "editor.toggle_vim_mode",
        copy_id: "action.toggle_vim_mode",
        fallback_title: "Vim mode",
        category: "Editor",
        keywords: &[
            "toggle", "vim", "modal", "normal", "insert", "keybinds", "keyboard",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::OpenCommandPalette,
        key: "ui.command_palette",
        copy_id: "action.command_palette",
        fallback_title: "Command Palette",
        category: "View",
        keywords: &["search", "quick", "actions", "commands", "find", "menu"],
        default_chord: Some("Mod+K"),
        ui_key_input: Some("k"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::ExportFlightTrace,
        key: "dev.export_trace",
        copy_id: "action.export_trace",
        fallback_title: "Export Flight Trace",
        category: "Board",
        keywords: &["debug", "bug", "repro", "trace", "flight", "recorder"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
];

impl ActionId {
    #[must_use]
    pub fn from_key(key: &str) -> Option<Self> {
        ALL_ACTIONS.iter().find(|m| m.key == key).map(|m| m.id)
    }

    #[must_use]
    pub fn key(self) -> &'static str {
        ALL_ACTIONS
            .iter()
            .find(|m| m.id == self)
            .map_or("", |m| m.key)
    }
}

fn has_selected_connector(engine: &CanvasEngine) -> bool {
    selected_style_target_ids(engine).iter().any(|id| {
        engine
            .sync
            .view_doc
            .nodes
            .get(id)
            .is_some_and(|n| matches!(n.kind, canvas_schema::NodeKind::Connector { .. }))
    })
}

fn card_chrome_check_state(engine: &CanvasEngine) -> ActionCheckState {
    let (checked, mixed) = match aggregate_text_style(engine).map(|s| s.chrome) {
        Some(PropertyState::Same(canvas_schema::CardChrome::Card)) => (true, false),
        Some(PropertyState::Mixed) => (false, true),
        _ => (false, false),
    };
    ActionCheckState {
        kind: ActionCheckKind::Checkbox,
        checked,
        mixed,
    }
}

/// Evaluate live toggle or mutually-exclusive mode state for Command Palette actions.
#[must_use]
pub fn action_check(engine: &CanvasEngine, id: ActionId) -> Option<ActionCheckState> {
    match id {
        ActionId::ToggleVimMode => Some(ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked: engine.prefs.vim_mode,
            mixed: false,
        }),
        ActionId::ToggleCardChrome => Some(card_chrome_check_state(engine)),
        ActionId::SetEraserModePixel => Some(ActionCheckState {
            kind: ActionCheckKind::Radio,
            checked: engine.prefs.eraser_mode == EraserMode::VectorSplit,
            mixed: false,
        }),
        ActionId::SetEraserModeStroke => Some(ActionCheckState {
            kind: ActionCheckKind::Radio,
            checked: engine.prefs.eraser_mode == EraserMode::WholeStroke,
            mixed: false,
        }),
        _ => None,
    }
}

/// Evaluate whether an action is enabled, dimmed (discoverable), or hidden in current state.
#[must_use]
pub fn action_availability(engine: &CanvasEngine, id: ActionId) -> ActionAvailability {
    match id {
        ActionId::Undo if !engine.undo.can_undo() => {
            ActionAvailability::Disabled("action.reason_nothing_to_undo")
        }
        ActionId::Redo if !engine.undo.can_redo() => {
            ActionAvailability::Disabled("action.reason_nothing_to_redo")
        }
        ActionId::ToolSizeDecrease | ActionId::ToolSizeIncrease
            if !matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Eraser) =>
        {
            ActionAvailability::Disabled("action.reason_requires_draw_tool")
        }
        ActionId::SelectPenPreset(_) if engine.tool_mode != ToolMode::Ink => {
            ActionAvailability::Hidden
        }
        ActionId::SelectEraserPreset(_) if engine.tool_mode != ToolMode::Eraser => {
            ActionAvailability::Hidden
        }
        ActionId::GroupSelection if !can_group_selection(engine) => {
            ActionAvailability::Disabled("action.reason_requires_multi_selection")
        }
        ActionId::UngroupSelection if !can_ungroup_selection(engine) => {
            ActionAvailability::Disabled("action.reason_requires_group")
        }
        ActionId::CycleConnectorCaps if !has_selected_connector(engine) => {
            ActionAvailability::Hidden
        }
        ActionId::DeleteSelection
        | ActionId::DuplicateSelection
        | ActionId::BringForward
        | ActionId::SendBackward
        | ActionId::ClearSelection
        | ActionId::ToggleCardChrome
            if engine.selection.is_empty() =>
        {
            ActionAvailability::Disabled("action.reason_requires_selection")
        }
        _ => ActionAvailability::Enabled,
    }
}

/// Execute an action through the unified engine choke point and record MRU recency.
pub fn run_action(engine: &mut CanvasEngine, id: ActionId, viewport: Vec2) -> ActionEffect {
    if !matches!(action_availability(engine, id), ActionAvailability::Enabled) {
        return ActionEffect::Ignored;
    }
    let effect = apply_action(engine, id, viewport);
    if effect != ActionEffect::Ignored && id != ActionId::OpenCommandPalette {
        engine.record_action_mru(id);
    }
    effect
}

fn apply_action(engine: &mut CanvasEngine, id: ActionId, viewport: Vec2) -> ActionEffect {
    match id {
        ActionId::ToolSelect => engine.set_tool_mode(ToolMode::Select),
        ActionId::ToolHand => engine.set_tool_mode(ToolMode::Hand),
        ActionId::ToolText => engine.set_tool_mode(ToolMode::Text),
        ActionId::ToolInk => engine.set_tool_mode(ToolMode::Ink),
        ActionId::ToolEraser => engine.set_tool_mode(ToolMode::Eraser),
        ActionId::ToolLasso => engine.set_tool_mode(ToolMode::Lasso),
        ActionId::ToolSection => engine.set_tool_mode(ToolMode::Section),
        ActionId::ToolConnector => engine.set_tool_mode(ToolMode::Connector),
        ActionId::ToggleEraserMode => {
            engine.prefs.eraser_mode = match engine.prefs.eraser_mode {
                EraserMode::VectorSplit => EraserMode::WholeStroke,
                EraserMode::WholeStroke => EraserMode::VectorSplit,
            };
        }
        ActionId::SetEraserModePixel => engine.prefs.eraser_mode = EraserMode::VectorSplit,
        ActionId::SetEraserModeStroke => engine.prefs.eraser_mode = EraserMode::WholeStroke,
        ActionId::SelectPenPreset(idx) => {
            engine.set_tool_mode(ToolMode::Ink);
            engine.prefs.select_pen_preset(idx);
        }
        ActionId::SelectEraserPreset(idx) => {
            engine.set_tool_mode(ToolMode::Eraser);
            engine.prefs.select_eraser_preset(idx);
        }
        ActionId::ToolSizeDecrease => adjust_active_tool_size(engine, -1.0),
        ActionId::ToolSizeIncrease => adjust_active_tool_size(engine, 1.0),
        ActionId::CreateCard => create_centered_card(engine, viewport),
        ActionId::SelectAll => {
            engine.selection = engine.sync.view_doc.nodes.keys().cloned().collect();
        }
        ActionId::ClearSelection => engine.selection.clear(),
        ActionId::DeleteSelection => delete_selection(engine),
        ActionId::DuplicateSelection => duplicate_selection(engine),
        ActionId::GroupSelection => group_selection(engine),
        ActionId::UngroupSelection => ungroup_selection(engine),
        ActionId::CycleConnectorCaps => cycle_selection_connector_caps(engine),
        ActionId::NudgeLeft => nudge_selection(engine, -1.0, 0.0),
        ActionId::NudgeRight => nudge_selection(engine, 1.0, 0.0),
        ActionId::NudgeUp => nudge_selection(engine, 0.0, -1.0),
        ActionId::NudgeDown => nudge_selection(engine, 0.0, 1.0),
        ActionId::NudgeLeftFast => nudge_selection(engine, -10.0, 0.0),
        ActionId::NudgeRightFast => nudge_selection(engine, 10.0, 0.0),
        ActionId::NudgeUpFast => nudge_selection(engine, 0.0, -10.0),
        ActionId::NudgeDownFast => nudge_selection(engine, 0.0, 10.0),
        ActionId::BringForward => reorder_selection(engine, true),
        ActionId::SendBackward => reorder_selection(engine, false),
        ActionId::ToggleCardChrome => toggle_selected_chrome(engine),
        ActionId::EditSelectedCard => {
            if engine.selection.len() == 1
                && let Some(id) = engine.selection.iter().next().cloned()
            {
                let _ = engine.begin_editing_node(&id);
            }
        }
        ActionId::Undo => {
            let _ = engine.undo();
        }
        ActionId::Redo => {
            let _ = engine.redo();
        }
        ActionId::ZoomReset => engine.reset_camera(),
        ActionId::ZoomIn => zoom_center(engine, viewport, 1.28),
        ActionId::ZoomOut => zoom_center(engine, viewport, 1.0 / 1.28),
        ActionId::ToggleVimMode => {
            engine.prefs.vim_mode = !engine.prefs.vim_mode;
        }
        ActionId::OpenCommandPalette => return ActionEffect::OpenPalette,
        ActionId::ExportFlightTrace => return ActionEffect::ExportTrace,
    }
    ActionEffect::Handled
}

fn adjust_active_tool_size(engine: &mut CanvasEngine, dir: f32) {
    match engine.tool_mode {
        ToolMode::Ink => {
            let slot = engine.prefs.active_pen_preset;
            let next = engine.prefs.active_pen_width() + dir * 1.5;
            engine.prefs.set_pen_preset_width(slot, next);
        }
        ToolMode::Eraser => {
            let slot = engine.prefs.active_eraser_preset;
            let next = engine.prefs.active_eraser_radius() + dir * 4.0;
            engine.prefs.set_eraser_preset_radius(slot, next);
        }
        ToolMode::Select
        | ToolMode::Hand
        | ToolMode::Text
        | ToolMode::Lasso
        | ToolMode::Section
        | ToolMode::Connector => {}
    }
}

fn create_centered_card(engine: &mut CanvasEngine, viewport: Vec2) {
    let count = engine.doc().nodes.len();
    #[allow(clippy::cast_precision_loss)]
    let stagger = ((count % 5) as f64) * 24.0;
    let center = engine
        .camera
        .screen_to_world(Vec2::new(viewport.x * 0.5, viewport.y * 0.5));
    let bounds = Rect::new(
        center.x - 150.0 + stagger,
        center.y - 75.0 + stagger,
        300.0,
        150.0,
    );
    if let Ok(id) = engine.create_card(bounds, "") {
        engine.selection.clear();
        engine.selection.insert(id.clone());
        let _ = engine.begin_editing_node(&id);
    }
}

fn zoom_center(engine: &mut CanvasEngine, viewport: Vec2, factor: f64) {
    let anchor = Vec2::new(viewport.x * 0.5, viewport.y * 0.5);
    engine.camera = engine.camera.zoom_around(anchor, factor);
}

/// Fuzzy-search & rank all non-hidden actions by query match, availability, and MRU recency.
#[must_use]
pub fn search_actions(engine: &CanvasEngine, query: &str, is_apple: bool) -> Vec<ActionDescriptor> {
    let q = query.trim().trim_start_matches('>').trim().to_lowercase();
    let mut scored: Vec<(i32, usize, ActionDescriptor)> = Vec::with_capacity(ALL_ACTIONS.len());

    for (order, meta) in ALL_ACTIONS.iter().enumerate() {
        let avail = action_availability(engine, meta.id);
        let (enabled, disabled_reason) = match avail {
            ActionAvailability::Hidden => continue,
            ActionAvailability::Enabled => (true, None),
            ActionAvailability::Disabled(reason) => (false, Some(reason.to_owned())),
        };
        let Some(match_score) = score_action(meta, &q) else {
            continue;
        };
        let mru_boost = engine.mru_rank_boost(meta.id);
        let avail_boost = if enabled { 1_000 } else { 0 };
        let chord = engine
            .prefs
            .keybind_overrides
            .get(meta.key)
            .map(String::as_str)
            .or(meta.default_chord);
        let shortcut = chord.map(|c| format_chord(c, is_apple));

        scored.push((
            avail_boost + match_score + mru_boost,
            order,
            ActionDescriptor {
                id: meta.key.to_owned(),
                copy_id: meta.copy_id.to_owned(),
                fallback_title: meta.fallback_title.to_owned(),
                category: meta.category.to_owned(),
                shortcut,
                enabled,
                disabled_reason_copy_id: disabled_reason,
                check: action_check(engine, meta.id),
                ui_key_input: meta.ui_key_input.map(str::to_owned),
                ui_key_mods: meta.ui_key_mods,
            },
        ));
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, _, d)| d).collect()
}

fn score_action(meta: &ActionMeta, query: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(100);
    }
    let title = meta.fallback_title.to_lowercase();
    if let Some(s) = fuzzy_score(&title, query) {
        return Some(s + 200);
    }
    for kw in meta.keywords {
        if let Some(s) = fuzzy_score(kw, query) {
            return Some(s + 80);
        }
    }
    let cat = meta.category.to_lowercase();
    fuzzy_score(&cat, query)
}

fn fuzzy_score(haystack: &str, needle: &str) -> Option<i32> {
    if haystack == needle {
        return Some(400);
    }
    if haystack.starts_with(needle) {
        return Some(300);
    }
    if haystack.contains(needle) {
        return Some(200);
    }
    let mut score = 60_i32;
    let mut h_chars = haystack.chars();
    let mut consecutive = 0_i32;
    for nc in needle.chars() {
        let mut found = false;
        for hc in h_chars.by_ref() {
            if hc == nc {
                found = true;
                consecutive += 1;
                score += 10 + consecutive * 4;
                break;
            }
            consecutive = 0;
        }
        if !found {
            return None;
        }
    }
    Some(score)
}

/// Project one registered action into a context-menu entry if currently enabled.
#[must_use]
pub(crate) fn context_action_for(
    engine: &CanvasEngine,
    id: ActionId,
    is_apple: bool,
    destructive: bool,
) -> Option<crate::select::ContextAction> {
    if !matches!(action_availability(engine, id), ActionAvailability::Enabled) {
        return None;
    }
    let meta = ALL_ACTIONS.iter().find(|m| m.id == id)?;
    let chord = engine
        .prefs
        .keybind_overrides
        .get(meta.key)
        .map(String::as_str)
        .or(meta.default_chord);
    Some(crate::select::ContextAction {
        id: meta.key.to_owned(),
        copy_id: meta.copy_id.to_owned(),
        fallback_title: meta.fallback_title.to_owned(),
        shortcut: chord.map(|c| format_chord(c, is_apple)),
        destructive,
    })
}

/// Format canonical chord strings (`Mod+Shift+Z`) for macOS/iPadOS (`⌘⇧Z`) or Linux/Win (`Ctrl+Shift+Z`).
#[must_use]
pub fn format_chord(chord: &str, is_apple: bool) -> String {
    if !is_apple {
        return chord.replace("Mod+", "Ctrl+");
    }
    chord
        .replace("Mod+", "⌘")
        .replace("Shift+", "⇧")
        .replace("Alt+", "⌥")
}
