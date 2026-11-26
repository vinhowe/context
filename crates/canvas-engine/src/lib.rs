//! Headless sans-IO canvas engine: pure command resolution, exhaustive tool state machine,
//! zero-copy GPU draw buffer preparation, Flight Recorder, and Semantic Tree projection.

mod actions;
mod eraser;
mod frame;
mod ink;
mod keymap;
mod resolve;
mod state;

use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, Command, InputEvent, Node, NodeId, NodeKind, Rejection, SemanticNode, SemanticRole,
    SemanticTree, StylusSample, ToolPreferences,
};
use canvas_sync::{BoardDoc, InvariantViolation, PlainTextCrdt, TextCrdt, UndoStack};
use eraser::{begin_erase, cancel_erase, finalize_erase_patch, sweep_erase};
use ink::{begin_wet_stroke, finalize_wet_stroke, push_wet_sample};
use std::collections::{BTreeMap, VecDeque};

pub use actions::{ActionDescriptor, ActionEffect, ActionId};
pub use frame::{
    FrameScratch, GpuFrame, INK_FLOATS_PER_BATCH, INK_FLOATS_PER_SEGMENT, RECT_FLOATS_PER_INSTANCE,
};
pub use keymap::{KeyOutcome, KeyPress, MOD_ALT, MOD_PRIMARY, MOD_SHIFT, SpringHold};
pub use resolve::resolve_command;
pub use state::{ActiveErase, ToolMode, ToolState, WetInkStroke};

const MAX_FLIGHT_RECORDER_EVENTS: usize = 2_048;
const MAX_ACTION_MRU: usize = 32;

/// Headless, deterministic canvas session owning truth, camera, undo, and frame scratch buffers.
#[derive(Debug)]
pub struct CanvasEngine {
    pub doc: BoardDoc,
    pub camera: Camera,
    pub tool_mode: ToolMode,
    pub previous_tool: ToolMode,
    pub tool: ToolState,
    pub prefs: ToolPreferences,
    pub undo: UndoStack,
    pub text: PlainTextCrdt,
    pub(crate) space_pan_active: bool,
    pub(crate) spring_hold: Option<SpringHold>,
    action_mru: Vec<ActionId>,
    next_id_seq: u64,
    flight_recorder: VecDeque<InputEvent>,
    scratch: FrameScratch,
}

