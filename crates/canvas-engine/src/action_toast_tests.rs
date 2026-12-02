use crate::action_toast::evaluate_disabled_toast;
use crate::actions::ActionAvailability;
use crate::{
    ActionId, ActionToast, CanvasEngine, InvocationSource, KeyPress, MOD_PRIMARY, MOD_SHIFT,
    ToastTone,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::BoardId;

const VP: Vec2 = Vec2::new(1280.0, 800.0);

#[test]
fn ambient_vim_toggle_emits_stateful_toast_for_palette_and_shortcut_but_not_toolbar() {
    let mut engine = CanvasEngine::new(BoardId("toast-vim".to_owned()));

    let on =
        engine.execute_action_with_source(ActionId::ToggleVimMode, VP, InvocationSource::Palette);
    assert!(on.handled);
    assert_eq!(
        on.toast,
        Some(ActionToast {
            copy_id: "toast.vim_mode",
            variant: Some("on"),
            fallback: "Vim mode on",
            tone: ToastTone::Neutral,
        })
    );

    let off =
        engine.execute_action_with_source(ActionId::ToggleVimMode, VP, InvocationSource::Shortcut);
    assert!(off.handled);
    assert_eq!(
        off.toast,
        Some(ActionToast {
            copy_id: "toast.vim_mode",
            variant: Some("off"),
            fallback: "Vim mode off",
            tone: ToastTone::Neutral,
        })
    );

    let toolbar =
        engine.execute_action_with_source(ActionId::ToggleVimMode, VP, InvocationSource::Toolbar);
    assert!(toolbar.handled);
    assert_eq!(toolbar.toast, None);
}

#[test]
fn ambient_eraser_mode_toggles_toast_off_toolbar_and_stay_silent_on_toolbar() {
    let mut engine = CanvasEngine::new(BoardId("toast-eraser".to_owned()));

    let stroke = engine.handle_key_down(
        &KeyPress {
            key: "E",
            code: "KeyE",
            mods: MOD_SHIFT,
            now_ms: 100,
        },
        VP,
    );
    assert!(stroke.handled);
    assert_eq!(
        stroke.toast,
        Some(ActionToast {
            copy_id: "toast.eraser_mode",
            variant: Some("stroke"),
            fallback: "Stroke eraser",
            tone: ToastTone::Neutral,
        })
    );

    let pixel = engine.execute_action_with_source(
        ActionId::SetEraserModePixel,
        VP,
        InvocationSource::Palette,
    );
    assert!(pixel.handled);
    assert_eq!(
        pixel.toast,
        Some(ActionToast {
            copy_id: "toast.eraser_mode",
            variant: Some("pixel"),
            fallback: "Pixel eraser",
            tone: ToastTone::Neutral,
        })
    );

    let toolbar = engine.execute_action_with_source(
        ActionId::SetEraserModeStroke,
        VP,
        InvocationSource::Toolbar,
    );
    assert!(toolbar.handled);
    assert_eq!(toolbar.toast, None);
}

#[test]
fn zero_pixel_clipboard_copy_and_trace_export_toast_for_every_source() {
    let mut engine = CanvasEngine::new(BoardId("toast-zero-pixel".to_owned()));
    let cid = engine
        .create_card(Rect::new(40.0, 40.0, 200.0, 120.0), "Hello")
        .expect("create card");

    // Empty selection copy -> silent (ignored)
    let empty_copy =
        engine.execute_action_with_source(ActionId::CopySelection, VP, InvocationSource::Shortcut);
    assert!(!empty_copy.handled);
    assert_eq!(empty_copy.toast, None);

    // Selected card copy -> always toasts across all sources
    engine.selection.insert(cid);
    for source in [
        InvocationSource::Shortcut,
        InvocationSource::Palette,
        InvocationSource::Menu,
        InvocationSource::Toolbar,
    ] {
        let copied = engine.execute_action_with_source(ActionId::CopySelection, VP, source);
        assert!(copied.handled);
        assert_eq!(
            copied.toast,
            Some(ActionToast {
                copy_id: "toast.copied",
                variant: None,
                fallback: "Copied",
                tone: ToastTone::Neutral,
            })
        );
    }

    // Export flight trace -> always toasts across all sources
    for source in [InvocationSource::Toolbar, InvocationSource::Palette] {
        let trace = engine.execute_action_with_source(ActionId::ExportFlightTrace, VP, source);
        assert_eq!(trace.effect, "export_trace");
        assert_eq!(
            trace.toast,
            Some(ActionToast {
                copy_id: "toast.trace_exported",
                variant: None,
                fallback: "Flight trace exported",
                tone: ToastTone::Neutral,
            })
        );
    }
}

#[test]
fn blocked_policy_toasts_locked_guard_only_and_keeps_empty_undo_silent() {
    let mut engine = CanvasEngine::new(BoardId("toast-blocked".to_owned()));

    // Empty undo/redo via shortcut must NEVER spam a toast (Figma-faithful)
    let undo_empty = engine.handle_key_down(
        &KeyPress {
            key: "z",
            code: "KeyZ",
            mods: MOD_PRIMARY,
            now_ms: 100,
        },
        VP,
    );
    assert!(!undo_empty.handled);
    assert_eq!(undo_empty.toast, None);

    let redo_empty = engine.handle_key_down(
        &KeyPress {
            key: "z",
            code: "KeyZ",
            mods: MOD_PRIMARY | MOD_SHIFT,
            now_ms: 120,
        },
        VP,
    );
    assert!(!redo_empty.handled);
    assert_eq!(redo_empty.toast, None);

    // Locked-guard disabled reason emits blocked toast on Shortcut only
    assert_eq!(
        evaluate_disabled_toast(
            ActionAvailability::Disabled("action.reason_locked"),
            InvocationSource::Shortcut,
        ),
        Some(ActionToast {
            copy_id: "action.reason_locked",
            variant: None,
            fallback: "Selection is locked",
            tone: ToastTone::Blocked,
        })
    );
    assert_eq!(
        evaluate_disabled_toast(
            ActionAvailability::Disabled("action.reason_locked"),
            InvocationSource::Toolbar,
        ),
        None
    );
    assert_eq!(
        evaluate_disabled_toast(
            ActionAvailability::Disabled("action.reason_nothing_to_undo"),
            InvocationSource::Shortcut,
        ),
        None
    );
}

#[test]
fn spatial_tool_zoom_and_direct_mutation_actions_never_toast() {
    let mut engine = CanvasEngine::new(BoardId("toast-silent".to_owned()));
    let c1 = engine
        .create_card(Rect::new(20.0, 20.0, 180.0, 100.0), "A")
        .expect("card 1");
    let c2 = engine
        .create_card(Rect::new(240.0, 20.0, 180.0, 100.0), "B")
        .expect("card 2");
    engine.selection.insert(c1);
    engine.selection.insert(c2);

    let silent_actions = [
        ActionId::ToolSelect,
        ActionId::ToolHand,
        ActionId::ToolText,
        ActionId::ToolCard,
        ActionId::ToolInk,
        ActionId::SelectPenPreset(2),
        ActionId::ToolSizeIncrease,
        ActionId::ToolSizeDecrease,
        ActionId::ToolEraser,
        ActionId::SelectEraserPreset(0),
        ActionId::ToolLasso,
        ActionId::ToolSection,
        ActionId::ToolConnector,
        ActionId::ZoomIn,
        ActionId::ZoomOut,
        ActionId::ZoomReset,
        ActionId::AlignLeft,
        ActionId::NudgeRight,
        ActionId::DuplicateSelection,
        ActionId::GroupSelection,
        ActionId::UngroupSelection,
        ActionId::BringForward,
        ActionId::SendBackward,
        ActionId::CutSelection,
        ActionId::PasteSelection,
        ActionId::DeleteSelection,
        ActionId::Undo,
        ActionId::Redo,
        ActionId::ToggleUi,
        ActionId::OpenCommandPalette,
    ];

    for action in silent_actions {
        for source in [InvocationSource::Shortcut, InvocationSource::Palette] {
            let outcome = engine.execute_action_with_source(action, VP, source);
            assert_eq!(
                outcome.toast, None,
                "action {action:?} from {source:?} must stay silent"
            );
        }
    }
}

#[test]
fn mod_backslash_toggles_ui_even_while_editing_text() {
    use crate::keymap::{KeyPress, MOD_PRIMARY};
    use canvas_math::Rect;

    let mut engine = CanvasEngine::new(BoardId("toggle-ui".to_owned()));
    let id = engine
        .create_card(Rect::new(40.0, 40.0, 220.0, 120.0), "Hello")
        .unwrap();
    assert!(engine.begin_editing_node(&id).is_some());

    let out = engine.handle_key_down(
        &KeyPress {
            key: "\\",
            code: "Backslash",
            mods: MOD_PRIMARY,
            now_ms: 100,
        },
        VP,
    );
    assert!(out.handled);
    assert_eq!(out.effect, "toggle_ui");
    assert_eq!(out.action_id, Some("view.toggle_ui"));
}
