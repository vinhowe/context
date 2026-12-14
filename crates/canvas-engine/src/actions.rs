use crate::action_policy::read_only_availability;
pub use crate::action_policy::{ActionAvailability, format_chord};
use crate::action_toast::{
    ActionOutcome, InvocationSource, evaluate_disabled_toast, evaluate_success_toast,
};
#[path = "action_types.rs"]
mod types;
use crate::align::{AlignAxis, DistributeAxis, align_selection, distribute_selection};
use crate::clipboard::{copy_selection, cut_selection, paste_clipboard};
use crate::hierarchy::{
    can_group_selection, can_ungroup_selection, cycle_sibling, enter_selection, escape_context,
    group_selection, ungroup_selection,
};
use crate::select::{delete_selection, duplicate_selection, nudge_selection, reorder_selection};
use crate::selection_style::{
    PropertyState, mutate_selected_nodes, selected_aspect_lock, selected_media_lock,
    selected_style_target_ids,
};
use crate::widget::WidgetCreateSpec;
use crate::{CanvasEngine, ToolMode, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, EraserMode, Node, NodeId, NodeKind};
pub(crate) use types::SuccessToastPolicy;
pub use types::{
    ActionCheckKind, ActionCheckState, ActionDescriptor, ActionEffect, ActionId, ActionMeta,
};

macro_rules! action_registry {
    (@opt) => { None };
    (@opt $v:expr) => { Some($v) };
    (@u8) => { 0 };
    (@u8 $v:expr) => { $v };
    (@if_ro $id:ident, $pat:pat, $ro:expr) => {
        if matches!($id, $pat) {
            return $ro;
        }
    };
    (@if_ro $id:ident, $pat:pat,) => {};
    (@if_toast $id:ident, $pat:pat, $toast:ident) => {
        if matches!($id, $pat) {
            return SuccessToastPolicy::$toast;
        }
    };
    (@if_toast $id:ident, $pat:pat,) => {};
    ($(
        $variant:ident $(($arg:literal))? =>
            $key:expr, $copy:expr, $title:expr, $cat:expr, [$($kw:expr),* $(,)?]
            $(, chord = $chord:expr)?
            $(, ui = ($ui_key:expr, $ui_mods:expr))?
            $(, read_only = $ro:expr)?
            $(, toast = $toast:ident)?
            ;
    )*) => {
        pub const ALL_ACTIONS: &[ActionMeta] = &[
            $(
                ActionMeta {
                    id: ActionId::$variant $(($arg))?,
                    key: $key,
                    copy_id: $copy,
                    fallback_title: $title,
                    category: $cat,
                    keywords: &[$($kw),*],
                    default_chord: action_registry!(@opt $($chord)?),
                    ui_key_input: action_registry!(@opt $($ui_key)?),
                    ui_key_mods: action_registry!(@u8 $($ui_mods)?),
                },
            )*
        ];

        #[must_use]
        pub(crate) const fn is_action_read_only(id: ActionId) -> bool {
            $( action_registry!(@if_ro id, ActionId::$variant $(($arg))?, $($ro)?); )*
            false
        }

        #[must_use]
        pub(crate) const fn action_toast_policy(id: ActionId) -> SuccessToastPolicy {
            $( action_registry!(@if_toast id, ActionId::$variant $(($arg))?, $($toast)?); )*
            SuccessToastPolicy::Silent
        }
    };
}