impl CanvasEngine {
    #[must_use]
    pub fn new(board_id: BoardId) -> Self {
        Self {
            doc: BoardDoc::new(board_id),
            camera: Camera::default(),
            tool_mode: ToolMode::Select,
            previous_tool: ToolMode::Eraser,
            tool: ToolState::Idle,
            prefs: ToolPreferences::default(),
            undo: UndoStack::default(),
            text: PlainTextCrdt::default(),
            space_pan_active: false,
            spring_hold: None,
            action_mru: Vec::with_capacity(MAX_ACTION_MRU),
            next_id_seq: 1,
            flight_recorder: VecDeque::with_capacity(MAX_FLIGHT_RECORDER_EVENTS),
            scratch: FrameScratch::default(),
        }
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
        let id = self.alloc_node_id("card");
        let z_order = format!("a{:06}", self.next_id_seq);
        let fill = Oklch::new(0.68, 0.12, 255.0, 0.22);
        let node = Node {
            id: id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order,
            kind: NodeKind::Card {
                text_key: id.0.clone(),
                fill,
            },
            extra: BTreeMap::new(),
        };
        self.dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })?;
        self.text.apply_utf16_splice(
            &id.0,
            &canvas_sync::Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: label.to_owned(),
            },
        );
        Ok(id)
    }

    /// Single mutation choke point: validates command, commits atomic patch, and records undo.
    ///
    /// # Errors
    /// Returns [`Rejection`] without mutating the document if validation fails.
    pub fn dispatch(&mut self, cmd: &Command) -> Result<(), Rejection> {
        let patch = resolve_command(&self.doc, cmd)?;
        self.doc.apply_patch(&patch);
        self.undo.record(&patch);
        Ok(())
    }

    pub fn undo(&mut self) -> bool {
        let Some(patch) = self.undo.pop_undo() else {
            return false;
        };
        self.doc.apply_patch(&patch);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(patch) = self.undo.pop_redo() else {
            return false;
        };
        self.doc.apply_patch(&patch);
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
        self.scratch
            .build(&self.doc, &self.tool, self.camera, viewport)
    }

    /// Borrow the latest prepared GPU buffers without rebuilding.
    #[must_use]
    pub fn scratch(&self) -> &FrameScratch {
        &self.scratch
    }

    /// Project the canonical Semantic Tree powering `VoiceOver`, ARIA, and AI MCP tools.
    #[must_use]
    pub fn semantic_tree(&self) -> SemanticTree {
        let mut nodes: Vec<SemanticNode> = self
            .doc
            .nodes
            .values()
            .map(|n| self.project_semantic_node(n))
            .collect();

        nodes.sort_by(|a, b| {
            a.screen_rect
                .y
                .total_cmp(&b.screen_rect.y)
                .then_with(|| a.screen_rect.x.total_cmp(&b.screen_rect.x))
        });

        SemanticTree {
            reading_order: nodes,
        }
    }

    /// Assert all board invariants hold.
    ///
    /// # Errors
    /// Returns an [`InvariantViolation`] if any invariant is broken.
    pub fn check_invariants(&self) -> Result<(), InvariantViolation> {
        self.doc.check_invariants()
    }

    fn alloc_node_id(&mut self, prefix: &str) -> NodeId {
        let seq = self.next_id_seq;
        self.next_id_seq = self.next_id_seq.saturating_add(1);
        NodeId(format!("{prefix}-{seq}"))
    }

    fn cancel_active_tool(&mut self) {
        let prev = core::mem::take(&mut self.tool);
        if let ToolState::Erasing(erase) = prev {
            cancel_erase(erase, &mut self.doc);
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
                let seq = &mut self.next_id_seq;
                sweep_erase(&mut active, &mut self.doc, world, || {
                    let id = *seq;
                    *seq = seq.saturating_add(1);
                    NodeId(format!("ink-{id}"))
                });
                self.tool = ToolState::Erasing(active);
            }
            ToolMode::Select => {}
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
                let seq = &mut self.next_id_seq;
                for sample in samples {
                    if sample.is_predicted || !sample.screen.is_finite() {
                        continue;
                    }
                    let world = self.camera.screen_to_world(sample.screen);
                    sweep_erase(erase, &mut self.doc, world, || {
                        let id = *seq;
                        *seq = seq.saturating_add(1);
                        NodeId(format!("ink-{id}"))
                    });
                }
            }
            ToolState::Idle
            | ToolState::Translating { .. }
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {}
        }
    }

    fn on_pointer_up(&mut self, sample: StylusSample) {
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
            }
            ToolState::Erasing(mut erase) => {
                if sample.screen.is_finite() {
                    let world = self.camera.screen_to_world(sample.screen);
                    let seq = &mut self.next_id_seq;
                    sweep_erase(&mut erase, &mut self.doc, world, || {
                        let id = *seq;
                        *seq = seq.saturating_add(1);
                        NodeId(format!("ink-{id}"))
                    });
                }
                if let Some(patch) = finalize_erase_patch(&erase, &mut self.doc) {
                    self.undo.record(&patch);
                }
            }
            ToolState::Idle
            | ToolState::Translating { .. }
            | ToolState::EditingText { .. }
            | ToolState::InteractingWidget { .. } => {}
        }
    }

    fn project_semantic_node(&self, n: &Node) -> SemanticNode {
        let top_left = self
            .camera
            .world_to_screen(Vec2::new(n.bounds.x, n.bounds.y));
        let z = Camera::clamped_zoom(self.camera.zoom);
        let screen_rect = Rect::new(
            top_left.x,
            top_left.y,
            n.bounds.width * z,
            n.bounds.height * z,
        );
        let (role, label) = match &n.kind {
            NodeKind::Card { text_key, .. } => {
                let text = self.text.get_text(text_key);
                let label = if text.is_empty() {
                    "Empty card".to_owned()
                } else {
                    text
                };
                (SemanticRole::Card, label)
            }
            NodeKind::Ink(_) => (SemanticRole::InkStroke, "Ink stroke".to_owned()),
            NodeKind::Media { .. } => (SemanticRole::Media, "Media".to_owned()),
            NodeKind::Widget { bundle_id, .. } => {
                (SemanticRole::Widget, format!("Widget {bundle_id}"))
            }
        };
        SemanticNode {
            id: n.id.clone(),
            role,
            label,
            screen_rect,
            children: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!((engine.doc.nodes.get(&id).unwrap().bounds.x - 60.0).abs() < 1e-9);

        assert!(engine.undo());
        assert!((engine.doc.nodes.get(&id).unwrap().bounds.x - 10.0).abs() < 1e-9);
        assert!(engine.redo());
        assert!((engine.doc.nodes.get(&id).unwrap().bounds.x - 60.0).abs() < 1e-9);

        let frame = engine.prepare_frame(Vec2::new(1280.0, 720.0));
        assert_eq!(frame.rect_count(), 1);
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
        assert!(engine.doc.nodes.is_empty());

        engine.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 200)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(50.0, 50.0, 208)]));
        engine.handle_input(&InputEvent::PointerUp(sample(80.0, 60.0, 216)));
        assert_eq!(engine.doc.nodes.len(), 1);
        assert!(engine.check_invariants().is_ok());
        assert!(engine.undo());
        assert!(engine.doc.nodes.is_empty());
    }

    #[test]
    fn vector_split_eraser_splits_stroke_and_undoes_atomically() {
        let mut engine = CanvasEngine::new(BoardId("erase-test".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        // Horizontal line from x=0 to x=120 along y=50
        engine.handle_input(&InputEvent::PointerDown(sample(0.0, 50.0, 10)));
        let pts: Vec<StylusSample> = (1..=12)
            .map(|i| sample(f64::from(i) * 10.0, 50.0, 10 + i64::from(i) * 8))
            .collect();
        engine.handle_input(&InputEvent::PointerMove(pts));
        engine.handle_input(&InputEvent::PointerUp(sample(120.0, 50.0, 120)));
        assert_eq!(engine.doc.nodes.len(), 1);

        // Double-tap switches Ink -> Eraser
        assert_eq!(engine.toggle_previous_tool(), ToolMode::Eraser);

        // Swipe vertically through the middle (x=60, y=20..80)
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 200)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(60.0, 80.0, 216)]));
        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 80.0, 224)));

        assert_eq!(engine.doc.nodes.len(), 2);
        assert!(engine.check_invariants().is_ok());

        // One undo restores the single original unsplit stroke
        assert!(engine.undo());
        assert_eq!(engine.doc.nodes.len(), 1);
        assert!(engine.redo());
        assert_eq!(engine.doc.nodes.len(), 2);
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
        assert_eq!(engine.doc.nodes.len(), 1);

        engine.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 50.0, 200)));

        // Mid-drag: stroke stays in doc, segments pack at full alpha (bead-free isolation),
        // and its ink batch carries the dimmed opacity.
        assert_eq!(engine.doc.nodes.len(), 1);
        let preview = engine.prepare_frame(Vec2::new(800.0, 600.0));
        assert!((preview.ink_floats[7] - 1.0).abs() < 0.01);
        assert_eq!(preview.ink_batch_count(), 1);
        assert!(preview.ink_batches[2] < 0.35);

        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 50.0, 210)));
        assert!(engine.doc.nodes.is_empty());
        assert!(engine.undo());
        assert_eq!(engine.doc.nodes.len(), 1);
    }

    #[test]
    fn dimmed_stroke_preserves_z_order_between_opaque_strokes() {
        let mut engine = CanvasEngine::new(BoardId("z-order".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        // Stroke 1 (bottom, y=40), Stroke 2 (middle, y=200), Stroke 3 (top, y=40 crossing Stroke 1)
        for &(y, t) in &[(40.0, 10_i64), (200.0, 100), (40.0, 200)] {
            engine.handle_input(&InputEvent::PointerDown(sample(0.0, y, t)));
            engine.handle_input(&InputEvent::PointerMove(vec![sample(100.0, y, t + 10)]));
            engine.handle_input(&InputEvent::PointerUp(sample(100.0, y, t + 20)));
        }
        // Erase only Stroke 2 (middle) in whole-stroke mode
        engine.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(50.0, 200.0, 300)));

        let frame = engine.prepare_frame(Vec2::new(800.0, 600.0));
        // Must split into 3 z-ordered batches: [opaque bottom, dimmed middle, opaque top]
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

        // Hold `E` for 260ms -> switches to Eraser then snaps back to Ink on key-up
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

        // Quick tap `E` (50ms) -> stays in Eraser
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

        // User keybind override (`tool.ink` -> `M`) takes precedence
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

        // Fuzzy search finds Eraser by alias "rub" and shows disabled Undo dimmed
        let results = engine.search_actions("rub", true);
        assert_eq!(results.first().map(|a| a.id.as_str()), Some("tool.eraser"));
        let all = engine.search_actions("", true);
        let undo = all.iter().find(|a| a.id == "edit.undo");
        assert!(undo.is_some_and(|a| !a.enabled && a.shortcut.as_deref() == Some("⌘Z")));
    }
}
