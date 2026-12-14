//! Core action identifiers, effect codes, and serializable Command Palette descriptors.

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
    ToolHighlighter,
    ToolEraser,
    ToolLasso,
    ToolSection,
    ToolConnector,
    ToolComment,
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
    ZoomFit,
    ZoomSelection,
    ZoomIn,
    ZoomOut,
    ToggleUi,
    ToggleCommentsVisibility,
    ToggleCommentsPanel,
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
    ToggleUi,
    ToggleCommentsPanel,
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
            Self::ToggleUi => 5,
            Self::ToggleCommentsPanel => 6,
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
            Self::ToggleUi => "toggle_ui",
            Self::ToggleCommentsPanel => "toggle_comments_panel",
        }
    }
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

/// Feedback Delta bucket for successful actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SuccessToastPolicy {
    /// Bucket 1: ambient/invisible toggle confirmed off-toolbar.
    AmbientToggle,
    /// Bucket 2: zero-pixel clipboard/export outcome confirmed for all sources.
    ZeroPixel,
    /// Bucket 4: direct spatial/local visual change — never toast.
    Silent,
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
