//! Headless sans-IO canvas engine: pure command resolution, exhaustive tool state machine,
//! zero-copy GPU draw buffer preparation, Flight Recorder, authoritative sync client,
//! and Semantic Tree projection.

mod actions;
mod connector;
mod editing;
mod ephemeral;
mod ephemeral_draft;
mod ephemeral_peer;
mod ephemeral_spring;
#[cfg(test)]
mod ephemeral_tests;
mod eraser;
mod frame;
mod geometry;
mod hierarchy;
mod ink;
mod keymap;
mod presence;
mod resolve;
mod scene;
mod select;
mod selection_style;
mod semantic;
mod state;

use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, CardStyle, ClientId, ClientKind, Command, ConnectorCap, InputEvent, Node,
    NodeId, NodeKind, Rejection, SemanticTree, StylusSample, SyncClientMsg, SyncServerMsg,
    TextAlign, TextFont, ToolPreferences,
};
use canvas_sync::{BoardDoc, InvariantViolation, SyncClient, UndoStack, Utf16Splice};
use eraser::{begin_erase, cancel_erase, finalize_erase_patch, sweep_erase};
use ink::{begin_wet_stroke, finalize_wet_stroke, push_wet_sample};
use presence::PeerTracker;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub use actions::{ActionCheckKind, ActionCheckState, ActionDescriptor, ActionEffect, ActionId};
pub use editing::{EditSessionView, RenderedCard, VisibleSection};
pub use frame::{
    FrameScratch, GpuFrame, INK_FLOATS_PER_BATCH, INK_FLOATS_PER_SEGMENT, RECT_FLOATS_PER_INSTANCE,
};
pub use keymap::{KeyOutcome, KeyPress, MOD_ALT, MOD_PRIMARY, MOD_SHIFT, SpringHold};
pub use presence::{PresenceStep, ScreenPeerPresence};
pub use resolve::resolve_command;
pub use select::{
    ConnectorHandlesView, ContextAction, ScreenBox, ScreenHandle, ScreenSnapGuide,
    SelectionOverlayView,
};
pub use selection_style::{
    ConnectorStyleView, InkStyleView, PropertyState, SectionStyleView, TextStyleView,
};
pub use semantic::project_semantic_tree;
pub use state::{
    ActiveErase, InputModality, ResizeHandle, SnapGuide, ToolMode, ToolState, WetInkStroke,
};

const MAX_FLIGHT_RECORDER_EVENTS: usize = 2_048;
const MAX_ACTION_MRU: usize = 32;

/// Headless, deterministic canvas session owning truth, sync state, camera, undo, and GPU scratch buffers.
#[derive(Debug)]
pub struct CanvasEngine {
    pub sync: SyncClient,
    pub camera: Camera,
    pub tool_mode: ToolMode,
    pub previous_tool: ToolMode,
    pub tool: ToolState,
    pub selection: BTreeSet<NodeId>,
    pub(crate) entered_group: Option<NodeId>,
    pub(crate) hovered_node: Option<NodeId>,
    pub(crate) hover_screen: Option<Vec2>,
    pub(crate) hover_mods: u8,
    pub(crate) input_modality: InputModality,
    pub prefs: ToolPreferences,
    pub undo: UndoStack,
    pub(crate) space_pan_active: bool,
    pub(crate) spring_hold: Option<SpringHold>,
    peers: PeerTracker,
    action_mru: Vec<ActionId>,
    next_id_seq: u64,
    next_gesture_id: u64,
    active_gesture_id: Option<u64>,
    flight_recorder: VecDeque<InputEvent>,
    scratch: FrameScratch,
}

impl CanvasEngine {
    #[must_use]
    pub fn new(board_id: BoardId) -> Self {
        Self::with_client(
            board_id,
            ClientId("local".to_owned()),
            "Local".to_owned(),
            false,
        )
    }

    #[must_use]
    pub fn with_client(
        board_id: BoardId,
        client_id: ClientId,
        display_name: String,
        is_agent: bool,
    ) -> Self {
        Self {
            sync: SyncClient::new(board_id, client_id, display_name, is_agent),
            camera: Camera::default(),
            tool_mode: ToolMode::Select,
            previous_tool: ToolMode::Eraser,
            tool: ToolState::Idle,
            selection: BTreeSet::new(),
            entered_group: None,
            hovered_node: None,
            hover_screen: None,
            hover_mods: 0,
            input_modality: InputModality::default(),
            prefs: ToolPreferences::default(),
            undo: UndoStack::default(),
            space_pan_active: false,
            spring_hold: None,
            peers: PeerTracker::default(),
            action_mru: Vec::with_capacity(MAX_ACTION_MRU),
            next_id_seq: 1,
            next_gesture_id: 1,
            active_gesture_id: None,
            flight_recorder: VecDeque::with_capacity(MAX_FLIGHT_RECORDER_EVENTS),
            scratch: FrameScratch::default(),
        }
    }

    /// Borrow the current optimistic board document (`SyncClient::view_doc`).
    #[must_use]
    pub const fn doc(&self) -> &BoardDoc {
        &self.sync.view_doc
    }

