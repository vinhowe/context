use super::ContextAction;
use super::overlay::selection_world_box;
use crate::CanvasEngine;
use crate::actions::{ActionId, context_action_for};
use crate::geometry::{
    hit_test_context_menu_node_with_layout, selectable_unit_for, world_to_node_local,
};
use crate::selection_style::{PropertyState, selected_aspect_lock, selected_media_lock};
use crate::state::ToolState;
use crate::widget_header::hit_visible_widget_header_part;
use canvas_math::Vec2;

/// Project contextual actions from `ActionRegistry` for the current selection (or empty canvas).
#[must_use]
pub fn selection_context_actions(engine: &CanvasEngine, is_apple: bool) -> Vec<ContextAction> {
    let mut out = Vec::new();
    let specs: &[(ActionId, bool)] = if engine.selection.is_empty() {
        &[
            (ActionId::ToolCard, false),
            (ActionId::ToolSection, false),
            (ActionId::SelectAll, false),
            (ActionId::Undo, false),
            (ActionId::Redo, false),
            (ActionId::ZoomFit, false),
            (ActionId::ZoomReset, false),
        ]
    } else {
        &[
            (ActionId::EditSelectedCard, false),
            (ActionId::EditConnectorLabel, false),
            (ActionId::GroupSelection, false),
            (ActionId::UngroupSelection, false),
            (ActionId::CycleConnectorCaps, false),
            (ActionId::ToggleLock, false),
            (ActionId::ToggleAspectLock, false),
            (ActionId::DuplicateSelection, false),
            (ActionId::BringForward, false),
            (ActionId::SendBackward, false),
            (ActionId::DeleteSelection, true),
        ]
    };
    for &(id, destructive) in specs {
        if let Some(mut action) = context_action_for(engine, id, is_apple, destructive) {
            if id == ActionId::ToggleLock {
                let (copy_id, title) = match selected_media_lock(engine) {
                    Some(PropertyState::Same(true)) => ("action.unlock_selection", "Unlock"),
                    _ => ("action.lock_selection", "Lock"),
                };
                copy_id.clone_into(&mut action.copy_id);
                title.clone_into(&mut action.fallback_title);
            } else if id == ActionId::ToggleAspectLock {
                let (copy_id, title) = match selected_aspect_lock(engine) {
                    Some(PropertyState::Same(true)) => {
                        ("action.unlock_aspect_ratio", "Unlock aspect ratio")
                    }
                    _ => ("action.lock_aspect_ratio", "Lock aspect ratio"),
                };
                copy_id.clone_into(&mut action.copy_id);
                title.clone_into(&mut action.fallback_title);
            }
            out.push(action);
        }
    }
    out
}

impl CanvasEngine {
    /// Prepare selection & return the canonical Rust context menu at `screen` (Web right-click & iPad long-press).
    pub fn prepare_context_menu_at(&mut self, screen: Vec2, is_apple: bool) -> Vec<ContextAction> {
        if screen.is_finite() {
            if matches!(self.tool, ToolState::EditingText { .. }) {
                self.end_editing();
            }
            if matches!(self.tool, ToolState::InteractingWidget { .. }) {
                self.end_widget_interaction();
            }
            let world = self.camera.screen_to_world(screen);
            if crate::is_bounded_world(world) {
                let target_id = hit_visible_widget_header_part(self, world)
                    .map(|(id, _)| {
                        selectable_unit_for(&self.sync.view_doc, &id, self.entered_group.as_ref())
                    })
                    .or_else(|| {
                        hit_test_context_menu_node_with_layout(
                            &self.sync.view_doc,
                            &self.sync.text,
                            world,
                            (self.camera.zoom, self.entered_group.as_ref()),
                            Some(self.layout_hook()),
                        )
                    });
                if let Some(target_id) = target_id {
                    if !self.selection.contains(&target_id) {
                        self.selection.clear();
                        self.selection.insert(target_id);
                    }
                } else {
                    let in_selection_box = selection_world_box(self).is_some_and(|(b, rot)| {
                        let local = world_to_node_local(world, b, rot);
                        local.x >= 0.0
                            && local.x <= b.width
                            && local.y >= 0.0
                            && local.y <= b.height
                    });
                    if !in_selection_box {
                        self.selection.clear();
                    }
                }
            }
        }
        selection_context_actions(self, is_apple)
    }
}
