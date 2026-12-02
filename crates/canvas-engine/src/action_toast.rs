//! Feedback Delta Toast Policy (Figma-aligned, single source of truth).
//!
//! Show a transient bottom-center toast **if and only if** an action succeeded (or was genuinely
//! blocked) without an unmistakable visual change where the user's eye already is:
//!
//! 1. **YES — Ambient / invisible state toggles** (stateful confirmation, e.g. on/off or mode):
//!    - `ToggleVimMode` (`Shortcut | Palette | Menu`) -> `"Vim mode on"` / `"Vim mode off"`
//!    - `ToggleEraserMode`, `SetEraserModePixel`, `SetEraserModeStroke` (`Shortcut | Palette | Menu`)
//!      -> `"Pixel eraser"` / `"Stroke eraser"`
//!    - Silent when triggered from `InvocationSource::Toolbar` (clicked control updates directly).
//!
//! 2. **YES — Zero-pixel / clipboard / async outcomes** (all invocation sources):
//!    - `CopySelection` -> `"Copied"`
//!    - `ExportFlightTrace` -> `"Flight trace exported"`
//!
//! 3. **YES — Real guarded / blocked actions** (`InvocationSource::Shortcut`, never spammy):
//!    - `ActionAvailability::Disabled("action.reason_locked")` -> `"Selection is locked"`
//!    - Non-blocks like empty undo/redo stacks or empty-selection keys stay silent.
//!
//! 4. **NO — Direct spatial, local, or continuous visual changes** (never toast):
//!    Tool switches, pen/eraser size & presets, zoom/camera, selection/hierarchy, duplicate,
//!    cut, paste, delete, align/distribute, nudge, z-order, undo/redo, and palette open.

use crate::CanvasEngine;
use crate::actions::{ActionAvailability, ActionEffect, ActionId};
use canvas_schema::EraserMode;
use serde::{Deserialize, Serialize};

/// How a user invoked a canvas action; determines whether a Feedback Delta toast is warranted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InvocationSource {
    Shortcut,
    Palette,
    Menu,
    Toolbar,
}

impl InvocationSource {
    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "shortcut" => Self::Shortcut,
            "palette" => Self::Palette,
            "menu" => Self::Menu,
            _ => Self::Toolbar,
        }
    }

    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Shortcut => 0,
            Self::Palette => 1,
            Self::Menu => 2,
            Self::Toolbar => 3,
        }
    }

    #[must_use]
    pub const fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Shortcut,
            1 => Self::Palette,
            2 => Self::Menu,
            _ => Self::Toolbar,
        }
    }

    const fn is_non_toolbar(self) -> bool {
        !matches!(self, Self::Toolbar)
    }
}

/// Visual tone for the single-slot bottom-center toast pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToastTone {
    Neutral,
    Blocked,
}

/// Structured toast emitted by Rust action execution and rendered identically on Web & iPad.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ActionToast {
    pub copy_id: &'static str,
    pub variant: Option<&'static str>,
    pub fallback: &'static str,
    pub tone: ToastTone,
}

impl ActionToast {
    const fn neutral(
        copy_id: &'static str,
        variant: Option<&'static str>,
        fallback: &'static str,
    ) -> Self {
        Self {
            copy_id,
            variant,
            fallback,
            tone: ToastTone::Neutral,
        }
    }

    const fn blocked(copy_id: &'static str, fallback: &'static str) -> Self {
        Self {
            copy_id,
            variant: None,
            fallback,
            tone: ToastTone::Blocked,
        }
    }
}

/// Unified result returned by `CanvasEngine::execute_action_with_source`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ActionOutcome {
    pub effect: &'static str,
    pub handled: bool,
    pub prefs_changed: bool,
    pub toast: Option<ActionToast>,
    #[serde(skip)]
    pub effect_kind: ActionEffect,
}

impl ActionOutcome {
    #[must_use]
    pub const fn new(
        effect_kind: ActionEffect,
        toast: Option<ActionToast>,
        prefs_changed: bool,
    ) -> Self {
        Self {
            effect: effect_kind.as_str(),
            handled: !matches!(effect_kind, ActionEffect::Ignored),
            prefs_changed,
            toast,
            effect_kind,
        }
    }
}

/// Exhaustive Feedback Delta bucket for successful actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SuccessToastPolicy {
    /// Bucket 1: ambient/invisible toggle confirmed off-toolbar.
    AmbientToggle,
    /// Bucket 2: zero-pixel clipboard/export outcome confirmed for all sources.
    ZeroPixel,
    /// Bucket 4: direct spatial/local visual change — never toast.
    Silent,
}