action_registry! {
    ToolSelect => "tool.select", "action.tool_select", "Select Tool", "Tools",
        ["select", "pointer", "move", "cursor", "resize"], chord = "V";
    ToolHand => "tool.hand", "action.tool_hand", "Hand / Pan Tool", "Tools",
        ["hand", "pan", "grab", "scroll"], chord = "H", read_only = true;
    ToolText => "tool.text", "action.tool_text", "Loose Text Tool", "Tools",
        ["text", "type", "label", "loose", "typography"], chord = "T";
    ToolCard => "tool.card", "action.tool_card", "Card Tool", "Tools",
        ["card", "sticky", "note", "box", "add", "create"], chord = "S";
    ToolInk => "tool.ink", "action.tool_ink", "Ink Pen Tool", "Tools",
        ["pen", "draw", "pencil", "marker", "sketch", "write"], chord = "P";
    ToolHighlighter => "tool.highlighter", "action.tool_highlighter", "Highlighter Tool", "Tools",
        ["highlighter", "highlight", "marker", "translucent", "draw"], chord = "Shift+P";
    ToolEraser => "tool.eraser", "action.tool_eraser", "Eraser Tool", "Tools",
        ["erase", "rub", "delete", "clear", "remove"], chord = "E";
    ToolLasso => "tool.lasso", "action.tool_lasso", "Lasso Select Tool", "Tools",
        ["lasso", "freehand", "loop", "select", "circle"], chord = "L";
    ToolSection => "tool.section", "action.tool_section", "Section Tool", "Tools",
        ["section", "frame", "region", "container", "figjam"], chord = "Shift+S";
    ToolConnector => "tool.connector", "action.tool_connector", "Elbow Connector Tool", "Tools",
        ["connector", "arrow", "elbow", "line", "link", "edge"], chord = "A";
    ToolComment => "tool.comment", "action.tool_comment", "Comment Tool", "Tools",
        ["comment", "pin", "thread", "note", "feedback", "discuss", "review"], chord = "C";
    ToggleEraserMode => "eraser.toggle_mode", "action.toggle_eraser_mode", "Switch Eraser Mode", "Eraser",
        ["toggle", "switch", "eraser", "pixel", "vector", "split", "whole", "object", "stroke"],
        chord = "Shift+E", toast = AmbientToggle;
    SetEraserModePixel => "eraser.mode_pixel", "action.eraser_pixel", "Pixel eraser", "Eraser",
        ["eraser", "vector", "split", "precision", "partial", "pixel", "mode"],
        toast = AmbientToggle;
    SetEraserModeStroke => "eraser.mode_stroke", "action.eraser_stroke", "Stroke eraser", "Eraser",
        ["eraser", "whole", "object", "continuous", "stroke", "full", "mode"],
        toast = AmbientToggle;
    SelectPenPreset(0) => "pen.preset_1", "action.pen_preset_1", "Pen Size Preset 1", "Ink",
        ["fine", "thin", "small", "width", "size", "1"], chord = "1";
    SelectPenPreset(1) => "pen.preset_2", "action.pen_preset_2", "Pen Size Preset 2", "Ink",
        ["medium", "normal", "width", "size", "2"], chord = "2";
    SelectPenPreset(2) => "pen.preset_3", "action.pen_preset_3", "Pen Size Preset 3", "Ink",
        ["thick", "bold", "large", "width", "size", "3"], chord = "3";
    SelectEraserPreset(0) => "eraser.preset_1", "action.eraser_preset_1", "Eraser Radius Preset 1", "Eraser",
        ["small", "fine", "radius", "size", "1"], chord = "1";
    SelectEraserPreset(1) => "eraser.preset_2", "action.eraser_preset_2", "Eraser Radius Preset 2", "Eraser",
        ["medium", "radius", "size", "2"], chord = "2";
    SelectEraserPreset(2) => "eraser.preset_3", "action.eraser_preset_3", "Eraser Radius Preset 3", "Eraser",
        ["large", "big", "radius", "size", "3"], chord = "3";
    ToolSizeDecrease => "tool.size_decrease", "action.tool_size_decrease", "Decrease Pen / Eraser Size", "Tools",
        ["smaller", "thinner", "shrink", "width", "radius", "bracket"], chord = "[";
    ToolSizeIncrease => "tool.size_increase", "action.tool_size_increase", "Increase Pen / Eraser Size", "Tools",
        ["larger", "thicker", "bigger", "grow", "width", "radius", "bracket"], chord = "]";
    SelectAll => "edit.select_all", "action.select_all", "Select All", "Edit",
        ["all", "select", "every"], chord = "Mod+A", ui = ("a", 1);
    ClearSelection => "edit.clear_selection", "action.clear_selection", "Clear Selection", "Edit",
        ["deselect", "clear", "none", "escape"], chord = "Escape";
    DeleteSelection => "edit.delete_selection", "action.delete_selection", "Delete Selected", "Edit",
        ["delete", "remove", "trash", "backspace"], chord = "Backspace";
    DuplicateSelection => "edit.duplicate_selection", "action.duplicate_selection", "Duplicate Selected", "Edit",
        ["duplicate", "clone", "copy"], chord = "Mod+D", ui = ("d", 1);
    CopySelection => "edit.copy", "clipboard.copy", "Copy", "Edit",
        ["copy", "clipboard", "yank"], chord = "Mod+C", ui = ("c", 1), toast = ZeroPixel;
    CutSelection => "edit.cut", "clipboard.cut", "Cut", "Edit",
        ["cut", "clipboard", "move"], chord = "Mod+X", ui = ("x", 1);
    PasteSelection => "edit.paste", "clipboard.paste", "Paste", "Edit",
        ["paste", "clipboard", "insert"], chord = "Mod+V", ui = ("v", 1);
    GroupSelection => "arrange.group", "action.group_selection", "Group Selection", "Arrange",
        ["group", "combine", "bundle", "nest"], chord = "Mod+G", ui = ("g", 1);
    UngroupSelection => "arrange.ungroup", "action.ungroup_selection", "Ungroup Selection", "Arrange",
        ["ungroup", "split", "dissolve", "unparent"], chord = "Mod+Shift+G", ui = ("g", 3);
    AlignLeft => "arrange.align_left", "align.left", "Align Left", "Arrange",
        ["align", "left", "edge"];
    AlignCenter => "arrange.align_center", "align.center", "Align Horizontal Centers", "Arrange",
        ["align", "center", "horizontal", "middle"];
    AlignRight => "arrange.align_right", "align.right", "Align Right", "Arrange",
        ["align", "right", "edge"];
    AlignTop => "arrange.align_top", "align.top", "Align Top", "Arrange",
        ["align", "top", "edge"];
    AlignMiddle => "arrange.align_middle", "align.middle", "Align Vertical Centers", "Arrange",
        ["align", "middle", "vertical", "center"];
    AlignBottom => "arrange.align_bottom", "align.bottom", "Align Bottom", "Arrange",
        ["align", "bottom", "edge"];
    DistributeHorizontal => "arrange.distribute_horizontal", "distribute.horizontal", "Distribute Horizontally", "Arrange",
        ["distribute", "space", "horizontal", "even"];
    DistributeVertical => "arrange.distribute_vertical", "distribute.vertical", "Distribute Vertically", "Arrange",
        ["distribute", "space", "vertical", "even"];
    CycleConnectorCaps => "connector.cycle_caps", "action.cycle_connector_caps", "Cycle Connector Arrows", "Arrange",
        ["cycle", "toggle", "arrow", "arrowhead", "connector", "cap", "direction"];
    EditConnectorLabel => "connector.edit_label", "connector.edit_label", "Edit Connector Label", "Arrange",
        ["connector", "label", "text", "arrow", "rename"], chord = "Enter";
    BringForward => "arrange.bring_forward", "action.bring_forward", "Bring to Front", "Arrange",
        ["front", "forward", "top", "layer", "z"], chord = "Mod+]", ui = ("]", 1);
    SendBackward => "arrange.send_backward", "action.send_backward", "Send to Back", "Arrange",
        ["back", "backward", "bottom", "layer", "z"], chord = "Mod+[", ui = ("[", 1);
    ToggleLock => "arrange.toggle_lock", "action.toggle_lock", "Lock / Unlock", "Arrange",
        ["lock", "unlock", "pin", "freeze", "background", "media", "pdf"],
        chord = "Mod+Shift+L", ui = ("l", 3);
    ToggleAspectLock => "arrange.toggle_aspect_lock", "action.toggle_aspect_lock", "Lock / Unlock Aspect Ratio", "Arrange",
        ["aspect", "ratio", "proportions", "constrain", "lock", "resize", "media", "image", "pdf"];
    UnlockAllMedia => "arrange.unlock_all_media", "action.unlock_all_media", "Unlock All Media", "Arrange",
        ["unlock", "all", "media", "pdf", "unpin"];
    InsertWidget => "insert.widget", "action.insert_widget", "New Widget", "Insert",
        ["widget", "html", "interactive", "embed", "component", "new", "create"];
    InsertLiveFrame => "insert.live_frame", "action.insert_live_frame", "New Live App Frame", "Insert",
        ["live", "app", "frame", "url", "dev", "server", "localhost", "preview", "browser"];
    Undo => "edit.undo", "action.undo", "Undo", "Edit",
        ["revert", "back", "history"], chord = "Mod+Z", ui = ("z", 1);
    Redo => "edit.redo", "action.redo", "Redo", "Edit",
        ["forward", "history", "repeat"], chord = "Mod+Shift+Z", ui = ("z", 3);
    ZoomReset => "view.zoom_reset", "action.zoom_reset", "Zoom to 100%", "View",
        ["reset", "actual", "100%", "camera", "zoom"], chord = "Mod+0", ui = ("0", 1), read_only = true;
    ZoomFit => "view.zoom_fit", "action.zoom_fit", "Zoom to Fit", "View",
        ["fit", "all", "content", "overview", "center", "back", "lost", "camera", "zoom"],
        chord = "Shift+1", ui = ("1", 2), read_only = true;
    ZoomSelection => "view.zoom_selection", "action.zoom_selection", "Zoom to Selection", "View",
        ["fit", "selection", "focus", "frame", "camera", "zoom"],
        chord = "Shift+2", ui = ("2", 2), read_only = true;
    ZoomIn => "view.zoom_in", "action.zoom_in", "Zoom In", "View",
        ["magnify", "closer", "plus", "bigger"], chord = "Mod+=", ui = ("=", 1), read_only = true;
    ZoomOut => "view.zoom_out", "action.zoom_out", "Zoom Out", "View",
        ["farther", "minus", "smaller"], chord = "Mod+-", ui = ("-", 1), read_only = true;
    ToggleVimMode => "editor.toggle_vim_mode", "action.toggle_vim_mode", "Vim mode", "Editor",
        ["toggle", "vim", "modal", "normal", "insert", "keybinds", "keyboard"],
        toast = AmbientToggle;
    ToggleUi => "view.toggle_ui", "action.toggle_ui", "Show/Hide UI", "View",
        ["ui", "chrome", "hide", "show", "toolbar", "zen", "focus", "clean"],
        chord = "Mod+\\", ui = ("\\", 1), read_only = true;
    ToggleCommentsVisibility => "view.toggle_comments", "action.toggle_comments", "Show/Hide Comments", "View",
        ["comments", "pins", "hide", "show", "toggle", "annotations"],
        chord = "Shift+C", ui = ("c", 2), read_only = true, toast = AmbientToggle;
    ToggleCommentsPanel => "view.comments_panel", "action.comments_panel", "Comments Sidebar", "View",
        ["comments", "sidebar", "drawer", "panel", "threads", "list"],
        read_only = true;
    OpenCommandPalette => "ui.command_palette", "action.command_palette", "Command Palette", "View",
        ["search", "quick", "actions", "commands", "find", "menu"],
        chord = "Mod+K", ui = ("k", 1), read_only = true;
    ExportFlightTrace => "dev.export_trace", "action.export_trace", "Export Flight Trace", "Board",
        ["debug", "bug", "repro", "trace", "flight", "recorder"], toast = ZeroPixel;
}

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
        ActionId::ToggleCommentsVisibility => Some(ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked: engine.comments_visible(),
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
    if engine.action_context.read_only
        && let Some(blocked) = read_only_availability(id)
    {
        return blocked;
    }
    match id {
        ActionId::Undo if !engine.undo.can_undo() => {
            ActionAvailability::Disabled("action.reason_nothing_to_undo")
        }
        ActionId::Redo if !engine.undo.can_redo() => {
            ActionAvailability::Disabled("action.reason_nothing_to_redo")
        }
        ActionId::ToolSizeDecrease | ActionId::ToolSizeIncrease
            if !matches!(
                engine.tool_mode,
                ToolMode::Ink | ToolMode::Highlighter | ToolMode::Eraser
            ) =>
        {
            ActionAvailability::Disabled("action.reason_requires_draw_tool")
        }
        ActionId::SelectPenPreset(_)
            if !matches!(engine.tool_mode, ToolMode::Ink | ToolMode::Highlighter) =>
        {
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
        ActionId::ClearSelection | ActionId::ZoomSelection if engine.selection.is_empty() => {
            ActionAvailability::Disabled("action.reason_requires_selection")
        }
        _ => ActionAvailability::Enabled,
    }
}

impl CanvasEngine {
    /// Execute an action through the unified engine choke point with an explicit `InvocationSource`,
    /// recording MRU recency and evaluating the Feedback Delta toast policy in one place.
    pub fn execute_action_with_source(
        &mut self,
        id: ActionId,
        viewport: Vec2,
        source: InvocationSource,
    ) -> ActionOutcome {
        let availability = action_availability(self, id);
        if !matches!(availability, ActionAvailability::Enabled) {
            let toast = evaluate_disabled_toast(availability, source);
            return ActionOutcome::new(ActionEffect::Ignored, toast, false);
        }
        let prev_prefs = self.prefs.clone();
        let effect = apply_action(self, id, viewport);
        let prefs_changed = self.prefs != prev_prefs;
        if effect != ActionEffect::Ignored && id != ActionId::OpenCommandPalette {
            self.record_action_mru(id);
        }
        let toast = evaluate_success_toast(self, id, effect, source);
        ActionOutcome::new(effect, toast, prefs_changed)
    }

    /// Execute an action through the unified engine choke point and record MRU recency.
    pub fn run_action(&mut self, id: ActionId, viewport: Vec2) -> ActionEffect {
        self.execute_action_with_source(id, viewport, InvocationSource::Toolbar)
            .effect_kind
    }

    /// Fuzzy-search & rank all non-hidden actions by query match, availability, and MRU recency.
    #[must_use]
    pub fn search_actions(&self, query: &str, is_apple: bool) -> Vec<ActionDescriptor> {
        search_actions_impl(self, query, is_apple)
    }
}

fn apply_action(engine: &mut CanvasEngine, id: ActionId, viewport: Vec2) -> ActionEffect {
    match id {
        ActionId::ToolSelect => engine.set_tool_mode(ToolMode::Select),
        ActionId::ToolHand => engine.set_tool_mode(ToolMode::Hand),
        ActionId::ToolText => engine.set_tool_mode(ToolMode::Text),
        ActionId::ToolCard => engine.set_tool_mode(ToolMode::Card),
        ActionId::ToolInk => engine.set_tool_mode(ToolMode::Ink),
        ActionId::ToolHighlighter => engine.set_tool_mode(ToolMode::Highlighter),
        ActionId::ToolEraser => engine.set_tool_mode(ToolMode::Eraser),
        ActionId::ToolLasso => engine.set_tool_mode(ToolMode::Lasso),
        ActionId::ToolSection => engine.set_tool_mode(ToolMode::Section),
        ActionId::ToolConnector => engine.set_tool_mode(ToolMode::Connector),
        ActionId::ToolComment => {
            engine.set_tool_mode(ToolMode::Comment);
            engine.set_comments_visible(true);
        }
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
        ActionId::SelectPenPreset(idx) if engine.tool_mode == ToolMode::Highlighter => {
            engine.prefs.select_highlighter_preset(idx);
        }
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
        ActionId::ZoomReset => engine.zoom_to_actual_size(viewport),
        ActionId::ZoomFit => {
            let _ = engine.fit_to_content(viewport);
        }
        ActionId::ZoomSelection => {
            let _ = engine.fit_to_selection(viewport);
        }
        ActionId::ZoomIn => engine.zoom_center(viewport, 1.28),
        ActionId::ZoomOut => engine.zoom_center(viewport, 1.0 / 1.28),
        ActionId::ToggleVimMode => {
            engine.prefs.vim_mode = !engine.prefs.vim_mode;
        }
        ActionId::ToggleUi => return ActionEffect::ToggleUi,
        ActionId::ToggleCommentsVisibility => {
            engine.comment_visibility = engine.comment_visibility.toggled();
        }
        ActionId::ToggleCommentsPanel => return ActionEffect::ToggleCommentsPanel,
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
                .filter(|n| !n.is_locked() && !n.is_comment())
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
        ActionId::CycleConnectorCaps => engine.cycle_selection_connector_caps(),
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
    mutate_selected_nodes(
        engine,
        |n| matches!(n.kind, NodeKind::Media { .. }),
        |_, next| {
            if let NodeKind::Media { is_locked, .. } = &mut next.kind {
                *is_locked = next_locked;
            }
            true
        },
    );
}

fn toggle_selection_aspect_lock(engine: &mut CanvasEngine) {
    let Some(state) = selected_aspect_lock(engine) else {
        return;
    };
    let next_locked = !matches!(state, PropertyState::Same(true));
    mutate_selected_nodes(
        engine,
        |n| !n.is_locked() && n.supports_aspect_lock(),
        |_, next| {
            next.set_aspect_locked(next_locked);
            true
        },
    );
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
    if engine.dispatch(&Command::update(updated)).is_ok() {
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

fn insert_centered_widget(
    engine: &mut CanvasEngine,
    viewport: Vec2,
    size: Vec2,
    spec: WidgetCreateSpec,
) {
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
    let bounds = Rect::new(
        center.x - size.x * 0.5,
        center.y - size.y * 0.5,
        size.x,
        size.y,
    );
    if let Ok(id) = engine.create_widget(bounds, spec) {
        engine.selection.clear();
        engine.selection.insert(id);
        engine.set_tool_mode(ToolMode::Select);
    }
}

fn insert_starter_widget(engine: &mut CanvasEngine, viewport: Vec2) {
    insert_centered_widget(
        engine,
        viewport,
        Vec2::new(280.0, 180.0),
        WidgetCreateSpec {
            bundle_id: "starter.counter".to_owned(),
            title: Some("Counter Widget".to_owned()),
            html: Some(STARTER_WIDGET_HTML.to_owned()),
            state_json: "{\"count\":0}".to_owned(),
            summary: Some("Count: 0".to_owned()),
        },
    );
}

fn insert_live_app_frame(engine: &mut CanvasEngine, viewport: Vec2) {
    insert_centered_widget(
        engine,
        viewport,
        Vec2::new(390.0, 700.0),
        WidgetCreateSpec {
            bundle_id: "app.frame".to_owned(),
            title: None,
            html: None,
            state_json: "{\"url\":\"\"}".to_owned(),
            summary: None,
        },
    );
}

fn adjust_active_tool_size(engine: &mut CanvasEngine, dir: f32) {
    engine.prefs.nudge_brush_size(engine.tool_mode.to_u8(), dir);
}

fn search_actions_impl(
    engine: &CanvasEngine,
    query: &str,
    is_apple: bool,
) -> Vec<ActionDescriptor> {
    let q = query.trim().trim_start_matches('>').trim().to_lowercase();
    let mut scored: Vec<(i32, usize, ActionDescriptor)> = Vec::with_capacity(ALL_ACTIONS.len());

    for (order, meta) in ALL_ACTIONS.iter().enumerate() {
        if engine.action_context.read_only && !meta.id.is_allowed_in_read_only() {
            continue;
        }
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
