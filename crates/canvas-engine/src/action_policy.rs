use crate::CanvasEngine;
use crate::actions::ActionId;

/// Availability of an action in the current `CanvasEngine` context.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionAvailability {
    Enabled,
    Disabled(&'static str),
    Hidden,
}

/// Execution policy context governing action availability and read-only enforcement.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ActionContext {
    pub read_only: bool,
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

impl ActionId {
    /// Exhaustive classification of actions permitted on a read-only (`view`) board.
    #[must_use]
    pub const fn is_allowed_in_read_only(self) -> bool {
        match self {
            Self::ToolHand
            | Self::ZoomReset
            | Self::ZoomIn
            | Self::ZoomOut
            | Self::ToggleUi
            | Self::OpenCommandPalette => true,

            Self::ToolSelect
            | Self::ToolText
            | Self::ToolCard
            | Self::ToolInk
            | Self::ToolEraser
            | Self::ToolLasso
            | Self::ToolSection
            | Self::ToolConnector
            | Self::InsertWidget
            | Self::InsertLiveFrame
            | Self::ToggleEraserMode
            | Self::SetEraserModePixel
            | Self::SetEraserModeStroke
            | Self::SelectPenPreset(_)
            | Self::SelectEraserPreset(_)
            | Self::ToolSizeDecrease
            | Self::ToolSizeIncrease
            | Self::SelectAll
            | Self::ClearSelection
            | Self::DeleteSelection
            | Self::DuplicateSelection
            | Self::CopySelection
            | Self::CutSelection
            | Self::PasteSelection
            | Self::GroupSelection
            | Self::UngroupSelection
            | Self::AlignLeft
            | Self::AlignCenter
            | Self::AlignRight
            | Self::AlignTop
            | Self::AlignMiddle
            | Self::AlignBottom
            | Self::DistributeHorizontal
            | Self::DistributeVertical
            | Self::CycleConnectorCaps
            | Self::EditConnectorLabel
            | Self::NudgeLeft
            | Self::NudgeRight
            | Self::NudgeUp
            | Self::NudgeDown
            | Self::NudgeLeftFast
            | Self::NudgeRightFast
            | Self::NudgeUpFast
            | Self::NudgeDownFast
            | Self::BringForward
            | Self::SendBackward
            | Self::ToggleLock
            | Self::ToggleAspectLock
            | Self::UnlockAllMedia
            | Self::EditSelectedCard
            | Self::EnterSelection
            | Self::EscapeContext
            | Self::SelectNextSibling
            | Self::SelectPrevSibling
            | Self::Undo
            | Self::Redo
            | Self::ToggleVimMode
            | Self::ExportFlightTrace => false,
        }
    }

    /// Whether invoking this disallowed action via keyboard shortcut in read-only mode
    /// should emit the `"View-only board"` blocked toast.
    #[must_use]
    pub(crate) const fn toasts_when_read_only(self) -> bool {
        !matches!(
            self,
            Self::EscapeContext
                | Self::ClearSelection
                | Self::SelectNextSibling
                | Self::SelectPrevSibling
        )
    }
}

#[must_use]
pub(crate) const fn read_only_availability(id: ActionId) -> Option<ActionAvailability> {
    if id.is_allowed_in_read_only() {
        return None;
    }
    if id.toasts_when_read_only() {
        Some(ActionAvailability::Disabled("toast.view_only"))
    } else {
        Some(ActionAvailability::Hidden)
    }
}

impl CanvasEngine {
    /// Configure read-only (`view`) action enforcement on this engine.
    pub const fn set_read_only(&mut self, read_only: bool) {
        self.action_context.read_only = read_only;
    }

    /// Whether this engine is currently enforcing read-only (`view`) action filtering.
    #[must_use]
    pub const fn is_read_only(&self) -> bool {
        self.action_context.read_only
    }
}
