use crate::CanvasEngine;
use crate::actions::{ActionId, is_action_read_only};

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
    /// Classification of actions permitted on a read-only (`view`) board, driven by the action registry.
    #[must_use]
    pub const fn is_allowed_in_read_only(self) -> bool {
        is_action_read_only(self)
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