/// Classify every `ActionId` exhaustively (no wildcard arm so future actions must choose a bucket).
#[must_use]
const fn success_toast_policy(id: ActionId) -> SuccessToastPolicy {
    match id {
        ActionId::ToggleVimMode
        | ActionId::ToggleEraserMode
        | ActionId::SetEraserModePixel
        | ActionId::SetEraserModeStroke => SuccessToastPolicy::AmbientToggle,

        ActionId::CopySelection | ActionId::ExportFlightTrace => SuccessToastPolicy::ZeroPixel,

        ActionId::ToolSelect
        | ActionId::ToolHand
        | ActionId::ToolText
        | ActionId::ToolCard
        | ActionId::ToolInk
        | ActionId::ToolEraser
        | ActionId::ToolLasso
        | ActionId::ToolSection
        | ActionId::ToolConnector
        | ActionId::InsertWidget
        | ActionId::InsertLiveFrame
        | ActionId::SelectPenPreset(_)
        | ActionId::SelectEraserPreset(_)
        | ActionId::ToolSizeDecrease
        | ActionId::ToolSizeIncrease
        | ActionId::SelectAll
        | ActionId::ClearSelection
        | ActionId::DeleteSelection
        | ActionId::DuplicateSelection
        | ActionId::CutSelection
        | ActionId::PasteSelection
        | ActionId::GroupSelection
        | ActionId::UngroupSelection
        | ActionId::AlignLeft
        | ActionId::AlignCenter
        | ActionId::AlignRight
        | ActionId::AlignTop
        | ActionId::AlignMiddle
        | ActionId::AlignBottom
        | ActionId::DistributeHorizontal
        | ActionId::DistributeVertical
        | ActionId::CycleConnectorCaps
        | ActionId::EditConnectorLabel
        | ActionId::NudgeLeft
        | ActionId::NudgeRight
        | ActionId::NudgeUp
        | ActionId::NudgeDown
        | ActionId::NudgeLeftFast
        | ActionId::NudgeRightFast
        | ActionId::NudgeUpFast
        | ActionId::NudgeDownFast
        | ActionId::BringForward
        | ActionId::SendBackward
        | ActionId::ToggleLock
        | ActionId::ToggleAspectLock
        | ActionId::UnlockAllMedia
        | ActionId::EditSelectedCard
        | ActionId::EnterSelection
        | ActionId::EscapeContext
        | ActionId::SelectNextSibling
        | ActionId::SelectPrevSibling
        | ActionId::Undo
        | ActionId::Redo
        | ActionId::ZoomReset
        | ActionId::ZoomIn
        | ActionId::ZoomOut
        | ActionId::ToggleUi
        | ActionId::OpenCommandPalette => SuccessToastPolicy::Silent,
    }
}

/// Evaluate whether a blocked/disabled action should emit a Feedback Delta toast.
#[must_use]
pub(crate) fn evaluate_disabled_toast(
    availability: ActionAvailability,
    source: InvocationSource,
) -> Option<ActionToast> {
    if source != InvocationSource::Shortcut {
        return None;
    }
    match availability {
        ActionAvailability::Disabled("action.reason_locked") => Some(ActionToast::blocked(
            "action.reason_locked",
            "Selection is locked",
        )),
        ActionAvailability::Disabled("toast.view_only") => {
            Some(ActionToast::blocked("toast.view_only", "View-only board"))
        }
        ActionAvailability::Enabled
        | ActionAvailability::Disabled(_)
        | ActionAvailability::Hidden => None,
    }
}

/// Evaluate the post-execution Feedback Delta toast from the exhaustive policy table.
#[must_use]
pub(crate) fn evaluate_success_toast(
    engine: &CanvasEngine,
    id: ActionId,
    effect: ActionEffect,
    source: InvocationSource,
) -> Option<ActionToast> {
    if effect == ActionEffect::Ignored {
        return None;
    }
    match success_toast_policy(id) {
        SuccessToastPolicy::Silent => None,
        SuccessToastPolicy::AmbientToggle if !source.is_non_toolbar() => None,
        SuccessToastPolicy::AmbientToggle => ambient_toggle_toast(engine, id),
        SuccessToastPolicy::ZeroPixel => zero_pixel_toast(id),
    }
}

const fn ambient_toggle_toast(engine: &CanvasEngine, id: ActionId) -> Option<ActionToast> {
    match id {
        ActionId::ToggleVimMode => Some(if engine.prefs.vim_mode {
            ActionToast::neutral("toast.vim_mode", Some("on"), "Vim mode on")
        } else {
            ActionToast::neutral("toast.vim_mode", Some("off"), "Vim mode off")
        }),
        ActionId::ToggleEraserMode
        | ActionId::SetEraserModePixel
        | ActionId::SetEraserModeStroke => Some(match engine.prefs.eraser_mode {
            EraserMode::VectorSplit => {
                ActionToast::neutral("toast.eraser_mode", Some("pixel"), "Pixel eraser")
            }
            EraserMode::WholeStroke => {
                ActionToast::neutral("toast.eraser_mode", Some("stroke"), "Stroke eraser")
            }
        }),
        _ => None,
    }
}

const fn zero_pixel_toast(id: ActionId) -> Option<ActionToast> {
    match id {
        ActionId::CopySelection => Some(ActionToast::neutral("toast.copied", None, "Copied")),
        ActionId::ExportFlightTrace => Some(ActionToast::neutral(
            "toast.trace_exported",
            None,
            "Flight trace exported",
        )),
        _ => None,
    }
}