    pub(crate) const fn effective_scene(&self) -> scene::EffectiveScene<'_> {
        scene::EffectiveScene::live(&self.sync.view_doc, &self.tool, &self.peers)
    }

    /// Update client identity before opening a sync connection so generated node/op IDs are unique.
    pub fn set_client_identity(
        &mut self,
        client_id: ClientId,
        display_name: String,
        client_kind: ClientKind,
    ) {
        self.sync.text.set_client_id(&client_id);
        self.sync.client_id = client_id;
        self.sync.display_name = display_name;
        self.sync.client_kind = client_kind;
    }

    /// Notify the sync engine that the WebSocket transport connected (queues `Hello` + pending ops).
    pub fn sync_connected(&mut self) {
        self.sync.on_connected();
    }

    /// Notify the sync engine that the WebSocket transport disconnected (retains offline queue).
    pub fn sync_disconnected(&mut self) {
        self.sync.on_disconnected();
        self.peers.clear();
    }

    /// Drain outbound sync protocol messages ready for transport transmission.
    pub fn drain_sync_outbox(&mut self) -> Vec<SyncClientMsg> {
        self.sync.drain_outbox()
    }

    /// Apply an incoming server sync message, preserving any active Focus-Swap caret on text merges
    /// and handing off remote ephemeral gestures cleanly when their durable `Committed` patch arrives.
    pub fn receive_sync_msg(&mut self, msg: SyncServerMsg) -> bool {
        match msg {
            SyncServerMsg::PeerPresence { peers } => {
                self.peers
                    .apply_peers(peers, &self.sync.client_id, Some(&self.sync.view_doc));
                true
            }
            SyncServerMsg::Committed {
                server_seq,
                op_id,
                ops,
                agent_turn,
            } => {
                let remote_peer =
                    (op_id.client != self.sync.client_id).then(|| op_id.client.clone());
                let changed = self.sync.receive_server_msg(SyncServerMsg::Committed {
                    server_seq,
                    op_id,
                    ops,
                    agent_turn,
                });
                if changed && let Some(cid) = remote_peer {
                    self.peers.on_peer_committed(&cid);
                }
                changed
            }
            SyncServerMsg::TextUpdate { update_b64, .. } => {
                if let ToolState::EditingText {
                    node_id,
                    caret_utf16,
                } = &mut self.tool
                    && let Some(text_key) = self
                        .sync
                        .view_doc
                        .nodes
                        .get(node_id)
                        .and_then(editing::card_text_key)
                        .map(str::to_owned)
                    && let Ok((changed, next_caret)) = self.sync.text.import_b64_preserving_caret(
                        &update_b64,
                        &text_key,
                        *caret_utf16,
                    )
                {
                    *caret_utf16 = next_caret;
                    return changed;
                }
                self.sync.text.import_b64(&update_b64).unwrap_or(false)
            }
            other => self.sync.receive_server_msg(other),
        }
    }

    /// Hit-test a card at `screen_pos` and enter Focus-Swap editing with exact caret placement.
    pub fn begin_editing_at(&mut self, screen_pos: Vec2) -> Option<EditSessionView> {
        editing::begin_editing_at(self, screen_pos)
    }

    /// Enter Focus-Swap editing on `node_id` directly (e.g. immediately after creating a card).
    pub fn begin_editing_node(&mut self, node_id: &NodeId) -> Option<EditSessionView> {
        editing::begin_editing_node(self, node_id)
    }

    /// Exit Focus-Swap editing back to `ToolState::Idle` (auto-deleting empty loose text).
    pub fn end_editing(&mut self) {
        editing::end_editing(self);
    }

    /// Update pointer hover hit-test for selection handles & loose-text outlines.
    pub fn update_hover_screen(&mut self, screen: Vec2) {
        select::update_hover(self, screen, 0);
    }

    /// Pointer down in `Select` (`V`) or `Text` (`T`) mode with optional `Shift` modifier.
    pub fn select_pointer_down(&mut self, screen: Vec2, shift: bool) {
        let mods = if shift { MOD_SHIFT } else { 0 };
        select::pointer_down(self, screen, mods);
    }

    /// Pointer down in `Select` / `Text` / `Lasso` / `Section` / `Connector` mode with full modifier bitmask
    /// (`MOD_PRIMARY` = deep-select, `MOD_SHIFT` = additive/toggle, `MOD_ALT` = alternate).
    pub fn select_pointer_down_mods(&mut self, screen: Vec2, mods: u8) {
        select::pointer_down(self, screen, mods);
    }

    /// Pointer move in `Select` (`V`) or `Text` (`T`) mode with optional `Shift` modifier.
    pub fn select_pointer_move(&mut self, screen: Vec2, shift: bool) {
        let mods = if shift { MOD_SHIFT } else { 0 };
        select::pointer_move(self, screen, mods);
    }

    /// Pointer up in `Select` (`V`) or `Text` (`T`) mode (commits drag/resize/rotate/text atomically).
    pub fn select_pointer_up(&mut self, screen: Vec2) {
        self.active_gesture_id = None;
        select::pointer_up(self, screen);
    }

    /// Project selection box, 4 corner resize handles, adaptive rotation handle, hover outline, marquee, & snap guides.
    #[must_use]
    pub fn selection_overlay(&self) -> SelectionOverlayView {
        select::project_selection_overlay(self)
    }

    /// Current primary pointing modality reported by the host platform.
    #[must_use]
    pub const fn input_modality(&self) -> InputModality {
        self.input_modality
    }

    /// Update the host platform's primary pointing modality (`Fine` = mouse/trackpad, `Coarse` = touch).
    pub fn set_input_modality(&mut self, modality: InputModality) {
        self.input_modality = modality;
    }

    pub fn set_selection_font(&mut self, font: TextFont) {
        selection_style::set_selected_font(self, font);
    }

    pub fn set_selection_align(&mut self, align: TextAlign) {
        selection_style::set_selected_align(self, align);
    }

    pub fn adjust_selection_font_size(&mut self, delta_px: f64) {
        selection_style::adjust_selected_font_size(self, delta_px);
    }

    pub fn set_selection_ink_color(&mut self, color: Oklch) {
        selection_style::set_selected_ink_color(self, color);
    }

    pub fn adjust_selection_ink_width(&mut self, delta: f32) {
        selection_style::adjust_selected_ink_width(self, delta);
    }

    pub fn set_section_title(&mut self, node_id: &NodeId, title: &str) -> bool {
        hierarchy::set_section_title(self, node_id, title)
    }

    pub fn set_selection_section_fill(&mut self, color: Oklch) {
        selection_style::set_selection_section_fill(self, color);
    }

    pub fn set_selection_connector_color(&mut self, color: Oklch) {
        selection_style::set_selection_connector_color(self, color);
    }

    pub fn adjust_selection_connector_width(&mut self, delta: f32) {
        selection_style::adjust_selection_connector_width(self, delta);
    }

    pub fn set_selection_connector_caps(&mut self, start_cap: ConnectorCap, end_cap: ConnectorCap) {
        selection_style::set_selection_connector_caps(self, start_cap, end_cap);
    }

    pub fn cycle_selection_connector_caps(&mut self) {
        selection_style::cycle_selection_connector_caps(self);
    }

    /// Project all visible `FigJam` Sections with header pill screen geometry.
    #[must_use]
    pub fn visible_sections(&self, viewport: Vec2) -> Vec<VisibleSection> {
        editing::visible_sections(self, viewport)
    }

    /// Prepare selection at `screen` and return canonical context-menu actions from `ActionRegistry`.
    pub fn prepare_context_menu_at(&mut self, screen: Vec2, is_apple: bool) -> Vec<ContextAction> {
        select::prepare_context_menu_at(self, screen, is_apple)
    }

    /// Unified pointer down routing across all tools (`Hand`/`Space`/middle-pan, `Select`, `Text`, `Lasso`, `Section`, `Connector`, `Ink`, `Eraser`).
    pub fn pointer_down_unified(&mut self, sample: StylusSample, shift: bool, force_pan: bool) {
        let mods = if shift { MOD_SHIFT } else { 0 };
        self.pointer_down_unified_mods(sample, mods, force_pan);
    }

    /// Unified pointer down routing with full modifier bitmask (`MOD_PRIMARY`, `MOD_SHIFT`, `MOD_ALT`).
    pub fn pointer_down_unified_mods(&mut self, sample: StylusSample, mods: u8, force_pan: bool) {
        if !sample.screen.is_finite() {
            return;
        }
        if matches!(self.tool, ToolState::EditingText { .. }) {
            self.end_editing();
        }
        if force_pan || self.space_pan_active || self.tool_mode == ToolMode::Hand {
            self.tool = ToolState::Panning {
                last_screen: sample.screen,
            };
            return;
        }
        match self.tool_mode {
            ToolMode::Select
            | ToolMode::Text
            | ToolMode::Card
            | ToolMode::Lasso
            | ToolMode::Section
            | ToolMode::Connector => select::pointer_down(self, sample.screen, mods),
            ToolMode::Ink | ToolMode::Eraser => self.handle_input(&InputEvent::PointerDown(sample)),
            ToolMode::Hand => {}
        }
    }

    /// Unified pointer move routing across all active tool states.
    pub fn pointer_move_unified(&mut self, samples: &[StylusSample], shift: bool) {
        let mods = if shift { MOD_SHIFT } else { 0 };
        self.pointer_move_unified_mods(samples, mods);
    }

    /// Unified pointer move routing with full modifier bitmask (`MOD_PRIMARY`, `MOD_SHIFT`, `MOD_ALT`).
    pub fn pointer_move_unified_mods(&mut self, samples: &[StylusSample], mods: u8) {
        if samples.is_empty() {
            return;
        }
        match &mut self.tool {
            ToolState::Panning { last_screen } => {
                if let Some(last) = samples.iter().rev().find(|s| s.screen.is_finite()) {
                    let delta = last.screen - *last_screen;
                    *last_screen = last.screen;
                    self.apply_pan(delta);
                }
            }
            ToolState::DrawingInk(_) | ToolState::Erasing(_) => {
                self.handle_input(&InputEvent::PointerMove(samples.to_vec()));
            }
            ToolState::Lasso { .. } => {
                for s in samples {
                    if !s.is_predicted {
                        select::pointer_move(self, s.screen, mods);
                    }
                }
            }
            ToolState::Marquee { .. }
            | ToolState::Dragging(_)
            | ToolState::Resizing(_)
            | ToolState::Rotating(_)
            | ToolState::CreatingText { .. }
            | ToolState::CreatingCard { .. }
            | ToolState::CreatingSection { .. }
            | ToolState::CreatingConnector(_)
            | ToolState::DraggingConnectorEnd(_) => {
                if let Some(last) = samples.last() {
                    select::pointer_move(self, last.screen, mods);
                }
            }
            ToolState::Idle
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {
                if let Some(last) = samples.last() {
                    select::update_hover(self, last.screen, mods);
                }
            }
        }
    }

    /// Unified pointer up routing across all active tool states.
    pub fn pointer_up_unified(&mut self, sample: StylusSample) {
        self.active_gesture_id = None;
        match &self.tool {
            ToolState::Panning { .. } => {
                self.tool = ToolState::Idle;
            }
            ToolState::DrawingInk(_) | ToolState::Erasing(_) => {
                self.handle_input(&InputEvent::PointerUp(sample));
            }
            ToolState::Marquee { .. }
            | ToolState::Lasso { .. }
            | ToolState::Dragging(_)
            | ToolState::Resizing(_)
            | ToolState::Rotating(_)
            | ToolState::CreatingText { .. }
            | ToolState::CreatingCard { .. }
            | ToolState::CreatingSection { .. }
            | ToolState::CreatingConnector(_)
            | ToolState::DraggingConnectorEnd(_) => {
                select::pointer_up(self, sample.screen);
            }
            ToolState::Idle
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {}
        }
    }

    /// Unified hover routing when no pointer button/touch is pressed.
    pub fn pointer_hover_unified(&mut self, screen: Vec2) {
        select::update_hover(self, screen, 0);
    }

    /// Unified hover routing with modifier bitmask (`MOD_PRIMARY` highlights deepest leaf inside Groups).
    pub fn pointer_hover_unified_mods(&mut self, screen: Vec2, mods: u8) {
        select::update_hover(self, screen, mods);
    }

    /// Borrow the active Focus-Swap editing geometry + text + preserved caret, if editing.
    #[must_use]
    pub fn active_edit_session(&self) -> Option<EditSessionView> {
        editing::active_edit_session(self)
    }

    /// Apply a native UTF-16 splice into the card's `Loro` text CRDT and queue sync delta.
    pub fn apply_text_splice(
        &mut self,
        node_id: &NodeId,
        splice: &Utf16Splice,
        next_caret: usize,
    ) -> bool {
        editing::apply_text_splice(self, node_id, splice, next_caret)
    }

    /// Project all visible cards with their deterministic Rust Markdown + LaTeX layouts.
    #[must_use]
    pub fn visible_rendered_cards(&self, viewport: Vec2) -> Vec<RenderedCard> {
        editing::visible_rendered_cards(self, viewport)
    }

    /// Advance world-space critically-damped cursor springs and smooth wet-ink playout by `dt_secs`.
    pub fn step_presence(&mut self, dt_secs: f64) -> PresenceStep {
        self.peers.step(dt_secs)
    }

    /// Queue an ephemeral presence update (cursor + active ephemeral scene overlay) from screen coords.
    pub fn queue_presence_screen(&mut self, screen_pos: Option<Vec2>) {
        let cursor_world = screen_pos
            .filter(|p| p.is_finite())
            .map(|p| self.camera.screen_to_world(p));
        let tool = self.tool_mode.as_str();
        let ephemeral = if ephemeral::tool_has_ephemeral(&self.tool) {
            let gid = *self.active_gesture_id.get_or_insert_with(|| {
                let id = self.next_gesture_id;
                self.next_gesture_id = self.next_gesture_id.saturating_add(1);
                id
            });
            ephemeral::extract_ephemeral_scene(&self.sync.view_doc, &self.tool, gid)
        } else {
            self.active_gesture_id = None;
            None
        };
        self.sync
            .queue_presence(cursor_world, tool.to_owned(), ephemeral);
    }

    /// Remote peers with smoothed cursors projected into screen space for thin UI overlays.
    #[must_use]
    pub fn remote_peers_screen(&self) -> Vec<ScreenPeerPresence> {
        self.peers.project_screen(self.camera)
    }

    /// Undo every recorded mutation belonging to `turn` in one atomic forward-op patch.
    pub fn undo_agent_turn(&mut self, turn: &AgentTurnId) -> bool {
        let Some(patch) = self.undo.pop_agent_turn(turn) else {
            return false;
        };
        let _ = self.sync.queue_local_patch(patch);
        true
    }

    /// Fuzzy-search all context-appropriate actions for the Command Palette / `UIKeyCommand` HUD.
    #[must_use]
    pub fn search_actions(&self, query: &str, is_apple: bool) -> Vec<ActionDescriptor> {
        actions::search_actions(self, query, is_apple)
    }

    /// Execute a registered action by ID through the unified engine choke point.
    pub fn run_action(&mut self, id: ActionId, viewport: Vec2) -> ActionEffect {
        actions::run_action(self, id, viewport)
    }

    /// Resolve and execute a normalized platform key-down (Figma defaults + user overrides).
    pub fn handle_key_down(&mut self, press: &KeyPress<'_>, viewport: Vec2) -> KeyOutcome {
        keymap::handle_key_down(self, press, viewport)
    }

    /// Handle key-up for spring-loaded holds (`Space` pan release, held `E` snap-back).
    pub fn handle_key_up(&mut self, code: &str, now_ms: i64) -> KeyOutcome {
        keymap::handle_key_up(self, code, now_ms)
    }

    pub(crate) fn record_action_mru(&mut self, id: ActionId) {
        self.action_mru.retain(|&existing| existing != id);
        self.action_mru.insert(0, id);
        if self.action_mru.len() > MAX_ACTION_MRU {
            self.action_mru.truncate(MAX_ACTION_MRU);
        }
    }

    pub(crate) fn mru_rank_boost(&self, id: ActionId) -> i32 {
        self.action_mru
            .iter()
            .position(|&x| x == id)
            .and_then(|pos| i32::try_from(MAX_ACTION_MRU.saturating_sub(pos)).ok())
            .map_or(0, |rank| rank * 2)
    }

    pub fn set_tool_mode(&mut self, mode: ToolMode) {
        if self.tool_mode == mode {
            return;
        }
        self.cancel_active_tool();
        self.previous_tool = if self.tool_mode == ToolMode::Select && mode == ToolMode::Ink {
            ToolMode::Eraser
        } else {
            self.tool_mode
        };
        self.tool_mode = mode;
    }

    /// Toggle between Eraser and the previous drawing/select tool (Apple Pencil `.switchEraser`).
    pub fn toggle_eraser(&mut self) -> ToolMode {
        let next = if self.tool_mode == ToolMode::Eraser {
            if self.previous_tool == ToolMode::Eraser {
                ToolMode::Ink
            } else {
                self.previous_tool
            }
        } else {
            ToolMode::Eraser
        };
        self.set_tool_mode(next);
        self.tool_mode
    }

    /// Swap between current tool and last-used tool (Apple Pencil `.switchPrevious`).
    pub fn toggle_previous_tool(&mut self) -> ToolMode {
        let target = if self.previous_tool == self.tool_mode {
            ToolMode::Eraser
        } else {
            self.previous_tool
        };
        self.set_tool_mode(target);
        self.tool_mode
    }

    pub fn reset_camera(&mut self) {
        self.camera = Camera::default();
    }

    /// Deterministically create a card at world coordinates through the unified `Command` choke point.
    ///
    /// # Errors
    /// Returns [`Rejection`] if geometry is non-finite.
    pub fn create_card(&mut self, bounds: Rect, label: &str) -> Result<NodeId, Rejection> {
        self.create_styled_card(bounds, label, CardStyle::default())
    }

    /// Deterministically create a styled Card or Loose Text node through `Command::CreateNode`.
    ///
    /// # Errors
    /// Returns [`Rejection`] if geometry is non-finite.
    pub fn create_styled_card(
        &mut self,
        bounds: Rect,
        label: &str,
        style: CardStyle,
    ) -> Result<NodeId, Rejection> {
        let id = self.alloc_node_id("card");
        let z_order = format!("a{:06}", self.next_id_seq);
        let fill = Oklch::new(0.205, 0.0, 0.0, 1.0);
        let node = Node {
            id: id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order,
            kind: NodeKind::Card {
                text_key: id.0.clone(),
                fill,
                style,
            },
            extra: BTreeMap::new(),
        };
        self.dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })?;
        if !label.is_empty() {
            let _ = self.sync.apply_local_text_splice(
                &id.0,
                &Utf16Splice {
                    utf16_start: 0,
                    utf16_delete_len: 0,
                    insert_text: label.to_owned(),
                },
            );
        }
        Ok(id)
    }

    /// Single mutation choke point: validates command, commits optimistic patch, queues sync, and records undo.
    ///
    /// # Errors
    /// Returns [`Rejection`] without mutating the document if validation fails.
    pub fn dispatch(&mut self, cmd: &Command) -> Result<(), Rejection> {
        let patch = resolve_command(&self.sync.view_doc, cmd)?;
        self.undo.record(&patch);
        let _ = self.sync.queue_local_patch(patch);
        Ok(())
    }

    pub fn undo(&mut self) -> bool {
        let Some(patch) = self.undo.pop_undo() else {
            return false;
        };
        let _ = self.sync.queue_local_patch(patch);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(patch) = self.undo.pop_redo() else {
            return false;
        };
        let _ = self.sync.queue_local_patch(patch);
        true
    }

    /// Process a normalized platform input event and record it into the Flight Recorder.
    pub fn handle_input(&mut self, event: &InputEvent) {
        if self.flight_recorder.len() >= MAX_FLIGHT_RECORDER_EVENTS {
            self.flight_recorder.pop_front();
        }
        self.flight_recorder.push_back(event.clone());

        match event {
            InputEvent::Pan { delta } => self.apply_pan(*delta),
            InputEvent::Zoom {
                screen_anchor,
                factor,
            } => self.apply_zoom(*screen_anchor, *factor),
            InputEvent::PointerDown(sample) => self.on_pointer_down(*sample),
            InputEvent::PointerMove(samples) => self.on_pointer_move(samples),
            InputEvent::PointerUp(sample) => self.on_pointer_up(*sample),
            InputEvent::PointerCancel => self.cancel_active_tool(),
        }
    }

    /// Export recorded input events for instant deterministic regression replay.
    #[must_use]
    pub fn export_flight_trace(&self) -> Vec<InputEvent> {
        self.flight_recorder.iter().cloned().collect()
    }

    /// Prepare flat 48-byte aligned camera-relative GPU buffers reusing scratch memory.
    #[must_use]
    pub fn prepare_frame(&mut self, viewport: Vec2) -> GpuFrame<'_> {
        self.scratch.build(&frame::FrameInput {
            doc: &self.sync.view_doc,
            text: &self.sync.text,
            tool: &self.tool,
            peers: &self.peers,
            camera: self.camera,
            viewport,
            active_color: self.prefs.active_color(),
        })
    }

    /// Borrow the latest prepared GPU buffers without rebuilding.
    #[must_use]
    pub fn scratch(&self) -> &FrameScratch {
        &self.scratch
    }

    /// Project the canonical Semantic Tree powering `VoiceOver`, ARIA, and AI MCP tools.
    #[must_use]
    pub fn semantic_tree(&self) -> SemanticTree {
        semantic::project_semantic_tree(&self.sync.view_doc, &self.sync.text, Some(self.camera))
    }

    /// Assert all board invariants hold.
    ///
    /// # Errors
    /// Returns an [`InvariantViolation`] if any invariant is broken.
    pub fn check_invariants(&self) -> Result<(), InvariantViolation> {
        self.sync.view_doc.check_invariants()
    }

    fn alloc_node_id(&mut self, prefix: &str) -> NodeId {
        loop {
            let seq = self.next_id_seq;
            self.next_id_seq = self.next_id_seq.saturating_add(1);
            let candidate = NodeId(format!("{prefix}-{}-{seq}", self.sync.client_id.0));
            if !self.sync.view_doc.nodes.contains_key(&candidate) {
                return candidate;
            }
        }
    }

    fn cancel_active_tool(&mut self) {
        let prev = core::mem::take(&mut self.tool);
        let had_ephemeral = ephemeral::tool_has_ephemeral(&prev);
        self.active_gesture_id = None;
        match prev {
            ToolState::Erasing(erase) => cancel_erase(erase, &mut self.sync.view_doc),
            ToolState::DrawingInk(_) => {}
            other => select::cancel_select_gesture(self, other),
        }
        if had_ephemeral {
            self.queue_presence_screen(None);
        }
    }

    fn apply_pan(&mut self, delta: Vec2) {
        if delta.is_finite() {
            let z = Camera::clamped_zoom(self.camera.zoom);
            self.camera.origin = self.camera.origin - delta.scale(1.0 / z);
        }
    }

    fn apply_zoom(&mut self, screen_anchor: Vec2, factor: f64) {
        if screen_anchor.is_finite() {
            self.camera = self.camera.zoom_around(screen_anchor, factor);
        }
    }

    fn on_pointer_down(&mut self, sample: StylusSample) {
        if !sample.screen.is_finite() {
            return;
        }
        match self.tool_mode {
            ToolMode::Ink => {
                let id = self.alloc_node_id("ink");
                let wet = begin_wet_stroke(
                    id,
                    self.camera,
                    sample,
                    self.prefs.active_color(),
                    self.prefs.active_pen_width(),
                );
                self.tool = ToolState::DrawingInk(wet);
            }
            ToolMode::Eraser => {
                let world = self.camera.screen_to_world(sample.screen);
                let radius = f64::from(self.prefs.active_eraser_radius())
                    / Camera::clamped_zoom(self.camera.zoom);
                let mut active = begin_erase(world, radius, self.prefs.eraser_mode);
                let client_tag = self.sync.client_id.0.clone();
                let seq = &mut self.next_id_seq;
                sweep_erase(&mut active, &mut self.sync.view_doc, world, || {
                    let id = *seq;
                    *seq = seq.saturating_add(1);
                    NodeId(format!("ink-{client_tag}-{id}"))
                });
                self.tool = ToolState::Erasing(active);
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

    fn on_pointer_move(&mut self, samples: &[StylusSample]) {
        match &mut self.tool {
            ToolState::DrawingInk(wet) => {
                for sample in samples {
                    push_wet_sample(wet, self.camera, *sample);
                }
            }
            ToolState::Erasing(erase) => {
                let client_tag = self.sync.client_id.0.clone();
                let seq = &mut self.next_id_seq;
                for sample in samples {
                    if sample.is_predicted || !sample.screen.is_finite() {
                        continue;
                    }
                    let world = self.camera.screen_to_world(sample.screen);
                    sweep_erase(erase, &mut self.sync.view_doc, world, || {
                        let id = *seq;
                        *seq = seq.saturating_add(1);
                        NodeId(format!("ink-{client_tag}-{id}"))
                    });
                }
            }
            ToolState::Idle
            | ToolState::Panning { .. }
            | ToolState::Marquee { .. }
            | ToolState::Lasso { .. }
            | ToolState::Dragging(_)
            | ToolState::Resizing(_)
            | ToolState::Rotating(_)
            | ToolState::CreatingText { .. }
            | ToolState::CreatingCard { .. }
            | ToolState::CreatingSection { .. }
            | ToolState::CreatingConnector(_)
            | ToolState::DraggingConnectorEnd(_)
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {}
        }
    }

    fn on_pointer_up(&mut self, sample: StylusSample) {
        self.active_gesture_id = None;
        let prev = core::mem::take(&mut self.tool);
        match prev {
            ToolState::DrawingInk(mut wet) => {
                push_wet_sample(&mut wet, self.camera, sample);
                let z_order = format!("a{:06}", self.next_id_seq);
                let node = finalize_wet_stroke(wet, z_order);
                let _ = self.dispatch(&Command::CreateNode {
                    node,
                    agent_turn: None,
                });
                self.queue_presence_screen(Some(sample.screen));
            }
            ToolState::Erasing(mut erase) => {
                if sample.screen.is_finite() {
                    let world = self.camera.screen_to_world(sample.screen);
                    let client_tag = self.sync.client_id.0.clone();
                    let seq = &mut self.next_id_seq;
                    sweep_erase(&mut erase, &mut self.sync.view_doc, world, || {
                        let id = *seq;
                        *seq = seq.saturating_add(1);
                        NodeId(format!("ink-{client_tag}-{id}"))
                    });
                }
                if let Some(patch) = finalize_erase_patch(&erase, &mut self.sync.view_doc) {
                    self.undo.record(&patch);
                    let _ = self.sync.queue_local_patch(patch);
                }
            }
            ToolState::Idle
            | ToolState::Panning { .. }
            | ToolState::Marquee { .. }
            | ToolState::Lasso { .. }
            | ToolState::Dragging(_)
            | ToolState::Resizing(_)
            | ToolState::Rotating(_)
            | ToolState::CreatingText { .. }
            | ToolState::CreatingCard { .. }
            | ToolState::CreatingSection { .. }
            | ToolState::CreatingConnector(_)
            | ToolState::DraggingConnectorEnd(_)
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_sync::TextCrdt;

    fn sample(x: f64, y: f64, ts: i64) -> StylusSample {
        StylusSample {
            screen: Vec2::new(x, y),
            timestamp_ms: ts,
            pressure: 0.7,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }
    }

    #[test]
    fn dispatch_undo_redo_and_invariants_round_trip() {
        let mut engine = CanvasEngine::new(BoardId("demo".to_owned()));
        let id = engine
            .create_card(Rect::new(10.0, 20.0, 200.0, 120.0), "Card 1")
            .unwrap();
        assert!(engine.check_invariants().is_ok());

        engine
            .dispatch(&Command::TranslateNodes {
                ids: vec![id.clone()],
                delta: Vec2::new(50.0, -10.0),
                agent_turn: None,
            })
            .unwrap();
        assert!((engine.doc().nodes.get(&id).unwrap().bounds.x - 60.0).abs() < 1e-9);

        assert!(engine.undo());
        assert!((engine.doc().nodes.get(&id).unwrap().bounds.x - 10.0).abs() < 1e-9);
        assert!(engine.redo());
        assert!((engine.doc().nodes.get(&id).unwrap().bounds.x - 60.0).abs() < 1e-9);

        let cards = engine.visible_rendered_cards(Vec2::new(1280.0, 720.0));
        assert_eq!(cards.len(), 1);
        let frame = engine.prepare_frame(Vec2::new(1280.0, 720.0));
        assert_eq!(frame.rect_count(), 0);
    }

    #[test]
    fn ink_stroke_commits_on_up_and_discards_on_palm_cancel() {
        let mut engine = CanvasEngine::new(BoardId("ink-test".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);

        engine.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 100)));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(25.0, 20.0, 108),
            sample(40.0, 35.0, 116),
        ]));
        assert!(
            engine
                .prepare_frame(Vec2::new(800.0, 600.0))
                .ink_segment_count()
                >= 2
        );
        engine.handle_input(&InputEvent::PointerCancel);
        assert!(engine.doc().nodes.is_empty());

        engine.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 200)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(50.0, 50.0, 208)]));
        engine.handle_input(&InputEvent::PointerUp(sample(80.0, 60.0, 216)));
        assert_eq!(engine.doc().nodes.len(), 1);
        assert!(engine.check_invariants().is_ok());
        assert!(engine.undo());
        assert!(engine.doc().nodes.is_empty());
    }

    #[test]
    fn vector_split_eraser_splits_stroke_and_undoes_atomically() {
        let mut engine = CanvasEngine::new(BoardId("erase-test".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(0.0, 50.0, 10)));
        let pts: Vec<StylusSample> = (1..=12)
            .map(|i| sample(f64::from(i) * 10.0, 50.0, 10 + i64::from(i) * 8))
            .collect();
        engine.handle_input(&InputEvent::PointerMove(pts));
        engine.handle_input(&InputEvent::PointerUp(sample(120.0, 50.0, 120)));
        assert_eq!(engine.doc().nodes.len(), 1);

        assert_eq!(engine.toggle_previous_tool(), ToolMode::Eraser);

        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 200)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(60.0, 80.0, 216)]));
        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 80.0, 224)));

        assert_eq!(engine.doc().nodes.len(), 2);
        assert!(engine.check_invariants().is_ok());

        assert!(engine.undo());
        assert_eq!(engine.doc().nodes.len(), 1);
        assert!(engine.redo());
        assert_eq!(engine.doc().nodes.len(), 2);
    }

    #[test]
    fn whole_stroke_eraser_removes_entire_continuous_stroke() {
        let mut engine = CanvasEngine::new(BoardId("whole-erase".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(0.0, 50.0, 10)));
        let pts: Vec<StylusSample> = (1..=12)
            .map(|i| sample(f64::from(i) * 10.0, 50.0, 10 + i64::from(i) * 8))
            .collect();
        engine.handle_input(&InputEvent::PointerMove(pts));
        engine.handle_input(&InputEvent::PointerUp(sample(120.0, 50.0, 120)));
        assert_eq!(engine.doc().nodes.len(), 1);

        engine.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 50.0, 200)));

        assert_eq!(engine.doc().nodes.len(), 1);
        let preview = engine.prepare_frame(Vec2::new(800.0, 600.0));
        assert!((preview.ink_floats[7] - 1.0).abs() < 0.01);
        assert_eq!(preview.ink_batch_count(), 1);
        assert!(preview.ink_batches[2] < 0.35);

        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 50.0, 210)));
        assert!(engine.doc().nodes.is_empty());
        assert!(engine.undo());
        assert_eq!(engine.doc().nodes.len(), 1);
    }

    #[test]
    fn dimmed_stroke_preserves_z_order_between_opaque_strokes() {
        let mut engine = CanvasEngine::new(BoardId("z-order".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        for &(y, t) in &[(40.0, 10_i64), (200.0, 100), (40.0, 200)] {
            engine.handle_input(&InputEvent::PointerDown(sample(0.0, y, t)));
            engine.handle_input(&InputEvent::PointerMove(vec![sample(100.0, y, t + 10)]));
            engine.handle_input(&InputEvent::PointerUp(sample(100.0, y, t + 20)));
        }
        engine.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(50.0, 200.0, 300)));

        let frame = engine.prepare_frame(Vec2::new(800.0, 600.0));
        assert_eq!(frame.ink_batch_count(), 3);
        assert!((frame.ink_batches[2] - 1.0).abs() < 0.01);
        assert!(frame.ink_batches[INK_FLOATS_PER_BATCH + 2] < 0.35);
        assert!((frame.ink_batches[INK_FLOATS_PER_BATCH * 2 + 2] - 1.0).abs() < 0.01);
    }

    #[test]
    fn keymap_handles_spring_loaded_eraser_and_user_overrides() {
        let mut engine = CanvasEngine::new(BoardId("keys".to_owned()));
        let vp = Vec2::new(1000.0, 700.0);
        engine.set_tool_mode(ToolMode::Ink);

        let down = engine.handle_key_down(
            &KeyPress {
                key: "e",
                code: "KeyE",
                mods: 0,
                now_ms: 1_000,
            },
            vp,
        );
        assert!(down.handled);
        assert_eq!(engine.tool_mode, ToolMode::Eraser);
        let up = engine.handle_key_up("KeyE", 1_260);
        assert!(up.handled);
        assert_eq!(engine.tool_mode, ToolMode::Ink);

        let _ = engine.handle_key_down(
            &KeyPress {
                key: "e",
                code: "KeyE",
                mods: 0,
                now_ms: 2_000,
            },
            vp,
        );
        let tap_up = engine.handle_key_up("KeyE", 2_050);
        assert!(!tap_up.handled);
        assert_eq!(engine.tool_mode, ToolMode::Eraser);

        engine
            .prefs
            .keybind_overrides
            .insert("tool.ink".to_owned(), "M".to_owned());
        let remapped = engine.handle_key_down(
            &KeyPress {
                key: "m",
                code: "KeyM",
                mods: 0,
                now_ms: 3_000,
            },
            vp,
        );
        assert!(remapped.handled);
        assert_eq!(engine.tool_mode, ToolMode::Ink);

        let results = engine.search_actions("rub", true);
        assert_eq!(results.first().map(|a| a.id.as_str()), Some("tool.eraser"));
        let all = engine.search_actions("", true);
        let undo = all.iter().find(|a| a.id == "edit.undo");
        assert!(undo.is_some_and(|a| !a.enabled && a.shortcut.as_deref() == Some("⌘Z")));
    }

    #[test]
    fn two_engines_sync_strokes_and_erases_via_server() {
        let board = BoardId("sync-e2e".to_owned());
        let mut server = canvas_sync::SyncServerState::new(board.clone());
        let mut web = CanvasEngine::with_client(
            board.clone(),
            ClientId("web-1".to_owned()),
            "Web".to_owned(),
            false,
        );
        let mut ipad = CanvasEngine::with_client(
            board,
            ClientId("ipad-1".to_owned()),
            "iPad".to_owned(),
            false,
        );
        web.sync_connected();
        ipad.sync_connected();

        // Both draw strokes concurrently before syncing
        web.set_tool_mode(ToolMode::Ink);
        web.handle_input(&InputEvent::PointerDown(sample(0.0, 0.0, 10)));
        web.handle_input(&InputEvent::PointerUp(sample(50.0, 50.0, 20)));

        ipad.set_tool_mode(ToolMode::Ink);
        ipad.handle_input(&InputEvent::PointerDown(sample(100.0, 100.0, 10)));
        ipad.handle_input(&InputEvent::PointerUp(sample(150.0, 150.0, 20)));

        for msg in web.drain_sync_outbox() {
            match msg {
                SyncClientMsg::Hello { last_seen_seq, .. } => {
                    for r in server.handle_hello(last_seen_seq) {
                        let _ = web.receive_sync_msg(r);
                    }
                }
                SyncClientMsg::PushPatch { op_id, patch } => {
                    if let canvas_sync::PushOutcome::Broadcast(b) = server.handle_push(op_id, patch)
                    {
                        let _ = web.receive_sync_msg(b.clone());
                        let _ = ipad.receive_sync_msg(b);
                    }
                }
                SyncClientMsg::Presence { .. } | SyncClientMsg::TextUpdate { .. } => {}
            }
        }
        for msg in ipad.drain_sync_outbox() {
            match msg {
                SyncClientMsg::Hello { last_seen_seq, .. } => {
                    for r in server.handle_hello(last_seen_seq) {
                        let _ = ipad.receive_sync_msg(r);
                    }
                }
                SyncClientMsg::PushPatch { op_id, patch } => {
                    if let canvas_sync::PushOutcome::Broadcast(b) = server.handle_push(op_id, patch)
                    {
                        let _ = web.receive_sync_msg(b.clone());
                        let _ = ipad.receive_sync_msg(b);
                    }
                }
                SyncClientMsg::Presence { .. } | SyncClientMsg::TextUpdate { .. } => {}
            }
        }
        assert_eq!(web.doc().nodes.len(), 2);
        assert_eq!(ipad.doc().nodes.len(), 2);
        assert_eq!(web.doc().canonical_hash(), ipad.doc().canonical_hash());
    }

    #[test]
    fn reloaded_client_even_with_same_id_never_collides_or_drops_strokes() {
        let board = BoardId("reload-test".to_owned());
        let mut server = canvas_sync::SyncServerState::new(board.clone());

        // Session 1 draws a stroke and syncs it to the server.
        let mut session1 = CanvasEngine::with_client(
            board.clone(),
            ClientId("tab-1".to_owned()),
            "Web".to_owned(),
            false,
        );
        session1.sync_connected();
        session1.set_tool_mode(ToolMode::Ink);
        session1.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 10)));
        session1.handle_input(&InputEvent::PointerUp(sample(60.0, 60.0, 20)));
        for msg in session1.drain_sync_outbox() {
            if let SyncClientMsg::PushPatch { op_id, patch } = msg {
                let _ = server.handle_push(op_id, patch);
            }
        }
        assert_eq!(server.doc.nodes.len(), 1);

        // Session 2 starts fresh after reload (even with the exact same ClientId), receives
        // snapshot, and draws a second stroke — it must commit cleanly and never disappear.
        let mut session2 =
            CanvasEngine::with_client(board, ClientId("tab-1".to_owned()), "Web".to_owned(), false);
        session2.sync_connected();
        let _ = session2.receive_sync_msg(server.snapshot_msg());
        let _ = session2.drain_sync_outbox();

        session2.set_tool_mode(ToolMode::Ink);
        session2.handle_input(&InputEvent::PointerDown(sample(120.0, 120.0, 30)));
        session2.handle_input(&InputEvent::PointerUp(sample(180.0, 180.0, 40)));
        assert_eq!(session2.doc().nodes.len(), 2);

        for msg in session2.drain_sync_outbox() {
            if let SyncClientMsg::PushPatch { op_id, patch } = msg {
                match server.handle_push(op_id, patch) {
                    canvas_sync::PushOutcome::Broadcast(reply)
                    | canvas_sync::PushOutcome::IdempotentAck(reply)
                    | canvas_sync::PushOutcome::Rejected(reply) => {
                        let _ = session2.receive_sync_msg(reply);
                    }
                }
            }
        }
        assert_eq!(server.doc.nodes.len(), 2);
        assert_eq!(session2.doc().nodes.len(), 2);
    }

    fn extract_presence(engine: &mut CanvasEngine) -> canvas_schema::PeerPresence {
        engine
            .drain_sync_outbox()
            .into_iter()
            .find_map(|m| match m {
                SyncClientMsg::Presence {
                    cursor,
                    tool,
                    wet_ink,
                    ephemeral,
                } => Some(canvas_schema::PeerPresence {
                    client_id: engine.sync.client_id.clone(),
                    display_name: engine.sync.display_name.clone(),
                    is_agent: false,
                    client_kind: engine.sync.client_kind,
                    cursor,
                    tool,
                    hue: 200.0,
                    wet_ink,
                    ephemeral,
                }),
                _ => None,
            })
            .unwrap()
    }

    #[test]
    fn remote_ephemeral_wet_ink_renders_mid_draw_and_clears_on_cancel() {
        let board = BoardId("wet-ink-live".to_owned());
        let mut drawer = CanvasEngine::with_client(
            board.clone(),
            ClientId("drawer".to_owned()),
            "Drawer".to_owned(),
            false,
        );
        let mut viewer = CanvasEngine::with_client(
            board,
            ClientId("viewer".to_owned()),
            "Viewer".to_owned(),
            false,
        );
        drawer.sync_connected();
        let _ = drawer.drain_sync_outbox();

        drawer.set_tool_mode(ToolMode::Ink);
        drawer.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 10)));
        drawer.handle_input(&InputEvent::PointerMove(vec![
            sample(30.0, 20.0, 20),
            sample(55.0, 45.0, 30),
        ]));
        drawer.queue_presence_screen(Some(Vec2::new(55.0, 45.0)));

        let wet_msg = extract_presence(&mut drawer);
        assert!(matches!(
            wet_msg.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
            Some(canvas_schema::EphemeralDraft::WetInk { .. })
        ));

        let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
            peers: vec![wet_msg],
        });
        assert!(viewer.doc().nodes.is_empty());
        for _ in 0..30 {
            let _ = viewer.step_presence(1.0 / 60.0);
        }
        assert!(
            viewer
                .prepare_frame(Vec2::new(800.0, 600.0))
                .ink_segment_count()
                >= 2
        );

        drawer.handle_input(&InputEvent::PointerCancel);
        let clear_msg = extract_presence(&mut drawer);
        assert!(clear_msg.ephemeral.is_none());
        let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
            peers: vec![clear_msg],
        });
        assert_eq!(
            viewer
                .prepare_frame(Vec2::new(800.0, 600.0))
                .ink_segment_count(),
            0
        );
    }

    #[test]
    fn focus_swap_editing_syncs_loro_text_and_projects_semantic_math() {
        let board = BoardId("focus-swap".to_owned());
        let mut server = canvas_sync::SyncServerState::new(board.clone());
        let mut a = CanvasEngine::with_client(
            board.clone(),
            ClientId("peer-a".to_owned()),
            "A".to_owned(),
            false,
        );
        let mut b =
            CanvasEngine::with_client(board, ClientId("peer-b".to_owned()), "B".to_owned(), false);
        a.sync_connected();
        b.sync_connected();

        let id = a
            .create_card(Rect::new(20.0, 20.0, 300.0, 140.0), "# Math\n\n$x^2$")
            .unwrap();
        let session = a.begin_editing_at(Vec2::new(40.0, 35.0)).unwrap();
        assert_eq!(session.node_id, id.0);
        assert!(!session.use_upright_lens);

        // Drain A's node creation + initial Loro text delta into server & Peer B.
        for msg in a.drain_sync_outbox() {
            match msg {
                SyncClientMsg::PushPatch { op_id, patch } => {
                    if let canvas_sync::PushOutcome::Broadcast(reply) =
                        server.handle_push(op_id, patch)
                    {
                        let _ = a.receive_sync_msg(reply.clone());
                        let _ = b.receive_sync_msg(reply);
                    }
                }
                SyncClientMsg::TextUpdate {
                    update_b64,
                    agent_turn,
                } => {
                    if let Ok(Some(reply)) =
                        server.handle_text_update(a.sync.client_id.clone(), update_b64, agent_turn)
                    {
                        let _ = b.receive_sync_msg(reply);
                    }
                }
                SyncClientMsg::Hello { .. } | SyncClientMsg::Presence { .. } => {}
            }
        }

        // Peer B renders the exact Markdown heading + spoken math + MathML in its Semantic Tree.
        let tree = b.semantic_tree();
        assert_eq!(tree.reading_order.len(), 1);
        assert_eq!(tree.reading_order[0].heading_level, Some(1));
        assert!(tree.reading_order[0].label.contains("x squared"));
        assert!(
            tree.reading_order[0]
                .math_ml
                .as_deref()
                .is_some_and(|m| m.contains("<msup>"))
        );
    }

    #[test]
    fn select_marquee_drag_snap_and_duplicate_work_atomically() {
        let mut engine = CanvasEngine::new(BoardId("select-3a".to_owned()));
        let a = engine
            .create_card(Rect::new(40.0, 40.0, 120.0, 80.0), "Card A")
            .unwrap();
        let b = engine
            .create_card(Rect::new(240.0, 40.0, 120.0, 80.0), "Card B")
            .unwrap();

        // Marquee over both cards selects both.
        engine.set_tool_mode(ToolMode::Select);
        engine.select_pointer_down(Vec2::new(10.0, 10.0), false);
        engine.select_pointer_move(Vec2::new(380.0, 140.0), false);
        engine.select_pointer_up(Vec2::new(380.0, 140.0));
        assert_eq!(engine.selection.len(), 2);

        // Nudge right shifts both by 1px and undoes atomically.
        let _ = engine.run_action(ActionId::NudgeRight, Vec2::new(800.0, 600.0));
        assert!((engine.doc().nodes.get(&a).unwrap().bounds.x - 41.0).abs() < 1e-6);
        assert!((engine.doc().nodes.get(&b).unwrap().bounds.x - 241.0).abs() < 1e-6);
        assert!(engine.undo());
        assert!((engine.doc().nodes.get(&a).unwrap().bounds.x - 40.0).abs() < 1e-6);

        // Clear selection, then drag Card A so its top aligns with Card B (within 3px -> snaps cleanly to y=40.0).
        let _ = engine.run_action(ActionId::ClearSelection, Vec2::new(800.0, 600.0));
        engine.select_pointer_down(Vec2::new(80.0, 70.0), false);
        engine.select_pointer_move(Vec2::new(80.0, 73.0), false);
        let overlay = engine.selection_overlay();
        assert!(!overlay.snap_guides.is_empty());
        engine.select_pointer_up(Vec2::new(80.0, 73.0));
        assert!((engine.doc().nodes.get(&a).unwrap().bounds.y - 40.0).abs() < 1e-6);

        // Duplicate clones node and Loro text cleanly.
        let _ = engine.run_action(ActionId::DuplicateSelection, Vec2::new(800.0, 600.0));
        assert_eq!(engine.doc().nodes.len(), 3);
        let dup_id = engine.selection.iter().next().unwrap().clone();
        assert_ne!(dup_id, a);
        assert_eq!(engine.sync.text.get_text(&dup_id.0), "Card A");
    }

    #[test]
    fn loose_text_click_auto_width_drag_auto_height_and_empty_auto_delete() {
        use canvas_schema::{CardChrome, TextAlign, TextFont, TextSizing};
        use canvas_sync::Utf16Splice;

        let mut engine = CanvasEngine::new(BoardId("loose-text".to_owned()));
        // 1. Click with Text tool creates AutoWidth loose text and enters editing.
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(100.0, 100.0), false);
        engine.select_pointer_up(Vec2::new(100.0, 100.0));
        let session = engine.active_edit_session().unwrap();
        assert_eq!(session.style.chrome, CardChrome::Loose);
        assert_eq!(session.style.sizing, TextSizing::AutoWidth);
        assert_eq!(engine.tool_mode, ToolMode::Select);

        // Leaving an empty loose text node auto-deletes it on end_editing.
        engine.end_editing();
        assert!(engine.doc().nodes.is_empty());

        // 2. Drag with Text tool creates fixed-width AutoHeight loose text.
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(50.0, 50.0), false);
        engine.select_pointer_move(Vec2::new(260.0, 90.0), false);
        engine.select_pointer_up(Vec2::new(260.0, 90.0));
        let session2 = engine.active_edit_session().unwrap();
        assert_eq!(session2.style.sizing, TextSizing::AutoHeight);
        let node_id = NodeId(session2.node_id);
        let _ = engine.apply_text_splice(
            &node_id,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "IBM Plex Mono note".to_owned(),
            },
            18,
        );
        engine.end_editing();
        assert_eq!(engine.doc().nodes.len(), 1);

        // 3. Font voice, align, and size work through selection APIs.
        engine.set_selection_font(TextFont::Mono);
        engine.set_selection_align(TextAlign::Center);
        engine.adjust_selection_font_size(4.0);
        let style = engine.selection_overlay().active_text_style.unwrap();
        assert_eq!(style.font, PropertyState::Same(TextFont::Mono));
        assert_eq!(style.align, PropertyState::Same(TextAlign::Center));
        assert!((style.base_font_size.as_same().copied().unwrap() - 20.0).abs() < 1e-6);
    }

    #[test]
    fn text_tool_clicks_existing_loose_text_into_edit_mode_without_hijacking_cards() {
        use canvas_schema::CardChrome;
        use canvas_sync::Utf16Splice;

        let mut engine = CanvasEngine::new(BoardId("text-tool-click-existing".to_owned()));
        // Create a loose text node and commit non-empty text.
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(100.0, 100.0), false);
        engine.select_pointer_up(Vec2::new(100.0, 100.0));
        let loose_id = NodeId(engine.active_edit_session().unwrap().node_id);
        let _ = engine.apply_text_splice(
            &loose_id,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Label".to_owned(),
            },
            5,
        );
        engine.end_editing();

        // Clicking existing loose text with Text tool reopens it in edit mode and returns to Select.
        let b = engine.doc().nodes.get(&loose_id).unwrap().bounds;
        let hit = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(hit, false);
        engine.select_pointer_up(hit);
        let reopened = engine.active_edit_session().unwrap();
        assert_eq!(reopened.node_id, loose_id.0);
        assert_eq!(engine.tool_mode, ToolMode::Select);
        engine.end_editing();

        // Clicking a framed card with Text tool does not treat it as loose text.
        let card_id = engine
            .create_card(Rect::new(300.0, 100.0, 200.0, 140.0), "Framed")
            .unwrap();
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(360.0, 150.0), false);
        engine.select_pointer_up(Vec2::new(360.0, 150.0));
        let created = engine.active_edit_session().unwrap();
        assert_ne!(created.node_id, card_id.0);
        assert_eq!(created.style.chrome, CardChrome::Loose);
    }

    fn assert_selection_matches_card(
        engine: &CanvasEngine,
        node_id: &NodeId,
        viewport: Vec2,
    ) -> (ScreenBox, RenderedCard) {
        let overlay = engine.selection_overlay();
        let sb = overlay.selection_box.unwrap();
        let card = engine
            .visible_rendered_cards(viewport)
            .into_iter()
            .find(|c| c.node_id == node_id.0)
            .unwrap();
        assert!((sb.width - card.screen_width).abs() < 1e-4);
        assert!((sb.height - card.screen_height).abs() < 1e-4);
        (sb, card)
    }

    fn stroke_endpoint(stroke: &canvas_schema::InkStroke) -> Vec2 {
        let mut cur = stroke.origin;
        for pt in &stroke.points {
            cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        }
        cur
    }

    #[test]
    fn auto_height_card_resize_clamps_to_rendered_content() {
        let mut engine = CanvasEngine::new(BoardId("card-resize-clamp".to_owned()));
        let text = "# Card 18\n\nWrite Markdown or $E = mc^2$";
        let vp = Vec2::new(1200.0, 800.0);
        let id = engine
            .create_card(Rect::new(100.0, 100.0, 300.0, 150.0), text)
            .unwrap();

        engine.set_tool_mode(ToolMode::Select);
        engine.selection.insert(id.clone());

        // Drag SE handle inward trying to shrink card to 60x60.
        let before = engine.selection_overlay();
        let se = before
            .handles
            .iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap();
        engine.select_pointer_down(Vec2::new(se.x, se.y), false);
        engine.select_pointer_move(Vec2::new(160.0, 160.0), false);

        let (mid_box, mid_card) = assert_selection_matches_card(&engine, &id, vp);
        assert!(mid_box.width >= 120.0 - 1e-4);
        assert!((mid_box.height - mid_card.layout.size_height).abs() < 1e-4);

        engine.select_pointer_up(Vec2::new(160.0, 160.0));
        let persisted = engine.doc().nodes.get(&id).unwrap().bounds;
        let (_, final_card) = assert_selection_matches_card(&engine, &id, vp);
        assert!((persisted.width - final_card.screen_width).abs() < 1e-4);
        assert!((persisted.height - final_card.screen_height).abs() < 1e-4);
    }

    #[test]
    fn legacy_undersized_card_selection_and_hit_test_match_rendered_card() {
        let mut engine = CanvasEngine::new(BoardId("legacy-card".to_owned()));
        let text = "# Card 18\n\nWrite Markdown or $E = mc^2$";
        let vp = Vec2::new(1200.0, 800.0);
        let legacy_id = engine
            .create_card(Rect::new(400.0, 100.0, 70.0, 80.0), text)
            .unwrap();

        engine.set_tool_mode(ToolMode::Select);
        engine.selection.insert(legacy_id.clone());
        let (leg_box, _) = assert_selection_matches_card(&engine, &legacy_id, vp);
        assert!(leg_box.width >= 120.0 - 1e-4);
        assert!(leg_box.height > 80.0);

        engine.selection.clear();
        let bottom_pt = Vec2::new(450.0, 100.0 + leg_box.height - 10.0);
        engine.select_pointer_down(bottom_pt, false);
        engine.select_pointer_up(bottom_pt);
        assert!(engine.selection.contains(&legacy_id));
    }

    #[test]
    fn group_rotation_rotates_ink_rigidly_with_cards_and_undoes_cleanly() {
        let mut engine = CanvasEngine::new(BoardId("ink-rotate".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(100.0, 100.0, 10)));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(150.0, 100.0, 20),
            sample(200.0, 100.0, 30),
        ]));
        engine.handle_input(&InputEvent::PointerUp(sample(200.0, 100.0, 40)));
        let ink_id = engine.doc().nodes.keys().next().unwrap().clone();
        let card_id = engine
            .create_card(Rect::new(260.0, 80.0, 140.0, 120.0), "Note")
            .unwrap();

        engine.set_tool_mode(ToolMode::Select);
        engine.set_input_modality(InputModality::Coarse);
        engine.selection.insert(ink_id.clone());
        engine.selection.insert(card_id.clone());

        let orig_ink = engine.doc().nodes.get(&ink_id).unwrap().clone();
        let overlay = engine.selection_overlay();
        let rot_handle = overlay.rotate_handle.unwrap();
        let sb = overlay.selection_box.as_ref().unwrap();
        let pivot = Vec2::new(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);

        // Generous rotate touch target: grabbing 18px off-center starts rotation.
        let grab_pt = Vec2::new(rot_handle.x + 18.0, rot_handle.y);
        engine.select_pointer_down(grab_pt, false);
        assert!(matches!(engine.tool, ToolState::Rotating(_)));

        let start_vec = grab_pt - pivot;
        let target_pt = Vec2::new(pivot.x - start_vec.y, pivot.y + start_vec.x);
        engine.select_pointer_move(target_pt, false);
        engine.select_pointer_up(target_pt);

        let rotated_card = engine.doc().nodes.get(&card_id).unwrap();
        assert!((rotated_card.rotation_rad - core::f64::consts::FRAC_PI_2).abs() < 0.02);

        let rotated_ink = engine.doc().nodes.get(&ink_id).unwrap();
        assert!(rotated_ink.rotation_rad.abs() < 1e-9);
        if let (NodeKind::Ink(rot_stroke), NodeKind::Ink(orig_stroke)) =
            (&rotated_ink.kind, &orig_ink.kind)
        {
            let rot_vec = stroke_endpoint(rot_stroke) - rot_stroke.origin;
            assert!(rot_vec.x.abs() < 1.0 && (rot_vec.y - 100.0).abs() < 1.0);
            let exp = Vec2::new(
                pivot.x - (orig_stroke.origin.y - pivot.y),
                pivot.y + (orig_stroke.origin.x - pivot.x),
            );
            assert!((rot_stroke.origin - exp).length_sq() < 1.0);
        } else {
            panic!("expected ink nodes");
        }

        assert!(engine.undo());
        assert_eq!(engine.doc().nodes.get(&ink_id).unwrap(), &orig_ink);
    }

    #[test]
    fn unified_pointer_routes_hand_pan_and_ink() {
        let mut engine = CanvasEngine::new(BoardId("unified-pointer".to_owned()));

        engine.set_tool_mode(ToolMode::Hand);
        engine.pointer_down_unified(sample(100.0, 100.0, 10), false, false);
        engine.pointer_move_unified(&[sample(140.0, 120.0, 18)], false);
        assert_eq!(engine.selection_overlay().hover_cursor, "grabbing");
        engine.pointer_up_unified(sample(140.0, 120.0, 24));
        assert!((engine.camera.origin.x + 40.0).abs() < 1e-6);
        assert!((engine.camera.origin.y + 20.0).abs() < 1e-6);
        engine.reset_camera();

        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(100.0, 100.0, 30), false, false);
        engine.pointer_move_unified(&[sample(160.0, 100.0, 38)], false);
        engine.pointer_up_unified(sample(200.0, 100.0, 46));
        assert_eq!(engine.doc().nodes.len(), 1);
    }

    #[test]
    fn ink_selection_style_and_context_menu_project_from_rust() {
        let mut engine = CanvasEngine::new(BoardId("unified-context".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(100.0, 100.0, 30), false, false);
        engine.pointer_move_unified(&[sample(160.0, 100.0, 38)], false);
        engine.pointer_up_unified(sample(200.0, 100.0, 46));
        let ink_id = engine.doc().nodes.keys().next().unwrap().clone();

        let ink_menu = engine.prepare_context_menu_at(Vec2::new(150.0, 100.0), true);
        assert!(engine.selection.contains(&ink_id));
        assert!(
            ink_menu
                .iter()
                .any(|a| a.id == "edit.delete_selection" && a.destructive)
        );
        assert!(ink_menu.iter().any(|a| a.id == "edit.duplicate_selection"));

        let ink_style = engine.selection_overlay().active_ink_style.unwrap();
        let initial_width = ink_style.base_width.as_same().copied().unwrap();
        engine.set_selection_ink_color(Oklch::new(0.62, 0.21, 25.0, 1.0));
        engine.adjust_selection_ink_width(3.0);
        let updated = engine.selection_overlay().active_ink_style.unwrap();
        assert!((updated.color.as_same().unwrap().h - 25.0).abs() < 1e-4);
        assert!(
            (updated.base_width.as_same().copied().unwrap() - (initial_width + 3.0)).abs() < 1e-4
        );
        assert!(engine.undo());
        let reverted = engine.selection_overlay().active_ink_style.unwrap();
        assert!((reverted.base_width.as_same().copied().unwrap() - initial_width).abs() < 1e-4);

        let empty_menu = engine.prepare_context_menu_at(Vec2::new(700.0, 500.0), false);
        assert!(engine.selection.is_empty());
        assert!(empty_menu.iter().any(|a| a.id == "tool.card"));
    }

    #[test]
    fn freehand_lasso_selects_cards_and_ink_and_hands_off_to_select() {
        let mut engine = CanvasEngine::new(BoardId("lasso-3b".to_owned()));
        let card_in = engine
            .create_card(Rect::new(100.0, 100.0, 120.0, 80.0), "Inside")
            .unwrap();
        let card_out = engine
            .create_card(Rect::new(500.0, 500.0, 120.0, 80.0), "Outside")
            .unwrap();
        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(140.0, 220.0, 10), false, false);
        engine.pointer_move_unified(&[sample(190.0, 220.0, 20)], false);
        engine.pointer_up_unified(sample(190.0, 220.0, 30));
        let ink_in = engine
            .doc()
            .nodes
            .keys()
            .find(|id| id.0.starts_with("ink-"))
            .unwrap()
            .clone();

        let vp = Vec2::new(1000.0, 700.0);
        let key = engine.handle_key_down(
            &KeyPress {
                key: "l",
                code: "KeyL",
                mods: 0,
                now_ms: 50,
            },
            vp,
        );
        assert!(key.handled);
        assert_eq!(engine.tool_mode, ToolMode::Lasso);

        engine.pointer_down_unified(sample(60.0, 60.0, 60), false, false);
        engine.pointer_move_unified(
            &[
                sample(280.0, 60.0, 70),
                sample(280.0, 280.0, 80),
                sample(60.0, 280.0, 90),
            ],
            false,
        );
        assert!(engine.selection_overlay().lasso_polygon.len() >= 4);
        engine.pointer_up_unified(sample(60.0, 60.0, 100));

        assert_eq!(engine.tool_mode, ToolMode::Select);
        assert!(engine.selection.contains(&card_in));
        assert!(engine.selection.contains(&ink_in));
        assert!(!engine.selection.contains(&card_out));
    }

    fn setup_grouped_cards() -> (CanvasEngine, NodeId, NodeId, NodeId) {
        let mut engine = CanvasEngine::new(BoardId("groups-3b".to_owned()));
        let vp = Vec2::new(1000.0, 700.0);
        let a = engine
            .create_card(Rect::new(80.0, 80.0, 120.0, 80.0), "Alpha")
            .unwrap();
        let b = engine
            .create_card(Rect::new(260.0, 80.0, 120.0, 80.0), "Beta")
            .unwrap();
        engine.selection.insert(a.clone());
        engine.selection.insert(b.clone());
        let grp_key = engine.handle_key_down(
            &KeyPress {
                key: "g",
                code: "KeyG",
                mods: MOD_PRIMARY,
                now_ms: 100,
            },
            vp,
        );
        assert!(grp_key.handled);
        let group_id = engine.selection.iter().next().unwrap().clone();
        (engine, group_id, a, b)
    }

    #[test]
    fn groups_bundle_move_and_drill_in_on_double_click() {
        let (mut engine, group_id, a, b) = setup_grouped_cards();
        assert!(matches!(
            engine.doc().nodes.get(&group_id).unwrap().kind,
            NodeKind::Group
        ));
        assert_eq!(
            engine.doc().nodes.get(&a).unwrap().parent,
            Some(group_id.clone())
        );

        engine.selection.clear();
        engine.pointer_down_unified(sample(110.0, 110.0, 110), false, false);
        assert!(engine.selection.contains(&group_id));
        engine.pointer_move_unified(&[sample(160.0, 140.0, 120)], false);
        engine.pointer_up_unified(sample(160.0, 140.0, 130));
        assert!((engine.doc().nodes.get(&a).unwrap().bounds.x - 130.0).abs() < 1e-4);
        assert!((engine.doc().nodes.get(&b).unwrap().bounds.x - 310.0).abs() < 1e-4);

        assert!(engine.begin_editing_at(Vec2::new(150.0, 130.0)).is_none());
        assert_eq!(engine.entered_group, Some(group_id));
        assert!(engine.selection.contains(&a));
        assert!(engine.begin_editing_at(Vec2::new(150.0, 130.0)).is_some());
        engine.end_editing();
    }

    #[test]
    fn groups_project_semantic_children_and_ungroup_atomically() {
        let (mut engine, group_id, a, _) = setup_grouped_cards();
        let vp = Vec2::new(1000.0, 700.0);
        let tree = engine.semantic_tree();
        let g_sem = tree
            .reading_order
            .iter()
            .find(|n| n.id == group_id)
            .unwrap();
        assert_eq!(g_sem.children.len(), 2);

        let ungrp = engine.handle_key_down(
            &KeyPress {
                key: "g",
                code: "KeyG",
                mods: MOD_PRIMARY | MOD_SHIFT,
                now_ms: 200,
            },
            vp,
        );
        assert!(ungrp.handled);
        assert!(!engine.doc().nodes.contains_key(&group_id));
        assert_eq!(engine.doc().nodes.get(&a).unwrap().parent, None);
        assert!(engine.undo());
        assert!(engine.doc().nodes.contains_key(&group_id));
        assert_eq!(engine.doc().nodes.get(&a).unwrap().parent, Some(group_id));
    }

    fn setup_section_with_card() -> (CanvasEngine, NodeId, NodeId) {
        let mut engine = CanvasEngine::new(BoardId("sections-3b".to_owned()));
        let vp = Vec2::new(1200.0, 800.0);
        let card = engine
            .create_card(Rect::new(50.0, 50.0, 120.0, 80.0), "Loose card")
            .unwrap();
        let sec_key = engine.handle_key_down(
            &KeyPress {
                key: "S",
                code: "KeyS",
                mods: MOD_SHIFT,
                now_ms: 10,
            },
            vp,
        );
        assert!(sec_key.handled);
        engine.pointer_down_unified(sample(300.0, 100.0, 20), false, false);
        engine.pointer_move_unified(&[sample(700.0, 400.0, 30)], false);
        engine.pointer_up_unified(sample(700.0, 400.0, 40));
        let sec_id = engine.selection.iter().next().unwrap().clone();

        engine.selection.clear();
        engine.pointer_down_unified(sample(80.0, 80.0, 50), false, false);
        engine.pointer_move_unified(&[sample(420.0, 220.0, 60)], false);
        engine.pointer_up_unified(sample(420.0, 220.0, 70));
        (engine, sec_id, card)
    }

    #[test]
    fn sections_auto_reparent_and_move_children_together() {
        let (mut engine, sec_id, card) = setup_section_with_card();
        let vp = Vec2::new(1200.0, 800.0);
        assert_eq!(engine.visible_sections(vp).len(), 1);
        assert!(engine.prepare_frame(vp).rect_count() >= 1);
        assert_eq!(
            engine.doc().nodes.get(&card).unwrap().parent,
            Some(sec_id.clone())
        );

        let card_before = engine.doc().nodes.get(&card).unwrap().bounds;
        let hdr = &engine.visible_sections(vp)[0];
        let hdr_pt = Vec2::new(hdr.header_x + 15.0, hdr.header_y + 10.0);
        engine.selection.clear();
        engine.pointer_down_unified(sample(hdr_pt.x, hdr_pt.y, 80), false, false);
        assert!(engine.selection.contains(&sec_id));
        engine.pointer_move_unified(&[sample(hdr_pt.x + 40.0, hdr_pt.y + 30.0, 90)], false);
        engine.pointer_up_unified(sample(hdr_pt.x + 40.0, hdr_pt.y + 30.0, 100));
        let card_after = engine.doc().nodes.get(&card).unwrap().bounds;
        assert!((card_after.x - (card_before.x + 40.0)).abs() < 1.0);
        assert!((card_after.y - (card_before.y + 30.0)).abs() < 1.0);
    }

    #[test]
    fn sections_resize_without_squishing_children() {
        let (mut engine, sec_id, card) = setup_section_with_card();
        let card_before = engine.doc().nodes.get(&card).unwrap().bounds;
        engine.selection.clear();
        engine.selection.insert(sec_id.clone());
        let se = engine
            .selection_overlay()
            .handles
            .iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap()
            .clone();
        engine.pointer_down_unified(sample(se.x, se.y, 110), false, false);
        engine.pointer_move_unified(&[sample(se.x + 120.0, se.y + 80.0, 120)], false);
        engine.pointer_up_unified(sample(se.x + 120.0, se.y + 80.0, 130));
        assert_eq!(engine.doc().nodes.get(&card).unwrap().bounds, card_before);
        assert!(engine.doc().nodes.get(&sec_id).unwrap().bounds.width > 480.0);
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn marquee_inside_populated_section_selects_children_not_section() {
        let (mut engine, sec_id, card) = setup_section_with_card();
        let card_b = engine.doc().nodes.get(&card).unwrap().bounds;
        let sec_b = engine.doc().nodes.get(&sec_id).unwrap().bounds;

        // Dragging empty interior space inside a populated Section starts a marquee & selects its child.
        engine.selection.clear();
        engine.pointer_down_unified(sample(sec_b.x + 20.0, sec_b.y + 20.0, 200), false, false);
        engine.pointer_move_unified(
            &[sample(
                card_b.x + card_b.width + 20.0,
                card_b.y + card_b.height + 20.0,
                210,
            )],
            false,
        );
        engine.pointer_up_unified(sample(
            card_b.x + card_b.width + 20.0,
            card_b.y + card_b.height + 20.0,
            220,
        ));
        assert!(engine.selection.contains(&card));
        assert!(!engine.selection.contains(&sec_id));

        // Clicking the Section border selects the Section itself.
        engine.selection.clear();
        engine.pointer_down_unified(
            sample(sec_b.x + sec_b.width, sec_b.y + 80.0, 230),
            false,
            false,
        );
        engine.pointer_up_unified(sample(sec_b.x + sec_b.width, sec_b.y + 80.0, 240));
        assert!(engine.selection.contains(&sec_id));
    }

    fn setup_bound_connector() -> (CanvasEngine, NodeId, NodeId, NodeId) {
        let mut engine = CanvasEngine::new(BoardId("connectors-3b".to_owned()));
        let vp = Vec2::new(1200.0, 800.0);
        let a = engine
            .create_card(Rect::new(80.0, 120.0, 140.0, 100.0), "Source")
            .unwrap();
        let b = engine
            .create_card(Rect::new(400.0, 260.0, 140.0, 100.0), "Target")
            .unwrap();
        let key = engine.handle_key_down(
            &KeyPress {
                key: "a",
                code: "KeyA",
                mods: 0,
                now_ms: 10,
            },
            vp,
        );
        assert!(key.handled);
        engine.pointer_down_unified(sample(220.0, 170.0, 20), false, false);
        engine.pointer_move_unified(&[sample(400.0, 310.0, 30)], false);
        assert!(engine.selection_overlay().connector_snap_point.is_some());
        assert!(engine.prepare_frame(vp).ink_segment_count() >= 3);
        engine.pointer_up_unified(sample(400.0, 310.0, 40));
        let conn_id = engine.selection.iter().next().unwrap().clone();
        (engine, conn_id, a, b)
    }

    #[test]
    fn elbow_connectors_bind_render_and_project_semantic_edges() {
        let (mut engine, conn_id, a, b) = setup_bound_connector();
        let vp = Vec2::new(1200.0, 800.0);
        let NodeKind::Connector { start, end, .. } =
            &engine.doc().nodes.get(&conn_id).unwrap().kind
        else {
            panic!("expected connector node");
        };
        assert_eq!(start.bound_node_id(), Some(&a));
        assert_eq!(end.bound_node_id(), Some(&b));
        assert!(engine.prepare_frame(vp).ink_segment_count() >= 3);

        let tree = engine.semantic_tree();
        let c_sem = tree.reading_order.iter().find(|n| n.id == conn_id).unwrap();
        assert_eq!(c_sem.source_id, Some(a));
        assert_eq!(c_sem.target_id, Some(b));
    }

    #[test]
    fn elbow_connectors_detach_on_target_delete_and_restore_on_undo() {
        let (mut engine, conn_id, a, b) = setup_bound_connector();
        let vp = Vec2::new(1200.0, 800.0);
        engine.selection.clear();
        engine.selection.insert(b.clone());
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        assert!(engine.check_invariants().is_ok());

        let NodeKind::Connector { start, end, .. } =
            &engine.doc().nodes.get(&conn_id).unwrap().kind
        else {
            panic!("expected connector");
        };
        assert_eq!(start.bound_node_id(), Some(&a));
        assert!(matches!(end, canvas_schema::ConnectorEndpoint::Free { .. }));

        assert!(engine.undo());
        assert!(engine.check_invariants().is_ok());
        let NodeKind::Connector { end, .. } = &engine.doc().nodes.get(&conn_id).unwrap().kind
        else {
            panic!("expected restored bound connector");
        };
        assert_eq!(end.bound_node_id(), Some(&b));
    }

    #[test]
    fn grouping_excludes_connectors_bound_to_external_nodes() {
        let (mut engine, conn_id, a, b) = setup_bound_connector();
        let vp = Vec2::new(1200.0, 800.0);
        let c = engine
            .create_card(Rect::new(80.0, 260.0, 140.0, 80.0), "Peer")
            .unwrap();
        // Selecting A + C + connector(A->B) groups A & C while keeping connector(A->B) outside!
        engine.selection.clear();
        engine.selection.insert(a.clone());
        engine.selection.insert(c.clone());
        engine.selection.insert(conn_id.clone());
        assert!(engine.selection_overlay().can_group);
        let _ = engine.run_action(ActionId::GroupSelection, vp);

        let group_id = engine.selection.iter().next().unwrap().clone();
        assert_eq!(
            engine.doc().nodes.get(&a).unwrap().parent,
            Some(group_id.clone())
        );
        assert_eq!(
            engine.doc().nodes.get(&c).unwrap().parent,
            Some(group_id.clone())
        );
        assert_eq!(engine.doc().nodes.get(&conn_id).unwrap().parent, None);
        assert_eq!(engine.doc().nodes.get(&b).unwrap().parent, None);

        // Selecting just A + external connector(A->B) cannot form a 1-node group.
        engine.selection.clear();
        engine.selection.insert(a);
        engine.selection.insert(conn_id);
        assert!(!engine.selection_overlay().can_group);
    }

    fn find_action(engine: &CanvasEngine, query: &str, id: &str) -> ActionDescriptor {
        engine
            .search_actions(query, true)
            .into_iter()
            .find(|a| a.id == id)
            .unwrap()
    }

    #[test]
    fn command_palette_toggle_actions_report_live_checked_state() {
        let mut engine = CanvasEngine::new(BoardId("palette-toggles".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        let vim_before = find_action(&engine, "vim", "editor.toggle_vim_mode");
        assert_eq!(vim_before.fallback_title, "Vim mode");
        assert_eq!(
            vim_before.check,
            Some(ActionCheckState {
                kind: ActionCheckKind::Checkbox,
                checked: false,
                mixed: false,
            })
        );
        assert!(
            engine
                .search_actions("toggle", true)
                .iter()
                .any(|a| a.id == "editor.toggle_vim_mode")
        );

        let _ = engine.run_action(ActionId::ToggleVimMode, vp);
        assert_eq!(
            find_action(&engine, "vim", "editor.toggle_vim_mode").check,
            Some(ActionCheckState {
                kind: ActionCheckKind::Checkbox,
                checked: true,
                mixed: false,
            })
        );

        // One-shot and multi-way cycle actions carry no check indicator.
        assert_eq!(find_action(&engine, "undo", "edit.undo").check, None);
        assert_eq!(
            find_action(&engine, "eraser", "eraser.toggle_mode").check,
            None
        );
    }

    #[test]
    fn command_palette_radio_actions_are_mutually_exclusive() {
        let mut engine = CanvasEngine::new(BoardId("palette-radio".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        let radio = |checked| {
            Some(ActionCheckState {
                kind: ActionCheckKind::Radio,
                checked,
                mixed: false,
            })
        };

        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_pixel").check,
            radio(true)
        );
        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_stroke").check,
            radio(false)
        );

        let _ = engine.run_action(ActionId::SetEraserModeStroke, vp);
        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_pixel").check,
            radio(false)
        );
        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_stroke").check,
            radio(true)
        );

        let _ = engine.run_action(ActionId::ToggleEraserMode, vp);
        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_pixel").check,
            radio(true)
        );
        assert_eq!(
            find_action(&engine, "eraser", "eraser.mode_stroke").check,
            radio(false)
        );
    }

    #[test]
    fn command_palette_clean_wording_and_separate_text_card_tools() {
        for meta in actions::ALL_ACTIONS {
            assert!(
                !meta.fallback_title.contains("Toggle "),
                "action {} still uses 'Toggle ' wording: {}",
                meta.key,
                meta.fallback_title
            );
            assert_ne!(meta.key, "editor.toggle_card_chrome");
            assert_ne!(meta.key, "board.create_card");
        }

        let mut engine = CanvasEngine::new(BoardId("palette-tools".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let card_action = find_action(&engine, "card", "tool.card");
        assert_eq!(card_action.fallback_title, "Card Tool");
        assert_eq!(card_action.shortcut.as_deref(), Some("S"));

        // S -> Card tool, T -> Text tool, Shift+S -> Section tool
        let _ = engine.handle_key_down(
            &KeyPress {
                key: "s",
                code: "KeyS",
                mods: 0,
                now_ms: 10,
            },
            vp,
        );
        assert_eq!(engine.tool_mode, ToolMode::Card);
        assert_eq!(engine.selection_overlay().hover_cursor, "crosshair");

        let _ = engine.handle_key_down(
            &KeyPress {
                key: "t",
                code: "KeyT",
                mods: 0,
                now_ms: 20,
            },
            vp,
        );
        assert_eq!(engine.tool_mode, ToolMode::Text);
        assert_eq!(engine.selection_overlay().hover_cursor, "text");

        let _ = engine.handle_key_down(
            &KeyPress {
                key: "S",
                code: "KeyS",
                mods: keymap::MOD_SHIFT,
                now_ms: 30,
            },
            vp,
        );
        assert_eq!(engine.tool_mode, ToolMode::Section);
    }

    fn assert_session_rect(session: &EditSessionView, expected: Rect) {
        assert!((session.screen_x - expected.x).abs() < 1e-4);
        assert!((session.screen_y - expected.y).abs() < 1e-4);
        assert!((session.screen_width - expected.width).abs() < 1e-4);
        assert!((session.screen_height - expected.height).abs() < 1e-4);
    }

    #[test]
    fn card_tool_click_places_blank_300x150_card_in_edit_mode() {
        use canvas_schema::{CardChrome, TextSizing};

        let mut engine = CanvasEngine::new(BoardId("blank-card-click".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        assert_eq!(
            engine.run_action(ActionId::ToolCard, vp),
            ActionEffect::Handled
        );
        assert_eq!(engine.tool_mode, ToolMode::Card);

        engine.pointer_down_unified(sample(400.0, 300.0, 10), false, false);
        assert!(engine.selection_overlay().creating_card.is_none());
        engine.pointer_up_unified(sample(402.0, 301.0, 20));

        assert_eq!(engine.tool_mode, ToolMode::Select);
        let session = engine.active_edit_session().unwrap();
        assert_eq!((session.text.as_str(), session.caret_utf16), ("", 0));
        assert_eq!(
            (session.style.chrome, session.style.sizing),
            (CardChrome::Card, TextSizing::AutoHeight)
        );
        assert_session_rect(&session, Rect::new(250.0, 225.0, 300.0, 150.0));
    }

    #[test]
    fn blank_card_stays_visible_styled_and_reeditable_after_exit() {
        let mut engine = CanvasEngine::new(BoardId("blank-card-rest".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        engine.set_tool_mode(ToolMode::Card);
        engine.pointer_down_unified(sample(400.0, 300.0, 10), false, false);
        engine.pointer_up_unified(sample(400.0, 300.0, 20));

        // Leaving an empty framed card does NOT auto-delete it.
        engine.end_editing();
        let cards = engine.visible_rendered_cards(vp);
        assert_eq!(cards.len(), 1);
        assert!(cards[0].layout.runs.is_empty());
        assert!((cards[0].screen_width - 300.0).abs() < 1e-4);
        assert!((cards[0].screen_height - 150.0).abs() < 1e-4);

        engine.set_selection_font(canvas_schema::TextFont::Sans);
        let styled = engine.visible_rendered_cards(vp);
        assert!(styled[0].screen_height >= 130.0);

        let cx = styled[0].screen_x + styled[0].screen_width * 0.5;
        let cy = styled[0].screen_y + styled[0].screen_height * 0.5;
        let reopened = engine.begin_editing_at(Vec2::new(cx, cy)).unwrap();
        assert_eq!(reopened.text, "");
    }

    #[test]
    fn card_tool_drag_previews_and_places_custom_sized_card() {
        use canvas_schema::CardChrome;

        let mut engine = CanvasEngine::new(BoardId("blank-card-drag".to_owned()));
        engine.set_tool_mode(ToolMode::Card);

        engine.pointer_down_unified(sample(100.0, 120.0, 10), false, false);
        engine.pointer_move_unified(&[sample(520.0, 360.0, 20)], false);
        let preview = engine.selection_overlay().creating_card.unwrap();
        assert!((preview.x - 100.0).abs() < 1e-4);
        assert!((preview.y - 120.0).abs() < 1e-4);
        assert!((preview.width - 420.0).abs() < 1e-4);
        assert!((preview.height - 240.0).abs() < 1e-4);

        engine.pointer_up_unified(sample(520.0, 360.0, 30));
        assert_eq!(engine.tool_mode, ToolMode::Select);
        assert!(engine.selection_overlay().creating_card.is_none());

        let session = engine.active_edit_session().unwrap();
        assert_eq!(session.style.chrome, CardChrome::Card);
        assert!((session.screen_width - 420.0).abs() < 1e-4);
        assert!((session.screen_height - 240.0).abs() < 1e-4);

        // Short drag (>= 6px) clamps to min 160x130.
        engine.end_editing();
        engine.set_tool_mode(ToolMode::Card);
        engine.pointer_down_unified(sample(600.0, 100.0, 40), false, false);
        engine.pointer_move_unified(&[sample(640.0, 130.0, 50)], false);
        engine.pointer_up_unified(sample(640.0, 130.0, 60));
        let clamped = engine.active_edit_session().unwrap();
        assert!((clamped.screen_width - 160.0).abs() < 1e-4);
        assert!((clamped.screen_height - 130.0).abs() < 1e-4);
    }

    #[test]
    fn loose_text_selection_bounds_hug_text_across_edit_shrink_and_resize() {
        use canvas_sync::Utf16Splice;

        let mut engine = CanvasEngine::new(BoardId("tight-loose-bounds".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        // 1. Click with Text tool, type a phrase, commit -> selection box hugs tightly.
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(100.0, 100.0), false);
        engine.select_pointer_up(Vec2::new(100.0, 100.0));
        let id = NodeId(engine.active_edit_session().unwrap().node_id);
        let _ = engine.apply_text_splice(
            &id,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Hello world".to_owned(),
            },
            11,
        );
        engine.end_editing();

        let (sb_long, card_long) = assert_selection_matches_card(&engine, &id, vp);
        let max_right = card_long
            .layout
            .runs
            .iter()
            .map(|r| r.x + r.width)
            .fold(0.0_f64, f64::max);
        assert!((sb_long.width - (max_right + 2.0)).abs() < 1e-4);
        assert!(sb_long.height > 20.0 && sb_long.height < 23.0);

        // 2. Re-edit and shrink text to "Hi" -> selection box & persisted bounds shrink cleanly.
        let _ = engine.begin_editing_node(&id);
        let _ = engine.apply_text_splice(
            &id,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 11,
                insert_text: "Hi".to_owned(),
            },
            2,
        );
        engine.end_editing();
        let (sb_short, _) = assert_selection_matches_card(&engine, &id, vp);
        assert!(sb_short.width < sb_long.width * 0.4);
        assert!(sb_short.width < 24.0);
        let persisted = engine.doc().nodes.get(&id).unwrap().bounds;
        assert!((persisted.width - sb_short.width).abs() < 1e-4);
        assert!((persisted.height - sb_short.height).abs() < 1e-4);

        // 3. Dragged AutoHeight loose text hugs single-line height and shrinks when widened.
        engine.set_tool_mode(ToolMode::Text);
        engine.select_pointer_down(Vec2::new(200.0, 200.0), false);
        engine.select_pointer_move(Vec2::new(310.0, 290.0), false);
        engine.select_pointer_up(Vec2::new(310.0, 290.0));
        let wrap_id = NodeId(engine.active_edit_session().unwrap().node_id);
        let _ = engine.apply_text_splice(
            &wrap_id,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "One two three four five six".to_owned(),
            },
            27,
        );
        engine.end_editing();
        let (sb_wrapped, _) = assert_selection_matches_card(&engine, &wrap_id, vp);
        assert!((sb_wrapped.width - 110.0).abs() < 1e-4);
        assert!(sb_wrapped.height > sb_short.height * 1.8);

        // Drag East border (no visible middle E handle) wider to 500px -> lines unwrap back to 1 line and box height collapses.
        let east_edge = Vec2::new(
            sb_wrapped.x + sb_wrapped.width,
            sb_wrapped.y + sb_wrapped.height * 0.5,
        );
        engine.select_pointer_down(east_edge, false);
        engine.select_pointer_move(Vec2::new(east_edge.x + 390.0, east_edge.y), false);
        engine.select_pointer_up(Vec2::new(east_edge.x + 390.0, east_edge.y));
        let (sb_wide, _) = assert_selection_matches_card(&engine, &wrap_id, vp);
        assert!((sb_wide.width - 500.0).abs() < 1e-4);
        assert!((sb_wide.height - sb_short.height).abs() < 1e-4);
    }
}
