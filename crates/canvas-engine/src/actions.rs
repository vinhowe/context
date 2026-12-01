use crate::action_toast::{
    ActionOutcome, InvocationSource, evaluate_disabled_toast, evaluate_success_toast,
};
use crate::align::{AlignAxis, DistributeAxis, align_selection, distribute_selection};
use crate::clipboard::{copy_selection, cut_selection, paste_clipboard};
use crate::hierarchy::{
    can_group_selection, can_ungroup_selection, cycle_sibling, enter_selection, escape_context,
    group_selection, ungroup_selection,
};
use crate::select::{delete_selection, duplicate_selection, nudge_selection, reorder_selection};
use crate::selection_style::{
    PropertyState, cycle_selection_connector_caps, selected_aspect_lock, selected_media_lock,
    selected_style_target_ids,
};
use crate::widget::WidgetCreateSpec;
use crate::{CanvasEngine, ToolMode, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, EraserMode, Node, NodeId, NodeKind};
use serde::Serialize;

/// Canonical, exhaustive enum of user-invocable canvas actions (single source of truth
/// driving toolbars, context menus, keybinds, Command Palette, and iPad `UIKeyCommand` HUD).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ActionId {
    ToolSelect,
    ToolHand,
    ToolText,
    ToolCard,
    ToolInk,
    ToolEraser,
    ToolLasso,
    ToolSection,
    ToolConnector,
    InsertWidget,
    InsertLiveFrame,
    ToggleEraserMode,
    SetEraserModePixel,
    SetEraserModeStroke,
    SelectPenPreset(u8),
    SelectEraserPreset(u8),
    ToolSizeDecrease,
    ToolSizeIncrease,
    SelectAll,
    ClearSelection,
    DeleteSelection,
    DuplicateSelection,
    CopySelection,
    CutSelection,
    PasteSelection,
    GroupSelection,
    UngroupSelection,
    AlignLeft,
    AlignCenter,
    AlignRight,
    AlignTop,
    AlignMiddle,
    AlignBottom,
    DistributeHorizontal,
    DistributeVertical,
    CycleConnectorCaps,
    EditConnectorLabel,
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
    ToggleLock,
    ToggleAspectLock,
    UnlockAllMedia,
    EditSelectedCard,
    EnterSelection,
    EscapeContext,
    SelectNextSibling,
    SelectPrevSibling,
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
    EditConnectorLabel,
}

impl ActionEffect {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Ignored => 0,
            Self::Handled => 1,
            Self::OpenPalette => 2,
            Self::ExportTrace => 3,
            Self::EditConnectorLabel => 4,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ignored => "ignored",
            Self::Handled => "handled",
            Self::OpenPalette => "open_palette",
            Self::ExportTrace => "export_trace",
            Self::EditConnectorLabel => "edit_connector_label",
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
        id: ActionId::ToolCard,
        key: "tool.card",
        copy_id: "action.tool_card",
        fallback_title: "Card Tool",
        category: "Tools",
        keywords: &["card", "sticky", "note", "box", "add", "create"],
        default_chord: Some("S"),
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
        id: ActionId::CopySelection,
        key: "edit.copy",
        copy_id: "clipboard.copy",
        fallback_title: "Copy",
        category: "Edit",
        keywords: &["copy", "clipboard", "yank"],
        default_chord: Some("Mod+C"),
        ui_key_input: Some("c"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::CutSelection,
        key: "edit.cut",
        copy_id: "clipboard.cut",
        fallback_title: "Cut",
        category: "Edit",
        keywords: &["cut", "clipboard", "move"],
        default_chord: Some("Mod+X"),
        ui_key_input: Some("x"),
        ui_key_mods: 1,
    },
    ActionMeta {
        id: ActionId::PasteSelection,
        key: "edit.paste",
        copy_id: "clipboard.paste",
        fallback_title: "Paste",
        category: "Edit",
        keywords: &["paste", "clipboard", "insert"],
        default_chord: Some("Mod+V"),
        ui_key_input: Some("v"),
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
        id: ActionId::AlignLeft,
        key: "arrange.align_left",
        copy_id: "align.left",
        fallback_title: "Align Left",
        category: "Arrange",
        keywords: &["align", "left", "edge"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::AlignCenter,
        key: "arrange.align_center",
        copy_id: "align.center",
        fallback_title: "Align Horizontal Centers",
        category: "Arrange",
        keywords: &["align", "center", "horizontal", "middle"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::AlignRight,
        key: "arrange.align_right",
        copy_id: "align.right",
        fallback_title: "Align Right",
        category: "Arrange",
        keywords: &["align", "right", "edge"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::AlignTop,
        key: "arrange.align_top",
        copy_id: "align.top",
        fallback_title: "Align Top",
        category: "Arrange",
        keywords: &["align", "top", "edge"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::AlignMiddle,
        key: "arrange.align_middle",
        copy_id: "align.middle",
        fallback_title: "Align Vertical Centers",
        category: "Arrange",
        keywords: &["align", "middle", "vertical", "center"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::AlignBottom,
        key: "arrange.align_bottom",
        copy_id: "align.bottom",
        fallback_title: "Align Bottom",
        category: "Arrange",
        keywords: &["align", "bottom", "edge"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::DistributeHorizontal,
        key: "arrange.distribute_horizontal",
        copy_id: "distribute.horizontal",
        fallback_title: "Distribute Horizontally",
        category: "Arrange",
        keywords: &["distribute", "space", "horizontal", "even"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::DistributeVertical,
        key: "arrange.distribute_vertical",
        copy_id: "distribute.vertical",
        fallback_title: "Distribute Vertically",
        category: "Arrange",
        keywords: &["distribute", "space", "vertical", "even"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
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
        id: ActionId::EditConnectorLabel,
        key: "connector.edit_label",
        copy_id: "connector.edit_label",
        fallback_title: "Edit Connector Label",
        category: "Arrange",
        keywords: &["connector", "label", "text", "arrow", "rename"],
        default_chord: Some("Enter"),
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
        id: ActionId::ToggleLock,
        key: "arrange.toggle_lock",
        copy_id: "action.toggle_lock",
        fallback_title: "Lock / Unlock",
        category: "Arrange",
        keywords: &[
            "lock",
            "unlock",
            "pin",
            "freeze",
            "background",
            "media",
            "pdf",
        ],
        default_chord: Some("Mod+Shift+L"),
        ui_key_input: Some("l"),
        ui_key_mods: 3,
    },
    ActionMeta {
        id: ActionId::ToggleAspectLock,
        key: "arrange.toggle_aspect_lock",
        copy_id: "action.toggle_aspect_lock",
        fallback_title: "Lock / Unlock Aspect Ratio",
        category: "Arrange",
        keywords: &[
            "aspect",
            "ratio",
            "proportions",
            "constrain",
            "lock",
            "resize",
            "media",
            "image",
            "pdf",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::UnlockAllMedia,
        key: "arrange.unlock_all_media",
        copy_id: "action.unlock_all_media",
        fallback_title: "Unlock All Media",
        category: "Arrange",
        keywords: &["unlock", "all", "media", "pdf", "unpin"],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::InsertWidget,
        key: "insert.widget",
        copy_id: "action.insert_widget",
        fallback_title: "New Widget",
        category: "Insert",
        keywords: &[
            "widget",
            "html",
            "interactive",
            "embed",
            "component",
            "new",
            "create",
        ],
        default_chord: None,
        ui_key_input: None,
        ui_key_mods: 0,
    },
    ActionMeta {
        id: ActionId::InsertLiveFrame,
        key: "insert.live_frame",
        copy_id: "action.insert_live_frame",
        fallback_title: "New Live App Frame",
        category: "Insert",
        keywords: &[
            "live",
            "app",
            "frame",
            "url",
            "dev",
            "server",
            "localhost",
            "preview",
            "browser",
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
        if let Some(m) = ALL_ACTIONS.iter().find(|m| m.id == self) {
            return m.key;
        }
        match self {
            Self::EditSelectedCard => "edit.edit_selected_card",
            Self::EnterSelection => "selection.enter",
            Self::EscapeContext => "selection.escape",
            Self::SelectNextSibling => "selection.next_sibling",
            Self::SelectPrevSibling => "selection.prev_sibling",
            _ => "",
        }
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

fn is_single_selected_connector(engine: &CanvasEngine) -> bool {
    engine.selection.len() == 1
        && engine.selection.iter().next().is_some_and(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(id)
                .is_some_and(|n| matches!(n.kind, canvas_schema::NodeKind::Connector { .. }))
        })
}

fn has_unlocked_selection(engine: &CanvasEngine) -> bool {
    engine.selection.iter().any(|id| {
        engine
            .sync
            .view_doc
            .nodes
            .get(id)
            .is_some_and(|n| !n.is_locked())
    })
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
        ActionId::ToggleLock => selected_media_lock(engine).map(|state| ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked: matches!(state, PropertyState::Same(true)),
            mixed: state.is_mixed(),
        }),
        ActionId::ToggleAspectLock => selected_aspect_lock(engine).map(|state| ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked: matches!(state, PropertyState::Same(true)),
            mixed: state.is_mixed(),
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
        _ => selection_action_availability(engine, id),
    }
}

fn selection_action_availability(engine: &CanvasEngine, id: ActionId) -> ActionAvailability {
    match id {
        ActionId::GroupSelection if !can_group_selection(engine) => {
            ActionAvailability::Disabled("action.reason_requires_multi_selection")
        }
        ActionId::UngroupSelection if !can_ungroup_selection(engine) => {
            ActionAvailability::Disabled("action.reason_requires_group")
        }
        ActionId::AlignLeft
        | ActionId::AlignCenter
        | ActionId::AlignRight
        | ActionId::AlignTop
        | ActionId::AlignMiddle
        | ActionId::AlignBottom
            if engine.selection.len() < 2 =>
        {
            ActionAvailability::Disabled("align.reason_requires_two")
        }
        ActionId::DistributeHorizontal | ActionId::DistributeVertical
            if engine.selection.len() < 3 =>
        {
            ActionAvailability::Disabled("distribute.reason_requires_three")
        }
        ActionId::PasteSelection if engine.clipboard.is_none() => {
            ActionAvailability::Disabled("clipboard.reason_empty")
        }
        ActionId::CycleConnectorCaps if !has_selected_connector(engine) => {
            ActionAvailability::Hidden
        }
        ActionId::EditConnectorLabel if !is_single_selected_connector(engine) => {
            ActionAvailability::Hidden
        }
        ActionId::EscapeContext
            if matches!(engine.tool, ToolState::Idle)
                && engine.entered_group.is_none()
                && engine.selection.is_empty() =>
        {
            ActionAvailability::Disabled("action.reason_requires_selection")
        }
        _ => lock_and_selection_availability(engine, id),
    }
}

fn lock_and_selection_availability(engine: &CanvasEngine, id: ActionId) -> ActionAvailability {
    match id {
        ActionId::ToggleLock if selected_media_lock(engine).is_none() => {
            ActionAvailability::Disabled("action.reason_requires_media")
        }
        ActionId::ToggleAspectLock if selected_aspect_lock(engine).is_none() => {
            if engine.selection.is_empty() {
                ActionAvailability::Disabled("action.reason_requires_selection")
            } else if !has_unlocked_selection(engine) {
                ActionAvailability::Disabled("action.reason_locked")
            } else {
                ActionAvailability::Hidden
            }
        }
        ActionId::UnlockAllMedia if !engine.sync.view_doc.nodes.values().any(Node::is_locked) => {
            ActionAvailability::Hidden
        }
        ActionId::DeleteSelection
        | ActionId::DuplicateSelection
        | ActionId::CopySelection
        | ActionId::CutSelection
        | ActionId::BringForward
        | ActionId::SendBackward
        | ActionId::NudgeLeft
        | ActionId::NudgeRight
        | ActionId::NudgeUp
        | ActionId::NudgeDown
        | ActionId::NudgeLeftFast
        | ActionId::NudgeRightFast
        | ActionId::NudgeUpFast
        | ActionId::NudgeDownFast => {
            if engine.selection.is_empty() {
                ActionAvailability::Disabled("action.reason_requires_selection")
            } else if !has_unlocked_selection(engine) {
                ActionAvailability::Disabled("action.reason_locked")
            } else {
                ActionAvailability::Enabled
            }
        }
        ActionId::ClearSelection if engine.selection.is_empty() => {
            ActionAvailability::Disabled("action.reason_requires_selection")
        }
        _ => ActionAvailability::Enabled,
    }
}

/// Execute an action through the unified engine choke point with an explicit `InvocationSource`,
/// recording MRU recency and evaluating the Feedback Delta toast policy in one place.
pub fn execute_action_with_source(
    engine: &mut CanvasEngine,
    id: ActionId,
    viewport: Vec2,
    source: InvocationSource,
) -> ActionOutcome {
    let availability = action_availability(engine, id);
    if !matches!(availability, ActionAvailability::Enabled) {
        let toast = evaluate_disabled_toast(availability, source);
        return ActionOutcome::new(ActionEffect::Ignored, toast);
    }
    let effect = apply_action(engine, id, viewport);
    if effect != ActionEffect::Ignored && id != ActionId::OpenCommandPalette {
        engine.record_action_mru(id);
    }
    let toast = evaluate_success_toast(engine, id, effect, source);
    ActionOutcome::new(effect, toast)
}

/// Execute an action through the unified engine choke point and record MRU recency.
pub fn run_action(engine: &mut CanvasEngine, id: ActionId, viewport: Vec2) -> ActionEffect {
    execute_action_with_source(engine, id, viewport, InvocationSource::Toolbar).effect_kind
}

fn apply_action(engine: &mut CanvasEngine, id: ActionId, viewport: Vec2) -> ActionEffect {
    match id {
        ActionId::ToolSelect => engine.set_tool_mode(ToolMode::Select),
        ActionId::ToolHand => engine.set_tool_mode(ToolMode::Hand),
        ActionId::ToolText => engine.set_tool_mode(ToolMode::Text),
        ActionId::ToolCard => engine.set_tool_mode(ToolMode::Card),
        ActionId::ToolInk => engine.set_tool_mode(ToolMode::Ink),
        ActionId::ToolEraser => engine.set_tool_mode(ToolMode::Eraser),
        ActionId::ToolLasso => engine.set_tool_mode(ToolMode::Lasso),
        ActionId::ToolSection => engine.set_tool_mode(ToolMode::Section),
        ActionId::ToolConnector => engine.set_tool_mode(ToolMode::Connector),
        ActionId::InsertWidget => insert_starter_widget(engine, viewport),
        ActionId::InsertLiveFrame => insert_live_app_frame(engine, viewport),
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
        other => return apply_selection_action(engine, other),
    }
    ActionEffect::Handled
}

fn apply_selection_action(engine: &mut CanvasEngine, id: ActionId) -> ActionEffect {
    match id {
        ActionId::SelectAll => {
            engine.selection = engine
                .sync
                .view_doc
                .nodes
                .values()
                .filter(|n| !n.is_locked())
                .map(|n| n.id.clone())
                .collect();
        }
        ActionId::ClearSelection => engine.selection.clear(),
        ActionId::DeleteSelection => delete_selection(engine),
        ActionId::DuplicateSelection => duplicate_selection(engine),
        ActionId::CopySelection => return copy_selection(engine),
        ActionId::CutSelection => return cut_selection(engine),
        ActionId::PasteSelection => return paste_clipboard(engine),
        ActionId::GroupSelection => group_selection(engine),
        ActionId::UngroupSelection => ungroup_selection(engine),
        ActionId::AlignLeft => align_selection(engine, AlignAxis::Left),
        ActionId::AlignCenter => align_selection(engine, AlignAxis::Center),
        ActionId::AlignRight => align_selection(engine, AlignAxis::Right),
        ActionId::AlignTop => align_selection(engine, AlignAxis::Top),
        ActionId::AlignMiddle => align_selection(engine, AlignAxis::Middle),
        ActionId::AlignBottom => align_selection(engine, AlignAxis::Bottom),
        ActionId::DistributeHorizontal => distribute_selection(engine, DistributeAxis::Horizontal),
        ActionId::DistributeVertical => distribute_selection(engine, DistributeAxis::Vertical),
        ActionId::CycleConnectorCaps => cycle_selection_connector_caps(engine),
        ActionId::EditConnectorLabel => return ActionEffect::EditConnectorLabel,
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
        ActionId::ToggleLock => toggle_selection_lock(engine),
        ActionId::ToggleAspectLock => toggle_selection_aspect_lock(engine),
        ActionId::UnlockAllMedia => unlock_all_media(engine),
        ActionId::EditSelectedCard | ActionId::EnterSelection => return enter_selection(engine),
        ActionId::EscapeContext => return escape_context(engine),
        ActionId::SelectNextSibling => return cycle_sibling(engine, false),
        ActionId::SelectPrevSibling => return cycle_sibling(engine, true),
        _ => return ActionEffect::Ignored,
    }
    ActionEffect::Handled
}

fn toggle_selection_lock(engine: &mut CanvasEngine) {
    let Some(state) = selected_media_lock(engine) else {
        return;
    };
    let next_locked = !matches!(state, PropertyState::Same(true));
    let mut updated = Vec::new();
    for id in selected_style_target_ids(engine) {
        let Some(existing) = engine.sync.view_doc.nodes.get(&id) else {
            continue;
        };
        if matches!(existing.kind, NodeKind::Media { .. }) {
            let mut next = existing.clone();
            if let NodeKind::Media { is_locked, .. } = &mut next.kind {
                *is_locked = next_locked;
            }
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

fn toggle_selection_aspect_lock(engine: &mut CanvasEngine) {
    let Some(state) = selected_aspect_lock(engine) else {
        return;
    };
    let next_locked = !matches!(state, PropertyState::Same(true));
    let mut updated = Vec::new();
    for id in selected_style_target_ids(engine) {
        let Some(existing) = engine.sync.view_doc.nodes.get(&id) else {
            continue;
        };
        if !existing.is_locked() && existing.supports_aspect_lock() {
            let mut next = existing.clone();
            next.set_aspect_locked(next_locked);
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

fn unlock_all_media(engine: &mut CanvasEngine) {
    let mut updated = Vec::new();
    let mut unlocked_ids: Vec<NodeId> = Vec::new();
    for node in engine.sync.view_doc.nodes.values() {
        if let NodeKind::Media {
            is_locked: true, ..
        } = &node.kind
        {
            let mut next = node.clone();
            if let NodeKind::Media { is_locked, .. } = &mut next.kind {
                *is_locked = false;
            }
            unlocked_ids.push(next.id.clone());
            updated.push(next);
        }
    }
    if updated.is_empty() {
        return;
    }
    if engine
        .dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        })
        .is_ok()
    {
        engine.selection.clear();
        for id in unlocked_ids {
            engine.selection.insert(id);
        }
    }
}

const STARTER_WIDGET_HTML: &str = concat!(
    "<style>",
    ".w{display:flex;flex-direction:column;justify-content:space-between;height:100%;padding:16px;",
    "background:var(--ctx-surface,#fff);color:var(--ctx-fg,#18181b);font-family:system-ui,-apple-system,sans-serif}",
    ".hdr{display:flex;align-items:center;justify-content:space-between;gap:8px}",
    ".tag{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;",
    "color:var(--ctx-accent,#4f46e5)}",
    ".val{font-size:44px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.1;margin:8px 0}",
    ".row{display:flex;gap:8px}",
    "button{flex:1;padding:8px 10px;border-radius:8px;border:1px solid var(--ctx-border,rgba(0,0,0,.14));",
    "background:var(--ctx-bg,#f4f4f5);color:var(--ctx-fg,#18181b);font-size:13px;font-weight:600;cursor:pointer}",
    "button.primary{background:var(--ctx-accent,#4f46e5);color:#fff;border-color:transparent}",
    "</style>",
    "<div class=\"w\">",
    "<div class=\"hdr\"><span class=\"tag\">HTML Widget</span></div>",
    "<div id=\"count\" class=\"val\">0</div>",
    "<div class=\"row\"><button id=\"dec\" type=\"button\">-1</button>",
    "<button id=\"inc\" class=\"primary\" type=\"button\">+1</button></div>",
    "</div>",
    "<script>(function(){",
    "var c=Number((window.__WIDGET_STATE__&&window.__WIDGET_STATE__.count)||0);",
    "var el=document.getElementById('count');",
    "function render(){if(el)el.textContent=String(c);}",
    "function commit(n){c=n;render();if(window.widgetBridge)window.widgetBridge.setState({count:c},'Count: '+c);}",
    "if(window.widgetBridge)window.widgetBridge.onStateUpdate(function(s){c=Number((s&&s.count)||0);render();});",
    "document.getElementById('dec').addEventListener('click',function(){commit(c-1);});",
    "document.getElementById('inc').addEventListener('click',function(){commit(c+1);});",
    "render();",
    "})();</script>"
);

fn insert_starter_widget(engine: &mut CanvasEngine, viewport: Vec2) {
    let vp_w = if viewport.x.is_finite() && viewport.x > 0.0 {
        viewport.x
    } else {
        1280.0
    };
    let vp_h = if viewport.y.is_finite() && viewport.y > 0.0 {
        viewport.y
    } else {
        800.0
    };
    let center = engine
        .camera
        .screen_to_world(Vec2::new(vp_w * 0.5, vp_h * 0.5));
    let w = 280.0;
    let h = 180.0;
    let bounds = Rect::new(center.x - w * 0.5, center.y - h * 0.5, w, h);
    let spec = WidgetCreateSpec {
        bundle_id: "starter.counter".to_owned(),
        title: Some("Counter Widget".to_owned()),
        html: Some(STARTER_WIDGET_HTML.to_owned()),
        state_json: "{\"count\":0}".to_owned(),
        summary: Some("Count: 0".to_owned()),
    };
    if let Ok(id) = engine.create_widget(bounds, spec) {
        engine.selection.clear();
        engine.selection.insert(id);
        engine.set_tool_mode(ToolMode::Select);
    }
}

fn insert_live_app_frame(engine: &mut CanvasEngine, viewport: Vec2) {
    let vp_w = if viewport.x.is_finite() && viewport.x > 0.0 {
        viewport.x
    } else {
        1280.0
    };
    let vp_h = if viewport.y.is_finite() && viewport.y > 0.0 {
        viewport.y
    } else {
        800.0
    };
    let center = engine
        .camera
        .screen_to_world(Vec2::new(vp_w * 0.5, vp_h * 0.5));
    let w = 390.0;
    let h = 700.0;
    let bounds = Rect::new(center.x - w * 0.5, center.y - h * 0.5, w, h);
    let spec = WidgetCreateSpec {
        bundle_id: "app.frame".to_owned(),
        title: Some("localhost:5175".to_owned()),
        html: None,
        state_json:
            "{\"url\":\"http://localhost:5175\",\"viewport\":{\"width\":390,\"height\":700}}"
                .to_owned(),
        summary: Some("http://localhost:5175".to_owned()),
    };
    if let Ok(id) = engine.create_widget(bounds, spec) {
        engine.selection.clear();
        engine.selection.insert(id);
        engine.set_tool_mode(ToolMode::Select);
    }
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
        | ToolMode::Card
        | ToolMode::Lasso
        | ToolMode::Section
        | ToolMode::Connector => {}
    }
}

fn zoom_center(engine: &mut CanvasEngine, viewport: Vec2, factor: f64) {
    if !viewport.is_finite()
        || viewport.x < 0.0
        || viewport.y < 0.0
        || viewport.x > crate::MAX_CAMERA_ORIGIN
        || viewport.y > crate::MAX_CAMERA_ORIGIN
    {
        return;
    }
    let anchor = Vec2::new(viewport.x * 0.5, viewport.y * 0.5);
    let next = engine.camera.zoom_around(anchor, factor);
    if crate::is_safe_camera(next) {
        engine.camera = next;
    }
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
