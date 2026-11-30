//! Headless sans-IO canvas engine: pure command resolution, exhaustive tool state machine,
//! zero-copy GPU draw buffer preparation, Flight Recorder, authoritative sync client,
//! and Semantic Tree projection.

mod action_toast;
#[cfg(test)]
mod action_toast_tests;
mod actions;
mod align;
mod clipboard;
mod connector;
mod editing;
mod ephemeral;
mod ephemeral_draft;
mod ephemeral_peer;
mod ephemeral_spring;
#[cfg(test)]
mod ephemeral_tests;
mod eraser;
mod fonts;
mod frame;
mod geometry;
mod hierarchy;
mod ink;
mod inspect;
mod keymap;
mod layout_cache;
mod pack_media;
mod pack_viewport;
mod png_encode;
mod presence;
mod raster;
mod resolve;
mod scene;
mod select;
mod selection_style;
mod semantic;
mod slug;
mod spatial;
mod state;
mod widget;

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
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::{Arc, Mutex};

pub use action_toast::{ActionOutcome, ActionToast, InvocationSource, ToastTone};
pub use actions::{ActionCheckKind, ActionCheckState, ActionDescriptor, ActionEffect, ActionId};
pub use editing::{EditSessionView, RenderedCard, VisibleConnector, VisibleSection};
pub use fonts::FontRegistry;
pub use frame::{
    DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT, FrameScratch,
    GLYPH_FLOATS_PER_INSTANCE, GlyphInstance, GpuFrame, IMAGE_FLOATS_PER_QUAD,
    INK_FLOATS_PER_SEGMENT, ImageAssetDescriptor, ImageAssetKind, ImageQuadInstance,
    RECT_FLOATS_PER_INSTANCE, SLUG_FLOATS_PER_CURVE, SlugBand, SlugCurve, pack_u23_bits,
};
pub use inspect::{
    CameraInspection, CanvasViewportInspection, CardInspection, CardRunInspection,
    ConnectorHandleInspection, ConnectorInspection, MediaInspection, PeerInspection,
    PointHandleInspection, PointInspection, RectInspection, SectionInspection,
    SelectionBoxInspection, SelectionInspection, SnapGuideInspection, ViewportInspection,
    WidgetInspection,
};
pub use keymap::{KeyOutcome, KeyPress, MOD_ALT, MOD_PRIMARY, MOD_SHIFT, SpringHold};
pub use layout_cache::{CardLayoutCache, DEFAULT_LAYOUT_CACHE_CAPACITY, LayoutCacheKey};
pub use pack_media::{
    IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED, MAX_PREFETCH_OFFSCREEN_MEDIA, MediaAssetStatus,
};
pub use presence::{PresenceStep, ScreenPeerPresence};
pub use raster::{
    MAX_RENDER_HEIGHT, MAX_RENDER_WIDTH, RenderOptions, compute_fit_camera, render_frame_to_png,
};
pub use resolve::resolve_command;
pub use select::{
    ConnectorHandlesView, ContextAction, ScreenBox, ScreenHandle, ScreenSnapGuide,
    SelectionOverlayView,
};
pub use selection_style::{
    ConnectorStyleView, InkStyleView, PropertyState, SectionStyleView, TEXT_FONT_SIZE_MAX_PX,
    TEXT_FONT_SIZE_MIN_PX, TEXT_SIZE_PRESETS, TextSizePreset, TextStyleView,
};
pub use semantic::project_semantic_tree;
pub use slug::{
    CachedSlugGlyph, SlugGlyphCache, SlugGlyphKey, coords_hash, extract_font_glyph_curves,
    extract_ratex_path_curves,
};
pub use state::{
    ActiveErase, InputModality, ResizeHandle, SnapGuide, ToolMode, ToolState, WetInkStroke,
};
pub use widget::{InkOcrResult, PendingOcrStroke, VisibleWidget, WidgetCreateSpec};

const MAX_FLIGHT_RECORDER_EVENTS: usize = 2_048;
const MAX_ACTION_MRU: usize = 32;
pub(crate) const MAX_CAMERA_ORIGIN: f64 = 1e15;
pub(crate) const MAX_WORLD_COORD: f64 = 1e15;

pub(crate) fn is_bounded_world(world: Vec2) -> bool {
    world.is_finite() && world.x.abs() <= MAX_WORLD_COORD && world.y.abs() <= MAX_WORLD_COORD
}

pub(crate) fn is_safe_camera(cam: Camera) -> bool {
    cam.origin.is_finite()
        && cam.zoom.is_finite()
        && cam.zoom > 0.0
        && cam.origin.x.abs() <= MAX_CAMERA_ORIGIN
        && cam.origin.y.abs() <= MAX_CAMERA_ORIGIN
}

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
    pub(crate) clipboard: Option<clipboard::ClipboardPayload>,
    pub(crate) smart_dup: Option<clipboard::SmartDuplicateState>,
    peers: PeerTracker,
    action_mru: Vec<ActionId>,
    next_id_seq: u64,
    next_gesture_id: u64,
    active_gesture_id: Option<u64>,
    flight_recorder: VecDeque<InputEvent>,
    is_dark: bool,
    viewport: Vec2,
    dpr: f64,
    editing_section: Option<NodeId>,
    editing_connector: Option<NodeId>,
    fonts: FontRegistry,
    loaded_fallback_scripts: u32,
    layout_runtime: Mutex<layout_cache::LayoutRuntime>,
    slug_cache: slug::SlugGlyphCache,
    media_statuses: HashMap<(String, Option<u32>), MediaAssetStatus>,
    needs_redraw: bool,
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
            clipboard: None,
            smart_dup: None,
            peers: PeerTracker::default(),
            action_mru: Vec::with_capacity(MAX_ACTION_MRU),
            next_id_seq: 1,
            next_gesture_id: 1,
            active_gesture_id: None,
            flight_recorder: VecDeque::with_capacity(MAX_FLIGHT_RECORDER_EVENTS),
            is_dark: true,
            viewport: Vec2::new(1280.0, 800.0),
            dpr: 1.0,
            editing_section: None,
            editing_connector: None,
            fonts: FontRegistry::default(),
            loaded_fallback_scripts: 0,
            layout_runtime: Mutex::new(layout_cache::LayoutRuntime::default()),
            slug_cache: slug::SlugGlyphCache::new(),
            media_statuses: HashMap::new(),
            needs_redraw: false,
            scratch: FrameScratch::default(),
        }
    }

    /// Update active canvas color scheme so GPU card/widget surfaces match host light/dark mode.
    pub fn set_theme_dark(&mut self, is_dark: bool) {
        self.is_dark = is_dark;
    }

    /// Update active host device pixel ratio (used by `inspect_viewport`).
    pub fn set_dpr(&mut self, dpr: f64) {
        if dpr.is_finite() && dpr > 0.0 {
            self.dpr = dpr;
        }
    }

    #[must_use]
    pub const fn dpr(&self) -> f64 {
        self.dpr
    }

    #[must_use]
    pub const fn viewport(&self) -> Vec2 {
        self.viewport
    }

    /// Record whether a `Section` title is currently being edited inline in the host shell.
    pub fn set_editing_section(&mut self, id: Option<NodeId>) {
        if self.editing_section != id {
            self.editing_section = id;
            self.needs_redraw = true;
        }
    }

    /// Record whether a `Connector` label is currently being edited inline in the host shell.
    pub fn set_editing_connector(&mut self, id: Option<NodeId>) {
        if self.editing_connector != id {
            self.editing_connector = id;
            self.needs_redraw = true;
        }
    }

    /// Update client-reported media texture status without triggering an infinite redraw loop.
    pub fn set_media_asset_status(
        &mut self,
        sha256: &str,
        page_index: Option<u32>,
        status: MediaAssetStatus,
    ) {
        if sha256.is_empty() {
            return;
        }
        self.media_statuses
            .insert((sha256.to_ascii_lowercase(), page_index), status);
    }

    /// Project typed screen-space viewport inspection state for E2E & debug hooks.
    #[must_use]
    pub fn inspect_viewport(&self) -> CanvasViewportInspection {
        inspect::inspect_viewport_with(self, self.viewport, self.dpr)
    }

    /// Project typed screen-space viewport inspection state for explicit `(viewport, dpr)`.
    #[must_use]
    pub fn inspect_viewport_with(&self, viewport: Vec2, dpr: f64) -> CanvasViewportInspection {
        inspect::inspect_viewport_with(self, viewport, dpr)
    }

    /// Register raw TrueType/OpenType font bytes into the engine's shared font registry.
    ///
    /// Bumps `font_generation`, syncs voice fonts into `parley::FontContext`, clears `CardLayoutCache`,
    /// resets `SlugGlyphCache` + `FrameScratch` Slug buffers only when an existing key's bytes are
    /// replaced, and marks `needs_redraw = true`.
    #[allow(clippy::needless_pass_by_value)]
    pub fn register_font(&mut self, key: String, bytes: Vec<u8>) -> bool {
        let outcome = self.fonts.register_detailed(&key, bytes);
        if !outcome.changed {
            return false;
        }
        if !outcome.is_math_font {
            if outcome.replaced_existing {
                self.loaded_fallback_scripts =
                    self.fonts.iter_voice_blobs().fold(0_u32, |acc, (_, b)| {
                        acc | canvas_layout::detect_font_script_mask(b.data())
                    });
            } else if let Some(blob) = &outcome.blob {
                self.loaded_fallback_scripts |= canvas_layout::detect_font_script_mask(blob.data());
            }
            self.scratch
                .clear_needed_fallback_scripts(self.loaded_fallback_scripts);
        }
        if let Ok(rt) = self.layout_runtime.get_mut() {
            rt.cache.clear();
            if !outcome.is_math_font {
                if outcome.replaced_existing {
                    rt.shaper.rebuild_voice_blobs(self.fonts.iter_voice_blobs());
                } else if let Some(blob) = outcome.blob {
                    let _ = rt.shaper.register_voice_blob(&outcome.canonical_key, blob);
                }
            }
        }
        if outcome.replaced_existing {
            self.slug_cache.clear();
            self.scratch.reset_slug_buffers();
        }
        self.needs_redraw = true;
        true
    }

    /// Bitmask of non-Latin / emoji script classes (`CJK = 1`, `ARABIC = 2`, `EMOJI = 4`,
    /// `OTHER_NON_LATIN = 8`, `HEBREW = 16`, `THAI = 32`, `DEVANAGARI = 64`) that hit `.notdef`
    /// during shaping and are not yet fulfilled by a registered fallback font.
    #[must_use]
    pub fn needed_fallback_scripts(&self) -> u32 {
        let shaper_needed = self
            .layout_runtime
            .lock()
            .map_or(0, |rt| rt.shaper.needed_fallback_scripts());
        (self.scratch.needed_fallback_scripts() | shaper_needed) & !self.loaded_fallback_scripts
    }

    /// Load all `.ttf` font files from `dir` on disk through [`CanvasEngine::register_font`].
    ///
    /// # Errors
    /// Returns an `std::io::Error` if `dir` cannot be read or any `.ttf` read fails.
    pub fn load_fonts_from_dir(&mut self, dir: &std::path::Path) -> std::io::Result<usize> {
        let mut paths = Vec::new();
        for entry in std::fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("ttf"))
            {
                paths.push(path);
            }
        }
        paths.sort();
        let mut loaded = 0_usize;
        for path in paths {
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let bytes = std::fs::read(&path)?;
            let _ = self.register_font(stem.to_owned(), bytes);
            loaded = loaded.saturating_add(1);
        }
        Ok(loaded)
    }

    /// True if a font registration or invalidation requested an immediate redraw.
    #[must_use]
    pub const fn needs_redraw(&self) -> bool {
        self.needs_redraw
    }

    /// Return and clear the `needs_redraw` flag.
    pub fn take_needs_redraw(&mut self) -> bool {
        core::mem::take(&mut self.needs_redraw)
    }

    /// Borrow registered font assets (used by `canvas-layout` shaping and GPU vector glyph packing).
    #[must_use]
    pub fn fonts(&self) -> &FontRegistry {
        &self.fonts
    }

    /// Borrow the append-only [`SlugGlyphCache`].
    #[must_use]
    pub const fn slug_cache(&self) -> &slug::SlugGlyphCache {
        &self.slug_cache
    }

    /// Mutably borrow [`SlugGlyphCache`] (for M2a GPU glyph packing).
    pub fn slug_cache_mut(&mut self) -> &mut slug::SlugGlyphCache {
        &mut self.slug_cache
    }

    /// Split-borrow `(&mut SlugGlyphCache, &mut FrameScratch, &FontRegistry)` for M2a packing.
    pub fn slug_pack_parts_mut(
        &mut self,
    ) -> (&mut slug::SlugGlyphCache, &mut FrameScratch, &FontRegistry) {
        (&mut self.slug_cache, &mut self.scratch, &self.fonts)
    }

    /// Pack or reuse a cached font glyph in `FrameScratch` using a registered `font_blob_id`.
    pub fn pack_slug_font_glyph(
        &mut self,
        font_blob_id: u64,
        font_index: u32,
        normalized_coords: &[i16],
        glyph_id: u32,
    ) -> Option<slug::CachedSlugGlyph> {
        let blob = self.fonts.blob_by_id(font_blob_id)?;
        self.slug_cache.get_or_insert_font_glyph(
            &mut self.scratch,
            blob.data(),
            font_blob_id,
            font_index,
            normalized_coords,
            glyph_id,
        )
    }

    /// Pack or reuse a cached filled `RaTeX` path contour in `FrameScratch`.
    pub fn pack_slug_path(
        &mut self,
        path_hash: u64,
        commands: &[ratex_types::path_command::PathCommand],
    ) -> Option<slug::CachedSlugGlyph> {
        self.slug_cache
            .get_or_insert_path(&mut self.scratch, path_hash, commands)
    }

    /// Return `(hits, misses, cached_entries)` from `CardLayoutCache`.
    #[must_use]
    pub fn layout_cache_stats(&self) -> (u64, u64, usize) {
        if let Ok(rt) = self.layout_runtime.lock() {
            (rt.cache.hits(), rt.cache.misses(), rt.cache.len())
        } else {
            (0, 0, 0)
        }
    }

    /// Shape and cache a card layout using the engine's `parley` + `RaTeX` runtime and `CardLayoutCache`.
    #[must_use]
    pub fn layout_card(
        &self,
        text: &str,
        width: f64,
        style: &CardStyle,
    ) -> Arc<canvas_layout::CardLayout> {
        let font_gen = self.fonts.generation();
        if let Ok(mut rt) = self.layout_runtime.lock() {
            return rt.layout_card(text, width, style, font_gen);
        }
        Arc::new(canvas_layout::layout_card_styled_with_context(
            text,
            width,
            style,
            None,
            &canvas_layout::RatexMathLayouter,
        ))
    }

    /// Borrow the current optimistic board document (`SyncClient::view_doc`).
    #[must_use]
    pub const fn doc(&self) -> &BoardDoc {
        &self.sync.view_doc
    }

    pub(crate) fn layout_hook(&self) -> (&Mutex<layout_cache::LayoutRuntime>, u64) {
        (&self.layout_runtime, self.fonts.generation())
    }

    pub(crate) fn effective_scene(&self) -> scene::EffectiveScene<'_> {
        scene::EffectiveScene::live_with_layout(
            &self.sync.view_doc,
            &self.tool,
            &self.peers,
            &self.layout_runtime,
            self.fonts.generation(),
        )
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
                if changed {
                    if let Some(cid) = remote_peer {
                        self.peers.on_peer_committed(&cid);
                    }
                    self.reconcile_tool_after_sync(true);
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
            other => {
                let prev_seq = self.sync.last_seen_seq;
                let rebuilt = match &other {
                    SyncServerMsg::Snapshot { server_seq, .. } => *server_seq >= prev_seq,
                    _ => true,
                };
                let changed = self.sync.receive_server_msg(other);
                if changed && rebuilt {
                    self.reconcile_tool_after_sync(true);
                }
                changed
            }
        }
    }

    /// Decode and apply a `CANV1` (`postcard` + `lz4_flex`) binary board snapshot.
    ///
    /// # Errors
    /// Returns an error string if the binary snapshot header, LZ4 block, or payload is invalid.
    pub fn receive_snapshot_bin(&mut self, bytes: &[u8]) -> Result<bool, String> {
        let msg = canvas_sync::decode_snapshot_bin(bytes)?;
        Ok(self.receive_sync_msg(msg))
    }

    /// Encode the authoritative synced `server_doc` at `last_seen_seq` as a `CANV1` binary snapshot
    /// for local persistent client caching.
    ///
    /// # Errors
    /// Returns an error string if binary encoding fails.
    pub fn export_snapshot_bin(&self) -> Result<Vec<u8>, String> {
        let msg = self.sync.export_server_snapshot_msg();
        canvas_sync::encode_snapshot_bin(&msg)
    }

    /// Current authoritative server sequence number hydrated on this engine.
    #[must_use]
    pub const fn last_seen_seq(&self) -> u64 {
        self.sync.last_seen_seq
    }

    /// Lightweight per-frame overlay presence bitmask so shells skip JSON FFI roundtrips
    /// when no widgets, selection chrome, or card editor are active:
    /// - bit 0 (`1`): document contains at least one widget or an active widget interaction
    /// - bit 1 (`2`): active selection, hover, or interactive selection/creation gesture
    /// - bit 2 (`4`): active Focus-Swap card editor session
    #[must_use]
    pub fn frame_overlay_flags(&self) -> u32 {
        let mut flags = 0_u32;
        if matches!(self.tool, ToolState::InteractingWidget { .. })
            || self
                .sync
                .view_doc
                .nodes
                .values()
                .any(|n| matches!(n.kind, NodeKind::Widget { .. }))
        {
            flags |= 1;
        }
        if !self.selection.is_empty()
            || self.hovered_node.is_some()
            || matches!(
                self.tool,
                ToolState::Marquee { .. }
                    | ToolState::Lasso { .. }
                    | ToolState::Dragging { .. }
                    | ToolState::Resizing { .. }
                    | ToolState::Rotating { .. }
                    | ToolState::CreatingText { .. }
                    | ToolState::CreatingCard { .. }
                    | ToolState::CreatingSection { .. }
                    | ToolState::CreatingConnector(_)
                    | ToolState::DraggingConnectorEnd { .. }
                    | ToolState::EditingText { .. }
            )
        {
            flags |= 2;
        }
        if matches!(self.tool, ToolState::EditingText { .. }) {
            flags |= 4;
        }
        flags
    }

    fn reconcile_originals_map(
        originals: &mut BTreeMap<NodeId, Node>,
        nodes: &BTreeMap<NodeId, Node>,
    ) -> bool {
        originals.retain(|id, _| nodes.contains_key(id));
        for orig in originals.values_mut() {
            select::sync_snapshot_links(orig, nodes);
        }
        originals.is_empty()
    }

    fn reconcile_alt_clones(
        ac: &mut state::AltDragClones,
        originals: &BTreeMap<NodeId, Node>,
        nodes: &BTreeMap<NodeId, Node>,
        stale_clones: &mut Vec<NodeId>,
        view_rebuilt: bool,
    ) -> bool {
        for (old_id, clone_id) in &ac.id_remap {
            let keep =
                originals.contains_key(old_id) && (view_rebuilt || nodes.contains_key(clone_id));
            if !keep {
                stale_clones.push(clone_id.clone());
            }
        }
        ac.id_remap.retain(|old_id, clone_id| {
            originals.contains_key(old_id) && (view_rebuilt || nodes.contains_key(clone_id))
        });
        let live_clones: BTreeSet<NodeId> = ac.id_remap.values().cloned().collect();
        ac.clones.retain(|id, _| live_clones.contains(id));
        ac.root_ids.retain(|id| live_clones.contains(id));
        ac.text_copies
            .retain(|(key, _)| live_clones.iter().any(|id| id.0 == *key));
        for (old_id, clone_id) in &ac.id_remap {
            if let Some(clone) = ac.clones.get_mut(clone_id) {
                if let Some(orig) = originals.get(old_id) {
                    clone.parent = orig
                        .parent
                        .as_ref()
                        .map(|pid| ac.id_remap.get(pid).cloned().unwrap_or_else(|| pid.clone()));
                }
                sanitize_alt_clone_links(clone, nodes, &live_clones);
            }
        }
        ac.clones.is_empty()
    }

    fn reconcile_dragging_state(
        drag: &mut state::DraggingState,
        nodes: &BTreeMap<NodeId, Node>,
        stale_clones: &mut Vec<NodeId>,
        view_rebuilt: bool,
    ) -> bool {
        let empty = Self::reconcile_originals_map(&mut drag.originals, nodes);
        drag.pre_detached_bases
            .retain(|id, _| drag.originals.contains_key(id) && nodes.contains_key(id));
        for base in drag.pre_detached_bases.values_mut() {
            select::sync_snapshot_links(base, nodes);
        }
        drag.original_selection.retain(|id| nodes.contains_key(id));
        if let Some(ac) = &mut drag.alt_clones
            && Self::reconcile_alt_clones(ac, &drag.originals, nodes, stale_clones, view_rebuilt)
        {
            drag.alt_clones = None;
        }
        empty
    }

    fn reconcile_dragging_connector_end(
        st: &mut state::DraggingConnectorEndState,
        nodes: &BTreeMap<NodeId, Node>,
    ) -> bool {
        let hover_pos = st.hover_target.as_ref().map(|(_, wp)| *wp);
        if let Some((canvas_schema::ConnectorEndpoint::Bound { node_id, .. }, _)) = &st.hover_target
            && !nodes.contains_key(node_id)
        {
            st.hover_target = None;
        }
        if let Some(canvas_schema::ConnectorEndpoint::Bound { node_id, .. }) = &st.current_endpoint
            && !nodes.contains_key(node_id)
        {
            let fallback =
                hover_pos.unwrap_or_else(|| Vec2::new(st.original.bounds.x, st.original.bounds.y));
            st.current_endpoint = Some(canvas_schema::ConnectorEndpoint::Free { pos: fallback });
        }
        select::sync_snapshot_links(&mut st.original, nodes);
        !nodes
            .get(&st.node_id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Connector { .. }))
    }

    fn reconcile_creating_connector(
        cc: &mut state::CreatingConnectorState,
        nodes: &BTreeMap<NodeId, Node>,
    ) {
        if let canvas_schema::ConnectorEndpoint::Bound { node_id, .. } = &cc.start
            && !nodes.contains_key(node_id)
        {
            cc.start = canvas_schema::ConnectorEndpoint::Free {
                pos: cc.current_world,
            };
        }
        if let Some((canvas_schema::ConnectorEndpoint::Bound { node_id, .. }, _)) = &cc.hover_target
            && !nodes.contains_key(node_id)
        {
            cc.hover_target = None;
        }
    }

    fn reconcile_after_patch(&mut self, ops: &[canvas_schema::NodeOp]) {
        if let ToolState::Erasing(erase) = &mut self.tool {
            reconcile_erasing_after_patch(erase, ops, &mut self.sync.view_doc);
        }
        self.reconcile_tool_after_sync(false);
    }

    fn reconcile_tool_after_sync(&mut self, view_rebuilt: bool) {
        if view_rebuilt && let ToolState::Erasing(erase) = &mut self.tool {
            reconcile_erasing_after_sync(erase, &mut self.sync.view_doc);
        }
        let mut stale_clones = Vec::new();
        let reset_tool = {
            let nodes = &self.sync.view_doc.nodes;
            match &mut self.tool {
                ToolState::InteractingWidget { node_id } => !nodes
                    .get(node_id)
                    .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. })),
                ToolState::EditingText { node_id, .. } => !nodes
                    .get(node_id)
                    .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. })),
                ToolState::Dragging(drag) => {
                    Self::reconcile_dragging_state(drag, nodes, &mut stale_clones, view_rebuilt)
                }
                ToolState::Resizing(res) => {
                    Self::reconcile_originals_map(&mut res.originals, nodes)
                }
                ToolState::Rotating(rot) => {
                    Self::reconcile_originals_map(&mut rot.originals, nodes)
                }
                ToolState::DraggingConnectorEnd(st) => {
                    Self::reconcile_dragging_connector_end(st, nodes)
                }
                ToolState::Marquee {
                    initial_selection, ..
                }
                | ToolState::Lasso {
                    initial_selection, ..
                } => {
                    initial_selection.retain(|id| nodes.contains_key(id));
                    false
                }
                ToolState::CreatingConnector(cc) => {
                    Self::reconcile_creating_connector(cc, nodes);
                    false
                }
                _ => false,
            }
        };
        for clone_id in stale_clones {
            self.sync.view_doc.nodes.remove(&clone_id);
        }
        if reset_tool {
            self.tool = ToolState::Idle;
        }
        self.refresh_drag_and_selection_after_sync();
    }

    fn reapply_active_gesture_preview(&mut self) {
        match &self.tool {
            ToolState::Dragging(drag) => {
                if let Some(ac) = &drag.alt_clones {
                    select::apply_drag_preview(
                        &mut self.sync.view_doc,
                        &ac.clones,
                        &BTreeMap::new(),
                        drag.current_delta,
                    );
                } else if drag.current_delta.length_sq() > 1e-6 {
                    select::apply_drag_preview(
                        &mut self.sync.view_doc,
                        &drag.originals,
                        &drag.pre_detached_bases,
                        drag.current_delta,
                    );
                }
            }
            ToolState::Resizing(res) => {
                if let Some((world, aspect_lock, from_center)) = res.last_preview {
                    let hook = (&self.layout_runtime, self.fonts.generation());
                    select::apply_resize_preview(
                        &mut self.sync.view_doc,
                        (&self.sync.text, Some(hook)),
                        res,
                        world,
                        select::ResizeFlags {
                            aspect_lock,
                            from_center,
                        },
                    );
                }
            }
            ToolState::Rotating(rot) => {
                if rot.delta_rad.abs() > 1e-6 {
                    let hook = (&self.layout_runtime, self.fonts.generation());
                    select::apply_rotate_preview(
                        &mut self.sync.view_doc,
                        (&self.sync.text, Some(hook)),
                        &rot.originals,
                        rot.pivot_world,
                        rot.delta_rad,
                    );
                }
            }
            ToolState::DraggingConnectorEnd(st) => {
                reapply_connector_end_preview(&mut self.sync.view_doc, st);
            }
            _ => {}
        }
    }

    fn refresh_drag_and_selection_after_sync(&mut self) {
        self.reapply_active_gesture_preview();
        let nodes = &self.sync.view_doc.nodes;
        self.selection.retain(|id| nodes.contains_key(id));
        if self
            .entered_group
            .as_ref()
            .is_some_and(|gid| !nodes.contains_key(gid))
        {
            self.entered_group = None;
        }
        if self
            .hovered_node
            .as_ref()
            .is_some_and(|hid| !nodes.contains_key(hid))
        {
            self.hovered_node = None;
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

    pub fn set_selected_text_sizing(&mut self, sizing: canvas_schema::TextSizing) {
        selection_style::set_selected_text_sizing(self, sizing);
    }

    pub fn set_selected_text_size(&mut self, size_px: f64) {
        selection_style::set_selected_text_size(self, size_px);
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

    /// Set or clear a Connector's mid-line label atomically.
    pub fn set_connector_label(&mut self, node_id: &NodeId, label: &str) -> bool {
        hierarchy::set_connector_label(self, node_id, label)
    }

    /// Project all visible `FigJam` Connectors with screen-space mid-line label positions.
    #[must_use]
    pub fn visible_connectors(&self, viewport: Vec2) -> Vec<VisibleConnector> {
        editing::visible_connectors(self, viewport)
    }

    /// Hit-test a connector (polyline or label pill) at `screen_pos`.
    #[must_use]
    pub fn hit_test_connector_at(&self, screen_pos: Vec2) -> Option<NodeId> {
        if !screen_pos.is_finite() {
            return None;
        }
        let world = self.camera.screen_to_world(screen_pos);
        if !is_bounded_world(world) {
            return None;
        }
        let hit = geometry::hit_test_deep_node_with_layout(
            &self.sync.view_doc,
            &self.sync.text,
            world,
            self.camera.zoom,
            Some(self.layout_hook()),
        )?;
        self.sync
            .view_doc
            .nodes
            .get(&hit)
            .is_some_and(|n| matches!(n.kind, NodeKind::Connector { .. }))
            .then_some(hit)
    }

    /// Prepare selection at `screen` and return canonical context-menu actions from `ActionRegistry`.
    pub fn prepare_context_menu_at(&mut self, screen: Vec2, is_apple: bool) -> Vec<ContextAction> {
        select::prepare_context_menu_at(self, screen, is_apple)
    }

    /// Unified pointer down routing across all tools (`Hand`/`Space`/middle-pan, `Select`, `Text`, `Card`, `Lasso`, `Section`, `Connector`, `Ink`, `Eraser`)
    /// with full modifier bitmask (`MOD_PRIMARY`, `MOD_SHIFT`, `MOD_ALT`).
    pub fn pointer_down_unified(&mut self, sample: StylusSample, mods: u8, force_pan: bool) {
        if !sample.screen.is_finite() {
            return;
        }
        if matches!(self.tool, ToolState::EditingText { .. }) {
            self.end_editing();
        }
        if matches!(self.tool, ToolState::InteractingWidget { .. }) {
            self.end_widget_interaction();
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

    /// Unified pointer move routing across all active tool states with full modifier bitmask.
    pub fn pointer_move_unified(&mut self, samples: &[StylusSample], mods: u8) {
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
            .map(|p| self.camera.screen_to_world(p))
            .filter(|&w| is_bounded_world(w));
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
        let ops = patch.ops.clone();
        let _ = self.sync.queue_local_patch(patch);
        self.reconcile_after_patch(&ops);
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

    /// Execute a registered action with its `InvocationSource` and structured Feedback Delta toast.
    pub fn execute_action_with_source(
        &mut self,
        id: ActionId,
        viewport: Vec2,
        source: InvocationSource,
    ) -> ActionOutcome {
        actions::execute_action_with_source(self, id, viewport, source)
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
        let z_order = self.alloc_foreground_z_order();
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
        let ops = patch.ops.clone();
        let _ = self.sync.queue_local_patch(patch);
        self.reconcile_after_patch(&ops);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(patch) = self.undo.pop_redo() else {
            return false;
        };
        let ops = patch.ops.clone();
        let _ = self.sync.queue_local_patch(patch);
        self.reconcile_after_patch(&ops);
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
        let safe_vp = Vec2::new(
            if viewport.x.is_finite() {
                viewport.x.max(0.0)
            } else {
                0.0
            },
            if viewport.y.is_finite() {
                viewport.y.max(0.0)
            } else {
                0.0
            },
        );
        if viewport.is_finite() && viewport.x >= 0.0 && viewport.y >= 0.0 {
            self.viewport = viewport;
        }
        let font_gen = self.fonts.generation();
        self.scratch.build(&mut frame::FrameInput {
            doc: &self.sync.view_doc,
            text: &self.sync.text,
            tool: &self.tool,
            peers: &self.peers,
            camera: self.camera,
            viewport: safe_vp,
            dpr: self.dpr,
            active_color: self.prefs.active_color(),
            is_dark: self.is_dark,
            layout: Some((&self.layout_runtime, font_gen)),
            fonts: &self.fonts,
            slug_cache: &mut self.slug_cache,
            media_statuses: &self.media_statuses,
            selection: &self.selection,
            hovered_node: self.hovered_node.as_ref(),
            hover_screen: self.hover_screen,
            tool_mode: self.tool_mode,
            input_modality: self.input_modality,
            editing_section: self.editing_section.as_ref(),
            editing_connector: self.editing_connector.as_ref(),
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
        semantic::project_semantic_tree_with_runtime(
            &self.sync.view_doc,
            &self.sync.text,
            Some(self.camera),
            Some((&self.layout_runtime, self.fonts.generation())),
        )
    }

    /// Deterministic structural fingerprint of the semantic tree (camera-independent, for Web ARIA).
    #[must_use]
    pub fn semantic_structure_hash(&self) -> u64 {
        semantic::semantic_tree_hash(&self.sync.view_doc, &self.sync.text, None)
    }

    /// Deterministic fingerprint of the semantic tree including quantized camera (for iPad `VoiceOver` rects).
    #[must_use]
    pub fn semantic_tree_hash(&self) -> u64 {
        semantic::semantic_tree_hash(&self.sync.view_doc, &self.sync.text, Some(self.camera))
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

    pub(crate) fn alloc_foreground_z_order(&mut self) -> String {
        let seq = self.next_id_seq;
        self.next_id_seq = self.next_id_seq.saturating_add(1);
        let cand = format!("a{seq:06}");
        let max_z = self
            .sync
            .view_doc
            .nodes
            .values()
            .map(|n| n.z_order.as_str())
            .max();
        match max_z {
            Some(m) if m >= cand.as_str() => format!("{m}z{seq:06}"),
            _ => cand,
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
            let next_origin = self.camera.origin - delta.scale(1.0 / z);
            let next = Camera {
                origin: next_origin,
                zoom: z,
            };
            if is_safe_camera(next) {
                self.camera.origin = next_origin;
            }
        }
    }

    fn apply_zoom(&mut self, screen_anchor: Vec2, factor: f64) {
        if screen_anchor.is_finite()
            && screen_anchor.x.abs() <= MAX_CAMERA_ORIGIN
            && screen_anchor.y.abs() <= MAX_CAMERA_ORIGIN
        {
            let next = self.camera.zoom_around(screen_anchor, factor);
            if is_safe_camera(next) {
                self.camera = next;
            }
        }
    }

    fn on_pointer_down(&mut self, sample: StylusSample) {
        if !sample.screen.is_finite() {
            return;
        }
        match self.tool_mode {
            ToolMode::Ink => {
                let world = self.camera.screen_to_world(sample.screen);
                if !is_bounded_world(world) {
                    return;
                }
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
                if !is_bounded_world(world) {
                    return;
                }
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
                    if !is_bounded_world(world) {
                        continue;
                    }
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
                let z_order = self.alloc_foreground_z_order();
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
                    if is_bounded_world(world) {
                        let client_tag = self.sync.client_id.0.clone();
                        let seq = &mut self.next_id_seq;
                        sweep_erase(&mut erase, &mut self.sync.view_doc, world, || {
                            let id = *seq;
                            *seq = seq.saturating_add(1);
                            NodeId(format!("ink-{client_tag}-{id}"))
                        });
                    }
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

fn reapply_connector_end_preview(doc: &mut BoardDoc, st: &state::DraggingConnectorEndState) {
    let Some(ep) = &st.current_endpoint else {
        return;
    };
    let safe_ep = match ep {
        canvas_schema::ConnectorEndpoint::Bound { node_id, .. }
            if !doc.nodes.contains_key(node_id) =>
        {
            let pos = st.hover_target.as_ref().map_or_else(
                || Vec2::new(st.original.bounds.x, st.original.bounds.y),
                |(_, wp)| *wp,
            );
            canvas_schema::ConnectorEndpoint::Free { pos }
        }
        other => other.clone(),
    };
    if let Some(node) = doc.nodes.get_mut(&st.node_id)
        && let NodeKind::Connector { start, end, .. } = &mut node.kind
    {
        if st.is_start {
            *start = safe_ep;
        } else {
            *end = safe_ep;
        }
    }
}

fn sanitize_alt_clone_links(
    clone: &mut Node,
    nodes: &BTreeMap<NodeId, Node>,
    live_clones: &BTreeSet<NodeId>,
) {
    if let Some(pid) = &clone.parent
        && !nodes.contains_key(pid)
        && !live_clones.contains(pid)
    {
        clone.parent = None;
    }
    let fallback_s = Vec2::new(clone.bounds.x, clone.bounds.y);
    let fallback_e = Vec2::new(
        clone.bounds.x + clone.bounds.width,
        clone.bounds.y + clone.bounds.height,
    );
    if let NodeKind::Connector { start, end, .. } = &mut clone.kind {
        detach_missing_clone_endpoint(start, nodes, live_clones, fallback_s);
        detach_missing_clone_endpoint(end, nodes, live_clones, fallback_e);
    }
}

fn detach_missing_clone_endpoint(
    ep: &mut canvas_schema::ConnectorEndpoint,
    nodes: &BTreeMap<NodeId, Node>,
    live_clones: &BTreeSet<NodeId>,
    fallback: Vec2,
) {
    if let canvas_schema::ConnectorEndpoint::Bound { node_id, .. } = ep
        && !nodes.contains_key(node_id)
        && !live_clones.contains(node_id)
    {
        *ep = canvas_schema::ConnectorEndpoint::Free { pos: fallback };
    }
}

fn reconcile_erasing_after_sync(erase: &mut state::ActiveErase, doc: &mut BoardDoc) {
    erase
        .pending_removals
        .retain(|id| doc.nodes.contains_key(id));
    erase.originals.retain(|id, _| doc.nodes.contains_key(id));
    for orig in erase.originals.values_mut() {
        select::sync_snapshot_links(orig, &doc.nodes);
    }
    erase.created.retain(|fid| {
        erase
            .fragment_sources
            .get(fid)
            .is_some_and(|src| erase.originals.contains_key(src))
    });
    erase
        .fragment_sources
        .retain(|fid, _| erase.created.contains(fid));
    erase
        .fragment_nodes
        .retain(|fid, _| erase.created.contains(fid));
    for orig_id in erase.originals.keys() {
        doc.nodes.remove(orig_id);
    }
    for (fid, frag) in &mut erase.fragment_nodes {
        frag.parent = erase
            .fragment_sources
            .get(fid)
            .and_then(|src| erase.originals.get(src))
            .and_then(|orig| orig.parent.clone());
        doc.nodes.insert(fid.clone(), frag.clone());
    }
}

fn prune_erase_fragments_for(erase: &mut state::ActiveErase, orig_id: &NodeId, doc: &mut BoardDoc) {
    let stale_frags: Vec<NodeId> = erase
        .fragment_sources
        .iter()
        .filter(|(_, src)| *src == orig_id)
        .map(|(fid, _)| fid.clone())
        .collect();
    for fid in stale_frags {
        erase.created.remove(&fid);
        erase.fragment_sources.remove(&fid);
        erase.fragment_nodes.remove(&fid);
        doc.nodes.remove(&fid);
    }
}

fn reconcile_erasing_after_patch(
    erase: &mut state::ActiveErase,
    ops: &[canvas_schema::NodeOp],
    doc: &mut BoardDoc,
) {
    for op in ops {
        match op {
            canvas_schema::NodeOp::Remove(id) => {
                erase.pending_removals.remove(id);
                if erase.originals.remove(id).is_some() {
                    prune_erase_fragments_for(erase, id, doc);
                }
                if erase.created.remove(id) {
                    erase.fragment_sources.remove(id);
                    erase.fragment_nodes.remove(id);
                }
            }
            canvas_schema::NodeOp::Upsert(node) => {
                if erase.originals.remove(&node.id).is_some() {
                    prune_erase_fragments_for(erase, &node.id, doc);
                }
            }
        }
    }
    for orig in erase.originals.values_mut() {
        if let Some(pid) = &orig.parent
            && !doc.nodes.contains_key(pid)
        {
            orig.parent = None;
        }
    }
    for (fid, frag) in &mut erase.fragment_nodes {
        if let Some(pid) = &frag.parent
            && !doc.nodes.contains_key(pid)
        {
            frag.parent = None;
            if let Some(live) = doc.nodes.get_mut(fid) {
                live.parent = None;
            }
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
        assert_eq!(preview.draw_op_count(), 1);
        assert!((preview.draw_ops[0] - DRAW_OP_INK).abs() < 0.01);
        assert!(preview.draw_ops[3] < 0.35);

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
        assert_eq!(frame.draw_op_count(), 3);
        assert!((frame.draw_ops[3] - 1.0).abs() < 0.01);
        assert!(frame.draw_ops[DRAW_OP_FLOATS + 3] < 0.35);
        assert!((frame.draw_ops[DRAW_OP_FLOATS * 2 + 3] - 1.0).abs() < 0.01);
    }

    #[test]
    fn draw_ops_interleave_cards_and_ink_in_exact_z_order_and_respect_theme() {
        let mut engine = CanvasEngine::new(BoardId("z-interleave".to_owned()));
        let _c1 = engine
            .create_card(Rect::new(40.0, 40.0, 220.0, 120.0), "Bottom Card")
            .unwrap();
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 60.0, 10)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(180.0, 120.0, 20)]));
        engine.handle_input(&InputEvent::PointerUp(sample(180.0, 120.0, 30)));
        let _c2 = engine
            .create_card(Rect::new(120.0, 80.0, 220.0, 120.0), "Top Card")
            .unwrap();

        engine.set_theme_dark(false);
        let frame = engine.prepare_frame(Vec2::new(800.0, 600.0));
        let kinds: Vec<f32> = frame
            .draw_ops
            .chunks_exact(DRAW_OP_FLOATS)
            .map(|c| c[0])
            .collect();
        assert_eq!(kinds, vec![DRAW_OP_RECT, DRAW_OP_INK, DRAW_OP_RECT]);
        assert_eq!(frame.rect_count(), 2);
        // Light mode card surface is bright white (linear RGB ~ 1.0).
        assert!(frame.rect_floats[4] > 0.95);

        assert!(engine.register_font("sans-regular".to_owned(), vec![1, 2, 3, 4]));
        assert!(!engine.register_font("sans-regular".to_owned(), vec![1, 2, 3, 4]));
        assert_eq!(engine.fonts().count(), 1);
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
                    wet_ink: wet_ink.map(|b| *b),
                    ephemeral: ephemeral.map(|b| *b),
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
        engine.pointer_down_unified(sample(100.0, 100.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(140.0, 120.0, 18)], 0);
        assert_eq!(engine.selection_overlay().hover_cursor, "grabbing");
        engine.pointer_up_unified(sample(140.0, 120.0, 24));
        assert!((engine.camera.origin.x + 40.0).abs() < 1e-6);
        assert!((engine.camera.origin.y + 20.0).abs() < 1e-6);
        engine.reset_camera();

        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(100.0, 100.0, 30), 0, false);
        engine.pointer_move_unified(&[sample(160.0, 100.0, 38)], 0);
        engine.pointer_up_unified(sample(200.0, 100.0, 46));
        assert_eq!(engine.doc().nodes.len(), 1);
    }

    #[test]
    fn ink_selection_style_and_context_menu_project_from_rust() {
        let mut engine = CanvasEngine::new(BoardId("unified-context".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(100.0, 100.0, 30), 0, false);
        engine.pointer_move_unified(&[sample(160.0, 100.0, 38)], 0);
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
        engine.pointer_down_unified(sample(140.0, 220.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(190.0, 220.0, 20)], 0);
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

        engine.pointer_down_unified(sample(60.0, 60.0, 60), 0, false);
        engine.pointer_move_unified(
            &[
                sample(280.0, 60.0, 70),
                sample(280.0, 280.0, 80),
                sample(60.0, 280.0, 90),
            ],
            0,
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
        engine.pointer_down_unified(sample(110.0, 110.0, 110), 0, false);
        assert!(engine.selection.contains(&group_id));
        engine.pointer_move_unified(&[sample(160.0, 140.0, 120)], 0);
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
        engine.pointer_down_unified(sample(300.0, 100.0, 20), 0, false);
        engine.pointer_move_unified(&[sample(700.0, 400.0, 30)], 0);
        engine.pointer_up_unified(sample(700.0, 400.0, 40));
        let sec_id = engine.selection.iter().next().unwrap().clone();

        engine.selection.clear();
        engine.pointer_down_unified(sample(80.0, 80.0, 50), 0, false);
        engine.pointer_move_unified(&[sample(420.0, 220.0, 60)], 0);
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
        engine.pointer_down_unified(sample(hdr_pt.x, hdr_pt.y, 80), 0, false);
        assert!(engine.selection.contains(&sec_id));
        engine.pointer_move_unified(&[sample(hdr_pt.x + 40.0, hdr_pt.y + 30.0, 90)], 0);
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
        engine.pointer_down_unified(sample(se.x, se.y, 110), 0, false);
        engine.pointer_move_unified(&[sample(se.x + 120.0, se.y + 80.0, 120)], 0);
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
        engine.pointer_down_unified(sample(sec_b.x + 20.0, sec_b.y + 20.0, 200), 0, false);
        engine.pointer_move_unified(
            &[sample(
                card_b.x + card_b.width + 20.0,
                card_b.y + card_b.height + 20.0,
                210,
            )],
            0,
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
        engine.pointer_down_unified(sample(sec_b.x + sec_b.width, sec_b.y + 80.0, 230), 0, false);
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
        engine.pointer_down_unified(sample(220.0, 170.0, 20), 0, false);
        engine.pointer_move_unified(&[sample(400.0, 310.0, 30)], 0);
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

    #[test]
    fn deep_select_and_shift_toggle_inside_group() {
        let (mut engine, group_id, a, b) = setup_grouped_cards();
        engine.selection.clear();

        // Cmd/Ctrl+Click inside collapsed group deep-selects leaf Card A and enters its direct group parent (Figma behavior).
        engine.pointer_down_unified(sample(120.0, 110.0, 150), MOD_PRIMARY, false);
        engine.pointer_up_unified(sample(120.0, 110.0, 160));
        assert_eq!(engine.entered_group, Some(group_id.clone()));
        assert_eq!(engine.selection.len(), 1);
        assert!(engine.selection.contains(&a));
        assert!(!engine.selection.contains(&group_id));

        // Cmd/Ctrl+Shift+Click adds leaf Card B to selection, and toggles it back off cleanly.
        engine.pointer_down_unified(sample(300.0, 110.0, 170), MOD_PRIMARY | MOD_SHIFT, false);
        engine.pointer_up_unified(sample(300.0, 110.0, 180));
        assert_eq!(engine.selection.len(), 2);
        assert!(engine.selection.contains(&a));
        assert!(engine.selection.contains(&b));

        engine.pointer_down_unified(sample(300.0, 110.0, 190), MOD_PRIMARY | MOD_SHIFT, false);
        engine.pointer_up_unified(sample(300.0, 110.0, 200));
        assert_eq!(engine.selection.len(), 1);
        assert!(engine.selection.contains(&a));
        assert!(!engine.selection.contains(&b));
    }

    #[test]
    fn alt_drag_duplicates_and_alt_resize_from_center() {
        let mut engine = CanvasEngine::new(BoardId("alt-matrix".to_owned()));
        let card = engine
            .create_card(Rect::new(100.0, 100.0, 160.0, 100.0), "Original")
            .unwrap();
        let orig_bounds = engine.doc().nodes.get(&card).unwrap().bounds;

        // Alt+Drag creates a duplicate at new position while leaving original stationary.
        engine.pointer_down_unified(sample(150.0, 140.0, 10), MOD_ALT, false);
        engine.pointer_move_unified(&[sample(250.0, 180.0, 20)], MOD_ALT);
        assert_eq!(engine.doc().nodes.len(), 2);
        engine.pointer_up_unified(sample(250.0, 180.0, 30));
        assert_eq!(engine.doc().nodes.len(), 2);
        assert_eq!(engine.doc().nodes.get(&card).unwrap().bounds, orig_bounds);
        let clone_id = engine.selection.iter().next().unwrap().clone();
        assert_ne!(clone_id, card);
        assert_eq!(engine.sync.text.get_text(&clone_id.0), "Original");
        assert!((engine.doc().nodes.get(&clone_id).unwrap().bounds.x - 200.0).abs() < 1e-4);

        // Undo removes the Alt+Drag duplicate cleanly.
        assert!(engine.undo());
        assert_eq!(engine.doc().nodes.len(), 1);

        // Alt+Resize from SE handle keeps center fixed.
        engine.selection.clear();
        engine.selection.insert(card.clone());
        let before_center = Vec2::new(
            orig_bounds.x + orig_bounds.width * 0.5,
            orig_bounds.y + orig_bounds.height * 0.5,
        );
        let se = engine
            .selection_overlay()
            .handles
            .iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap()
            .clone();
        engine.pointer_down_unified(sample(se.x, se.y, 40), MOD_ALT, false);
        engine.pointer_move_unified(&[sample(se.x + 40.0, se.y + 30.0, 50)], MOD_ALT);
        engine.pointer_up_unified(sample(se.x + 40.0, se.y + 30.0, 60));
        let resized = engine.doc().nodes.get(&card).unwrap().bounds;
        let after_center = Vec2::new(
            resized.x + resized.width * 0.5,
            resized.y + resized.height * 0.5,
        );
        assert!((after_center.x - before_center.x).abs() < 1e-4);
        assert!((after_center.y - before_center.y).abs() < 1e-4);
        assert!((resized.width - (orig_bounds.width + 80.0)).abs() < 1e-4);
    }

    #[test]
    fn cmd_drag_suspends_snap_and_shift_locks_axis_resize_aspect_rotate_15deg() {
        let mut engine = CanvasEngine::new(BoardId("mod-matrix".to_owned()));
        let a = engine
            .create_card(Rect::new(40.0, 40.0, 160.0, 80.0), "A")
            .unwrap();
        let _b = engine
            .create_card(Rect::new(300.0, 40.0, 160.0, 80.0), "B")
            .unwrap();

        // Cmd/Ctrl+Drag suspends smart snapping even within snap threshold (dy = 3px).
        engine.pointer_down_unified(sample(80.0, 70.0, 10), MOD_PRIMARY, false);
        engine.pointer_move_unified(&[sample(80.0, 73.0, 20)], MOD_PRIMARY);
        assert!(engine.selection_overlay().snap_guides.is_empty());
        engine.pointer_up_unified(sample(80.0, 73.0, 30));
        assert!((engine.doc().nodes.get(&a).unwrap().bounds.y - 43.0).abs() < 1e-4);

        // Shift+Drag axis-locks dominant direction (dx=100, dy=12 -> pure horizontal).
        let before_a = engine.doc().nodes.get(&a).unwrap().bounds;
        engine.pointer_down_unified(sample(80.0, 73.0, 40), 0, false);
        engine.pointer_move_unified(&[sample(180.0, 85.0, 50)], MOD_SHIFT);
        engine.pointer_up_unified(sample(180.0, 85.0, 60));
        let after_a = engine.doc().nodes.get(&a).unwrap().bounds;
        assert!((after_a.x - (before_a.x + 100.0)).abs() < 1e-4);
        assert!((after_a.y - before_a.y).abs() < 1e-4);

        // Shift+Resize preserves aspect ratio (2:1).
        let se = engine
            .selection_overlay()
            .handles
            .iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap()
            .clone();
        engine.pointer_down_unified(sample(se.x, se.y, 70), MOD_SHIFT, false);
        engine.pointer_move_unified(&[sample(se.x + 80.0, se.y + 10.0, 80)], MOD_SHIFT);
        engine.pointer_up_unified(sample(se.x + 80.0, se.y + 10.0, 90));
        let asp = engine.doc().nodes.get(&a).unwrap().bounds;
        assert!((asp.width / asp.height - 2.0).abs() < 0.02);

        // Shift+Rotate snaps delta to 15-degree increments (pi / 12).
        engine.set_input_modality(InputModality::Coarse);
        let overlay = engine.selection_overlay();
        let rh = overlay.rotate_handle.unwrap();
        let sb = overlay.selection_box.unwrap();
        let pivot = Vec2::new(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);
        engine.pointer_down_unified(sample(rh.x, rh.y, 100), MOD_SHIFT, false);
        let start_ang = (rh.y - pivot.y).atan2(rh.x - pivot.x);
        let target_ang = start_ang + 20.0_f64.to_radians();
        let r = 80.0;
        let tgt = Vec2::new(
            pivot.x + r * target_ang.cos(),
            pivot.y + r * target_ang.sin(),
        );
        engine.pointer_move_unified(&[sample(tgt.x, tgt.y, 110)], MOD_SHIFT);
        engine.pointer_up_unified(sample(tgt.x, tgt.y, 120));
        let rot = engine.doc().nodes.get(&a).unwrap().rotation_rad;
        let expected_15 = 15.0_f64.to_radians();
        assert!((rot - expected_15).abs() < 1e-4);
    }

    fn press_handled(engine: &mut CanvasEngine, key: &str, code: &str, mods: u8, vp: Vec2) {
        let out = engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms: 200,
            },
            vp,
        );
        assert!(out.handled, "expected {key} ({code}) to be handled");
    }

    #[test]
    fn keyboard_hierarchy_enter_and_tab_navigation() {
        let (mut engine, group_id, a, b) = setup_grouped_cards();
        let vp = Vec2::new(1000.0, 700.0);

        assert_eq!(engine.selection.iter().next(), Some(&group_id));
        press_handled(&mut engine, "Enter", "Enter", 0, vp);
        assert_eq!(engine.entered_group.as_ref(), Some(&group_id));
        assert_eq!(engine.selection.iter().next(), Some(&a));

        press_handled(&mut engine, "Tab", "Tab", 0, vp);
        assert_eq!(engine.selection.iter().next(), Some(&b));
        press_handled(&mut engine, "Tab", "Tab", MOD_SHIFT, vp);
        assert_eq!(engine.selection.iter().next(), Some(&a));
    }

    #[test]
    fn keyboard_hierarchy_esc_cascade() {
        let (mut engine, group_id, _, _) = setup_grouped_cards();
        let vp = Vec2::new(1000.0, 700.0);
        press_handled(&mut engine, "Enter", "Enter", 0, vp);
        press_handled(&mut engine, "Enter", "Enter", 0, vp);
        assert!(matches!(engine.tool, ToolState::EditingText { .. }));

        press_handled(&mut engine, "Escape", "Escape", 0, vp);
        assert!(matches!(engine.tool, ToolState::Idle));
        assert_eq!(engine.entered_group.as_ref(), Some(&group_id));

        press_handled(&mut engine, "Escape", "Escape", 0, vp);
        assert_eq!(engine.entered_group, None);
        assert_eq!(engine.selection.iter().next(), Some(&group_id));

        press_handled(&mut engine, "Escape", "Escape", 0, vp);
        assert!(engine.selection.is_empty());
    }

    fn make_bound_conn(
        id: &str,
        parent: Option<NodeId>,
        start: NodeId,
        end: NodeId,
        label: Option<&str>,
    ) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent,
            bounds: Rect::new(200.0, 100.0, 60.0, 40.0),
            rotation_rad: 0.0,
            z_order: "a00090".to_owned(),
            kind: NodeKind::Connector {
                start: canvas_schema::ConnectorEndpoint::Bound {
                    node_id: start,
                    anchor: Vec2::new(1.0, 0.5),
                },
                end: canvas_schema::ConnectorEndpoint::Bound {
                    node_id: end,
                    anchor: Vec2::new(0.0, 0.5),
                },
                color: Oklch::new(0.54, 0.0, 0.0, 1.0),
                width: 2.5,
                start_cap: canvas_schema::ConnectorCap::None,
                end_cap: canvas_schema::ConnectorCap::Arrow,
                label: label.map(str::to_owned),
            },
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn structural_clipboard_preserves_internal_and_detaches_external() {
        let (mut engine, group_id, a, b) = setup_grouped_cards();
        let vp = Vec2::new(1200.0, 800.0);
        let outside = engine
            .create_card(Rect::new(500.0, 80.0, 120.0, 80.0), "Outside")
            .unwrap();
        let conn_int = make_bound_conn(
            "conn-int",
            Some(group_id.clone()),
            a.clone(),
            b,
            Some("internal"),
        );
        let conn_ext = make_bound_conn("conn-ext", Some(group_id.clone()), a, outside, None);
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![conn_int, conn_ext],
                agent_turn: None,
            })
            .unwrap();

        engine.selection.clear();
        engine.selection.insert(group_id.clone());
        press_handled(&mut engine, "x", "KeyX", MOD_PRIMARY, vp);
        assert!(!engine.doc().nodes.contains_key(&group_id));
        press_handled(&mut engine, "v", "KeyV", MOD_PRIMARY, vp);

        let pasted_group = engine.selection.iter().next().unwrap().clone();
        let pasted_cards: Vec<&Node> = engine
            .doc()
            .nodes
            .values()
            .filter(|n| {
                n.parent.as_ref() == Some(&pasted_group) && matches!(n.kind, NodeKind::Card { .. })
            })
            .collect();
        assert_eq!(pasted_cards.len(), 2);
        assert!(
            pasted_cards
                .iter()
                .any(|c| engine.sync.text.get_text(&c.id.0) == "Alpha")
        );

        let int_c = engine
            .doc()
            .nodes
            .values()
            .find(|n| {
                n.parent.as_ref() == Some(&pasted_group)
                    && matches!(&n.kind, NodeKind::Connector { label: Some(l), .. } if l == "internal")
            })
            .unwrap();
        assert!(matches!(
            &int_c.kind,
            NodeKind::Connector { start, end, .. }
                if start.bound_node_id().is_some() && end.bound_node_id().is_some()
        ));

        let ext_c = engine
            .doc()
            .nodes
            .values()
            .find(|n| {
                n.parent.as_ref() == Some(&pasted_group)
                    && matches!(&n.kind, NodeKind::Connector { label: None, .. })
            })
            .unwrap();
        assert!(matches!(
            &ext_c.kind,
            NodeKind::Connector {
                end: canvas_schema::ConnectorEndpoint::Free { .. },
                ..
            }
        ));
    }

    #[test]
    fn smart_duplicate_repeats_nudge_and_alt_drag_offset() {
        let mut engine = CanvasEngine::new(BoardId("smart-dup".to_owned()));
        let vp = Vec2::new(1200.0, 800.0);
        let s0 = engine
            .create_card(Rect::new(40.0, 300.0, 100.0, 60.0), "S0")
            .unwrap();
        engine.selection.insert(s0);
        let _ = engine.run_action(ActionId::DuplicateSelection, vp);
        let s1 = engine.selection.iter().next().unwrap().clone();
        for _ in 0..5 {
            let _ = engine.run_action(ActionId::NudgeRightFast, vp);
        }
        let s1_x = engine.doc().nodes.get(&s1).unwrap().bounds.x;
        let _ = engine.run_action(ActionId::DuplicateSelection, vp);
        let s2 = engine.selection.iter().next().unwrap().clone();
        let s2_bounds = engine.doc().nodes.get(&s2).unwrap().bounds;
        let s2_x = s2_bounds.x;
        let s2_cy = s2_bounds.y + s2_bounds.height * 0.5;
        assert!((s2_x - (s1_x + 50.0)).abs() < 1e-4);

        engine.pointer_down_unified(sample(s2_x + 20.0, s2_cy, 10), MOD_ALT, false);
        engine.pointer_move_unified(&[sample(s2_x + 120.0, s2_cy, 20)], MOD_ALT);
        engine.pointer_up_unified(sample(s2_x + 120.0, s2_cy, 30));
        let s3 = engine.selection.iter().next().unwrap().clone();
        let s3_x = engine.doc().nodes.get(&s3).unwrap().bounds.x;
        let _ = engine.run_action(ActionId::DuplicateSelection, vp);
        let s4 = engine.selection.iter().next().unwrap().clone();
        let s4_x = engine.doc().nodes.get(&s4).unwrap().bounds.x;
        assert!((s4_x - (s3_x + 100.0)).abs() < 1e-4);
    }

    #[test]
    fn multi_select_align_and_distribute_work_atomically_across_groups_and_ink() {
        let mut engine = CanvasEngine::new(BoardId("align-3c".to_owned()));
        let vp = Vec2::new(1200.0, 800.0);
        let c1 = engine
            .create_card(Rect::new(40.0, 40.0, 100.0, 60.0), "C1")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(220.0, 120.0, 100.0, 60.0), "C2")
            .unwrap();

        // Ink stroke at x=400..460, y=200.
        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(400.0, 200.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(460.0, 200.0, 20)], 0);
        engine.pointer_up_unified(sample(460.0, 200.0, 30));
        let ink_id = engine
            .doc()
            .nodes
            .keys()
            .find(|id| id.0.starts_with("ink-"))
            .unwrap()
            .clone();

        engine.set_tool_mode(ToolMode::Select);
        engine.selection.clear();
        engine.selection.insert(c1.clone());
        engine.selection.insert(c2.clone());
        engine.selection.insert(ink_id.clone());

        // Distribute Horizontal spaces c2 evenly between c1 (40..140) and ink (~400..460).
        let _ = engine.run_action(ActionId::DistributeHorizontal, vp);
        let b1 = engine.doc().nodes.get(&c1).unwrap().bounds;
        let b2 = engine.doc().nodes.get(&c2).unwrap().bounds;
        let bi = engine.doc().nodes.get(&ink_id).unwrap().bounds;
        let gap1 = b2.x - (b1.x + b1.width);
        let gap2 = bi.x - (b2.x + b2.width);
        assert!((gap1 - gap2).abs() < 1.0);

        // Align Left moves all 3 to x = min_x (40.0), including InkStroke.origin!
        let _ = engine.run_action(ActionId::AlignLeft, vp);
        assert!((engine.doc().nodes.get(&c2).unwrap().bounds.x - 40.0).abs() < 1e-4);
        if let NodeKind::Ink(stroke) = &engine.doc().nodes.get(&ink_id).unwrap().kind {
            assert!((stroke.origin.x - 40.0).abs() < 6.0);
        } else {
            panic!("expected ink node");
        }
        assert!(engine.undo());
        assert!((engine.doc().nodes.get(&c2).unwrap().bounds.x - b2.x).abs() < 1e-4);
    }

    fn assert_connector_endpoints_bound(
        engine: &CanvasEngine,
        conn_id: &NodeId,
        a: &NodeId,
        b: &NodeId,
    ) {
        let NodeKind::Connector { start, end, .. } = &engine.doc().nodes.get(conn_id).unwrap().kind
        else {
            panic!("expected connector");
        };
        assert_eq!(start.bound_node_id(), Some(a));
        assert_eq!(end.bound_node_id(), Some(b));
    }

    #[test]
    fn connector_label_and_body_drag_detach_and_semantic_projection() {
        let (mut engine, conn_id, a, b) = setup_bound_connector();
        let vp = Vec2::new(1200.0, 800.0);

        assert!(engine.set_connector_label(&conn_id, "depends on"));
        let vis = engine.visible_connectors(vp);
        assert_eq!(vis.len(), 1);
        assert_eq!(vis[0].label.as_deref(), Some("depends on"));
        assert_eq!(
            engine
                .hit_test_connector_at(Vec2::new(vis[0].mid_x, vis[0].mid_y))
                .as_ref(),
            Some(&conn_id)
        );
        let sem = engine.semantic_tree();
        let c_sem = sem.reading_order.iter().find(|n| n.id == conn_id).unwrap();
        assert!(c_sem.label.contains("depends on"));
        assert_eq!(c_sem.source_id, Some(a.clone()));
        assert_eq!(c_sem.target_id, Some(b.clone()));

        // Zero-movement click on connector midpoint must NOT detach Bound endpoints.
        let mid = Vec2::new(vis[0].mid_x, vis[0].mid_y);
        engine.pointer_down_unified(sample(mid.x, mid.y, 100), 0, false);
        engine.pointer_up_unified(sample(mid.x, mid.y, 110));
        assert_connector_endpoints_bound(&engine, &conn_id, &a, &b);

        // Dragging connector body detaches Bound endpoints to Free and undoes back to Bound.
        engine.pointer_down_unified(sample(mid.x, mid.y, 120), 0, false);
        engine.pointer_move_unified(&[sample(mid.x + 60.0, mid.y + 40.0, 130)], 0);
        engine.pointer_up_unified(sample(mid.x + 60.0, mid.y + 40.0, 140));
        assert!(matches!(
            &engine.doc().nodes.get(&conn_id).unwrap().kind,
            NodeKind::Connector {
                start: canvas_schema::ConnectorEndpoint::Free { .. },
                end: canvas_schema::ConnectorEndpoint::Free { .. },
                ..
            }
        ));

        assert!(engine.undo());
        assert_connector_endpoints_bound(&engine, &conn_id, &a, &b);
    }

    fn insert_media_node(engine: &mut CanvasEngine, id: &str, bounds: Rect) -> NodeId {
        let node_id = NodeId(id.to_owned());
        let node = Node {
            id: node_id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: "a00099".to_owned(),
            kind: NodeKind::Media {
                source: canvas_schema::MediaSource::Image {
                    blob: canvas_schema::BlobHash(
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                            .to_owned(),
                    ),
                    mime: "image/png".to_owned(),
                },
                is_locked: false,
            },
            extra: BTreeMap::new(),
        };
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![node],
                agent_turn: None,
            })
            .unwrap();
        node_id
    }

    fn drag_resize_handle(
        engine: &mut CanvasEngine,
        kind: ResizeHandle,
        delta: Vec2,
        mods: u8,
    ) -> Rect {
        let ov = engine.selection_overlay();
        let (hx, hy) = if let Some(h) = ov.handles.into_iter().find(|h| h.kind == kind) {
            (h.x, h.y)
        } else {
            let b = ov.selection_box.unwrap();
            match kind {
                ResizeHandle::N => (b.x + b.width * 0.5, b.y),
                ResizeHandle::S => (b.x + b.width * 0.5, b.y + b.height),
                ResizeHandle::E => (b.x + b.width, b.y + b.height * 0.5),
                ResizeHandle::W => (b.x, b.y + b.height * 0.5),
                _ => panic!("missing corner handle {kind:?}"),
            }
        };
        engine.pointer_down_unified(sample(hx, hy, 10), mods, false);
        engine.pointer_move_unified(&[sample(hx + delta.x, hy + delta.y, 20)], mods);
        engine.pointer_up_unified(sample(hx + delta.x, hy + delta.y, 30));
        let id = engine.selection.iter().next().unwrap();
        engine.doc().nodes.get(id).unwrap().bounds
    }

    fn assert_rect_approx(actual: Rect, expected: Rect) {
        assert!(
            (actual.x - expected.x).abs() < 1e-4,
            "x: {actual:?} != {expected:?}"
        );
        assert!(
            (actual.y - expected.y).abs() < 1e-4,
            "y: {actual:?} != {expected:?}"
        );
        assert!(
            (actual.width - expected.width).abs() < 1e-4,
            "w: {actual:?} != {expected:?}"
        );
        assert!(
            (actual.height - expected.height).abs() < 1e-4,
            "h: {actual:?} != {expected:?}"
        );
    }

    #[test]
    fn shift_resize_shrink_media_preserves_aspect_ratio() {
        let mut engine = CanvasEngine::new(BoardId("aspect-shrink-media".to_owned()));
        let wide = insert_media_node(&mut engine, "m-wide", Rect::new(100.0, 100.0, 400.0, 100.0));
        engine.selection.insert(wide);
        let b = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(-370.0, -80.0),
            MOD_SHIFT,
        );
        assert_rect_approx(b, Rect::new(100.0, 100.0, 96.0, 24.0));

        let tall = insert_media_node(&mut engine, "m-tall", Rect::new(100.0, 300.0, 100.0, 400.0));
        engine.selection.clear();
        engine.selection.insert(tall);
        let bt = drag_resize_handle(
            &mut engine,
            ResizeHandle::Nw,
            Vec2::new(85.0, 385.0),
            MOD_SHIFT,
        );
        assert_rect_approx(bt, Rect::new(176.0, 604.0, 24.0, 96.0));
    }

    #[test]
    fn shift_resize_shrink_card_preserves_aspect_ratio() {
        let mut engine = CanvasEngine::new(BoardId("aspect-shrink-card".to_owned()));
        let wide_card = engine
            .create_card(
                Rect::new(600.0, 100.0, 400.0, 100.0),
                "Hello world wide card text",
            )
            .unwrap();
        engine.selection.insert(wide_card);
        let bc = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(-300.0, -80.0),
            MOD_SHIFT,
        );
        assert!(bc.width >= 120.0 - 1e-4);
        assert!((bc.width / bc.height - 4.0).abs() < 1e-4);

        let wide_wrap = engine
            .create_card(
                Rect::new(600.0, 300.0, 400.0, 100.0),
                "A somewhat longer line of card text that wraps when narrowed",
            )
            .unwrap();
        engine.selection.clear();
        engine.selection.insert(wide_wrap);
        let bw = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(0.0, -60.0),
            MOD_SHIFT,
        );
        assert!(bw.width >= 120.0 - 1e-4);
        assert!((bw.width / bw.height - 4.0).abs() < 1e-4);

        let tall_card = engine
            .create_card(Rect::new(1100.0, 100.0, 120.0, 480.0), "Tall")
            .unwrap();
        engine.selection.clear();
        engine.selection.insert(tall_card);
        let btc = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(-60.0, -300.0),
            MOD_SHIFT,
        );
        assert_rect_approx(btc, Rect::new(1100.0, 100.0, 120.0, 480.0));
    }

    #[test]
    fn shift_resize_single_axis_corner_drag_scales_proportionally() {
        let mut engine = CanvasEngine::new(BoardId("aspect-single-axis".to_owned()));
        let card = engine
            .create_card(Rect::new(200.0, 200.0, 120.0, 120.0), "Sq")
            .unwrap();
        let media = insert_media_node(&mut engine, "m-sq", Rect::new(500.0, 200.0, 100.0, 100.0));

        engine.selection.insert(card);
        let b1 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(0.0, 100.0),
            MOD_SHIFT,
        );
        assert_rect_approx(b1, Rect::new(200.0, 200.0, 220.0, 220.0));

        engine.selection.clear();
        engine.selection.insert(media);
        let b2 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Nw,
            Vec2::new(0.0, -100.0),
            MOD_SHIFT,
        );
        assert_rect_approx(b2, Rect::new(400.0, 100.0, 200.0, 200.0));
        let b3 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Ne,
            Vec2::new(100.0, 0.0),
            MOD_SHIFT,
        );
        assert_rect_approx(b3, Rect::new(400.0, 0.0, 300.0, 300.0));
        let b4 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Sw,
            Vec2::new(0.0, 100.0),
            MOD_SHIFT,
        );
        assert_rect_approx(b4, Rect::new(300.0, 0.0, 400.0, 400.0));
    }

    #[test]
    fn shift_alt_resize_single_axis_corner_drag_preserves_center() {
        let mut engine = CanvasEngine::new(BoardId("aspect-single-axis-center".to_owned()));
        let card = engine
            .create_card(Rect::new(200.0, 200.0, 120.0, 120.0), "Sq")
            .unwrap();
        let media = insert_media_node(&mut engine, "m-sq", Rect::new(500.0, 200.0, 100.0, 100.0));

        engine.selection.insert(card);
        let b1 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(0.0, 100.0),
            MOD_SHIFT | MOD_ALT,
        );
        assert_rect_approx(b1, Rect::new(100.0, 100.0, 320.0, 320.0));

        engine.selection.clear();
        engine.selection.insert(media);
        let b2 = drag_resize_handle(
            &mut engine,
            ResizeHandle::Nw,
            Vec2::new(-50.0, 0.0),
            MOD_SHIFT | MOD_ALT,
        );
        assert_rect_approx(b2, Rect::new(450.0, 150.0, 200.0, 200.0));
    }

    #[test]
    fn set_selection_font_mono_preserves_card_min_height_and_group_membership() {
        let mut engine = CanvasEngine::new(BoardId("font-min-h".to_owned()));
        let vp = Vec2::new(1200.0, 800.0);
        let c1 = engine
            .create_card(Rect::new(100.0, 100.0, 300.0, 150.0), "Group Leaf One")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(450.0, 100.0, 300.0, 150.0), "Group Leaf Two")
            .unwrap();
        engine.selection.insert(c1.clone());
        engine.selection.insert(c2);
        let _ = engine.run_action(ActionId::GroupSelection, vp);
        let group_id = engine.doc().nodes.get(&c1).unwrap().parent.clone().unwrap();

        engine.selection.clear();
        engine.selection.insert(c1.clone());
        engine.set_selection_font(TextFont::Mono);

        let updated = engine.doc().nodes.get(&c1).unwrap();
        assert_eq!(updated.parent.as_ref(), Some(&group_id));
        assert!(
            updated.bounds.height >= 130.0 - 1e-4,
            "expected CardChrome::Card min_h >= 130.0, got {}",
            updated.bounds.height
        );
    }

    #[test]
    fn alt_resize_ew_handle_with_short_node_preserves_vertical_center() {
        let mut engine = CanvasEngine::new(BoardId("alt-ew-short".to_owned()));
        let media = insert_media_node(&mut engine, "m-short", Rect::new(200.0, 200.0, 120.0, 10.0));
        let orig_cy = 205.0;
        engine.selection.insert(media);
        let b_e = drag_resize_handle(&mut engine, ResizeHandle::E, Vec2::new(40.0, 0.0), MOD_ALT);
        assert!(
            (b_e.y + b_e.height * 0.5 - orig_cy).abs() < 1e-4,
            "E handle center Y shifted: {b_e:?}"
        );
        assert!(b_e.height >= 24.0 - 1e-4);

        let card = engine
            .create_card(
                Rect::new(500.0, 200.0, 400.0, 60.0),
                "Word1 Word2 Word3 Word4 Word5 Word6 Word7 Word8",
            )
            .unwrap();
        engine.selection.clear();
        engine.selection.insert(card);
        let init_box = engine.selection_overlay().selection_box.unwrap();
        let card_cy = init_box.y + init_box.height * 0.5;
        let b_w = drag_resize_handle(&mut engine, ResizeHandle::W, Vec2::new(130.0, 0.0), MOD_ALT);
        assert!(b_w.height > init_box.height + 10.0);
        assert!(
            (b_w.y + b_w.height * 0.5 - card_cy).abs() < 1e-4,
            "W handle center Y shifted: {b_w:?}"
        );
    }

    #[test]
    fn shift_resize_after_apply_text_splice_preserves_post_edit_aspect_ratio() {
        let mut engine = CanvasEngine::new(BoardId("shift-after-splice".to_owned()));
        let initial = "# Card 1\n\nWrite Markdown or $E = mc^2$";
        let card = engine
            .create_card(Rect::new(100.0, 100.0, 300.0, 150.0), initial)
            .unwrap();
        let utf16_len = initial.encode_utf16().count();
        let tall = "L1\n\nL2\n\nL3\n\nL4\n\nL5\n\nL6\n\nL7\n\nL8\n\nL9\n\nL10";
        assert!(engine.apply_text_splice(
            &card,
            &Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: utf16_len,
                insert_text: tall.to_owned(),
            },
            tall.len(),
        ));
        let post_edit = engine.doc().nodes.get(&card).unwrap().bounds;
        assert!(
            post_edit.height > 150.0,
            "expected multi-line splice to grow framed card height above 150, got {post_edit:?}"
        );
        let post_ratio = post_edit.width / post_edit.height;

        engine.selection.insert(card);
        let widened = drag_resize_handle(
            &mut engine,
            ResizeHandle::Se,
            Vec2::new(90.0, 20.0),
            MOD_SHIFT,
        );
        let widened_ratio = widened.width / widened.height;
        assert!(
            (widened_ratio - post_ratio).abs() < 1e-3,
            "ratio drifted: {post_ratio:.4} -> {widened_ratio:.4}"
        );
    }

    fn ack_pending_as_snapshot(engine: &mut CanvasEngine, board_id: &str, server_seq: u64) {
        engine.sync_connected();
        let acked: Vec<_> = engine
            .drain_sync_outbox()
            .into_iter()
            .filter_map(|out| match out {
                SyncClientMsg::PushPatch { op_id, .. } => Some(op_id),
                _ => None,
            })
            .collect();
        let nodes: Vec<_> = engine.doc().nodes.values().cloned().collect();
        assert!(engine.receive_sync_msg(SyncServerMsg::Snapshot {
            board_id: BoardId(board_id.to_owned()),
            server_seq,
            nodes,
            text_snapshot_b64: None,
            acked_ops: acked,
        }));
    }

    fn press_test_key(engine: &mut CanvasEngine, key: &str, code: &str, mods: u8) -> bool {
        engine
            .handle_key_down(
                &KeyPress {
                    key,
                    code,
                    mods,
                    now_ms: 100,
                },
                Vec2::new(1280.0, 720.0),
            )
            .handled
    }

    #[test]
    fn remote_delete_of_interacting_widget_resets_tool_to_idle_and_restores_shortcuts() {
        let mut engine = CanvasEngine::new(BoardId("h3-widget".to_owned()));
        let wid = engine
            .create_widget(
                Rect::new(40.0, 40.0, 260.0, 180.0),
                WidgetCreateSpec {
                    bundle_id: "ai.timer".to_owned(),
                    title: Some("Timer".to_owned()),
                    html: None,
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            )
            .unwrap();
        let c_other = engine
            .create_card(Rect::new(400.0, 40.0, 200.0, 130.0), "Other")
            .unwrap();
        assert!(engine.begin_widget_interaction(&wid).is_some());
        ack_pending_as_snapshot(&mut engine, "h3-widget", 2);

        assert!(engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 3,
            op_id: canvas_schema::OpId {
                client: ClientId("remote-peer".to_owned()),
                seq: 1,
            },
            ops: vec![canvas_schema::NodeOp::Remove(wid.clone())],
            agent_turn: None,
        }));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.active_widget_session().is_none());

        engine.set_tool_mode(ToolMode::Ink);
        assert!(press_test_key(&mut engine, "v", "KeyV", 0));
        assert_eq!(engine.tool_mode, ToolMode::Select);

        engine.selection.insert(c_other.clone());
        assert!(press_test_key(&mut engine, "Backspace", "Backspace", 0));
        assert!(!engine.doc().nodes.contains_key(&c_other));
        assert!(press_test_key(&mut engine, "z", "KeyZ", MOD_PRIMARY));
        assert!(engine.doc().nodes.contains_key(&c_other));
    }

    #[test]
    fn remote_delete_of_edited_card_resets_tool_to_idle_via_snapshot_and_committed() {
        let mut engine = CanvasEngine::new(BoardId("h3-edit".to_owned()));
        let card = engine
            .create_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Editing")
            .unwrap();
        assert!(engine.begin_editing_node(&card).is_some());

        engine.sync_connected();
        let acked: Vec<_> = engine
            .drain_sync_outbox()
            .into_iter()
            .filter_map(|out| match out {
                SyncClientMsg::PushPatch { op_id, .. } => Some(op_id),
                _ => None,
            })
            .collect();

        assert!(engine.receive_sync_msg(SyncServerMsg::Snapshot {
            board_id: BoardId("h3-edit".to_owned()),
            server_seq: 5,
            nodes: vec![],
            text_snapshot_b64: None,
            acked_ops: acked,
        }));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.active_edit_session().is_none());
        assert!(press_test_key(&mut engine, "p", "KeyP", 0));
        assert_eq!(engine.tool_mode, ToolMode::Ink);
    }

    fn insert_locked_media_node(engine: &mut CanvasEngine, id: &str, bounds: Rect) -> NodeId {
        let node_id = NodeId(id.to_owned());
        let node = Node {
            id: node_id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: "a00099".to_owned(),
            kind: NodeKind::Media {
                source: canvas_schema::MediaSource::Image {
                    blob: canvas_schema::BlobHash(
                        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                            .to_owned(),
                    ),
                    mime: "image/png".to_owned(),
                },
                is_locked: true,
            },
            extra: BTreeMap::new(),
        };
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![node],
                agent_turn: None,
            })
            .unwrap();
        node_id
    }

    #[test]
    fn locked_media_ignores_hit_test_marquee_and_lasso() {
        let mut engine = CanvasEngine::new(BoardId("m2-select".to_owned()));
        let locked =
            insert_locked_media_node(&mut engine, "m-lock", Rect::new(100.0, 100.0, 120.0, 80.0));
        let card = engine
            .create_card(Rect::new(260.0, 100.0, 140.0, 130.0), "Unlocked")
            .unwrap();

        // Direct click & deep click ignore locked media.
        engine.select_pointer_down(Vec2::new(150.0, 140.0), false);
        engine.select_pointer_up(Vec2::new(150.0, 140.0));
        assert!(engine.selection.is_empty());
        engine.pointer_down_unified(sample(150.0, 140.0, 10), MOD_PRIMARY, false);
        engine.pointer_up_unified(sample(150.0, 140.0, 20));
        assert!(engine.selection.is_empty());

        // Marquee across both selects only unlocked card.
        engine.select_pointer_down(Vec2::new(50.0, 50.0), false);
        engine.select_pointer_move(Vec2::new(450.0, 300.0), false);
        engine.select_pointer_up(Vec2::new(450.0, 300.0));
        assert!(!engine.selection.contains(&locked));
        assert!(engine.selection.contains(&card));

        // Lasso loop around both selects only unlocked card.
        engine.selection.clear();
        engine.set_tool_mode(ToolMode::Lasso);
        engine.pointer_down_unified(sample(60.0, 60.0, 30), 0, false);
        engine.pointer_move_unified(
            &[
                sample(440.0, 60.0, 40),
                sample(440.0, 280.0, 50),
                sample(60.0, 280.0, 60),
            ],
            0,
        );
        engine.pointer_up_unified(sample(60.0, 280.0, 70));
        assert!(!engine.selection.contains(&locked));
        assert!(engine.selection.contains(&card));

        // SelectAll excludes locked media.
        engine.selection.clear();
        let _ = engine.run_action(ActionId::SelectAll, Vec2::new(1280.0, 720.0));
        assert!(!engine.selection.contains(&locked));
        assert!(engine.selection.contains(&card));
    }

    #[test]
    fn locked_media_ignores_translate_resize_rotate_and_delete() {
        let mut engine = CanvasEngine::new(BoardId("m2-mutate".to_owned()));
        let orig = Rect::new(100.0, 100.0, 160.0, 100.0);
        let locked = insert_locked_media_node(&mut engine, "m-lock2", orig);
        let vp = Vec2::new(1280.0, 720.0);

        // Even if selection is forced manually, transforms/nudges/delete/cut ignore locked media.
        let card = engine
            .create_card(Rect::new(400.0, 300.0, 140.0, 130.0), "Peer")
            .unwrap();
        engine.selection.insert(locked.clone());
        assert!(engine.selection_overlay().selection_box.is_none());
        assert!(engine.selection_overlay().handles.is_empty());
        assert!(engine.selection_overlay().rotate_handle.is_none());

        // Attempt drag, resize-corner drag, rotate-handle drag, nudge, align, delete, and cut.
        for (sx, sy, dx, dy) in [
            (150.0, 150.0, 80.0, 60.0),
            (260.0, 200.0, 50.0, 50.0),
            (180.0, 64.0, 40.0, 40.0),
        ] {
            engine.select_pointer_down(Vec2::new(sx, sy), false);
            engine.select_pointer_move(Vec2::new(sx + dx, sy + dy), false);
            engine.select_pointer_up(Vec2::new(sx + dx, sy + dy));
        }

        engine.selection.insert(locked.clone());
        engine.selection.insert(card);
        let _ = engine.run_action(ActionId::AlignLeft, vp);
        engine.selection.clear();
        engine.selection.insert(locked.clone());
        let _ = engine.run_action(ActionId::NudgeRightFast, vp);
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        let _ = engine.run_action(ActionId::CutSelection, vp);

        let after = engine
            .doc()
            .nodes
            .get(&locked)
            .expect("locked media deleted");
        assert_rect_approx(after.bounds, orig);
        assert!(after.rotation_rad.abs() < 1e-9);
    }

    #[test]
    fn pasting_section_while_inside_entered_group_keeps_section_unparented() {
        let mut engine = CanvasEngine::new(BoardId("m3-paste-section".to_owned()));
        let vp = Vec2::new(1280.0, 720.0);

        let g1 = engine
            .create_card(Rect::new(40.0, 40.0, 140.0, 130.0), "G1")
            .unwrap();
        let g2 = engine
            .create_card(Rect::new(200.0, 40.0, 140.0, 130.0), "G2")
            .unwrap();
        engine.selection = [g1.clone(), g2].into_iter().collect();
        let _ = engine.run_action(ActionId::GroupSelection, vp);
        let group_id = engine.doc().nodes.get(&g1).unwrap().parent.clone().unwrap();

        let sec_id = NodeId("sec-orig".to_owned());
        let sec_child = NodeId("sec-child".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![
                    Node {
                        id: sec_id.clone(),
                        parent: None,
                        bounds: Rect::new(500.0, 40.0, 320.0, 220.0),
                        rotation_rad: 0.0,
                        z_order: "0a".to_owned(),
                        kind: NodeKind::Section {
                            title: "Copied Section".to_owned(),
                            fill: Oklch::new(0.62, 0.0, 0.0, 0.14),
                        },
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: sec_child.clone(),
                        parent: Some(sec_id.clone()),
                        bounds: Rect::new(520.0, 70.0, 140.0, 130.0),
                        rotation_rad: 0.0,
                        z_order: "a10".to_owned(),
                        kind: NodeKind::Card {
                            text_key: sec_child.0.clone(),
                            fill: Oklch::new(0.2, 0.0, 0.0, 1.0),
                            style: CardStyle::default(),
                        },
                        extra: BTreeMap::new(),
                    },
                ],
                agent_turn: None,
            })
            .unwrap();

        engine.selection = [sec_id.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::CopySelection, vp);
        engine.selection = [group_id.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::EnterSelection, vp);
        assert_eq!(engine.entered_group.as_ref(), Some(&group_id));

        let _ = engine.run_action(ActionId::PasteSelection, vp);
        let pasted_sec = engine
            .doc()
            .nodes
            .values()
            .find(|n| n.id != sec_id && matches!(n.kind, NodeKind::Section { .. }))
            .expect("pasted section missing");
        assert_eq!(pasted_sec.parent, None);
        let pasted_child = engine
            .doc()
            .nodes
            .values()
            .find(|n| n.parent.as_ref() == Some(&pasted_sec.id))
            .expect("pasted section child missing");
        assert_eq!(pasted_child.parent.as_ref(), Some(&pasted_sec.id));
        assert!(engine.check_invariants().is_ok());
    }

    fn group_selected(engine: &mut CanvasEngine, ids: &[NodeId]) -> NodeId {
        let vp = Vec2::new(1280.0, 720.0);
        engine.selection = ids.iter().cloned().collect();
        let _ = engine.run_action(ActionId::GroupSelection, vp);
        engine
            .doc()
            .nodes
            .get(&ids[0])
            .unwrap()
            .parent
            .clone()
            .unwrap()
    }

    #[test]
    fn deleting_or_cutting_last_child_prunes_empty_group_ancestors_and_resets_entered_group() {
        let mut engine = CanvasEngine::new(BoardId("m3-prune-groups".to_owned()));
        let vp = Vec2::new(1280.0, 720.0);

        let c1 = engine
            .create_card(Rect::new(40.0, 40.0, 140.0, 130.0), "C1")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(200.0, 40.0, 140.0, 130.0), "C2")
            .unwrap();
        let inner_group = group_selected(&mut engine, &[c1.clone(), c2.clone()]);

        let c3 = engine
            .create_card(Rect::new(400.0, 40.0, 140.0, 130.0), "C3")
            .unwrap();
        let outer_group = group_selected(&mut engine, &[inner_group.clone(), c3.clone()]);

        engine.entered_group = Some(inner_group.clone());
        engine.selection = [c1].into_iter().collect();
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        assert!(engine.doc().nodes.contains_key(&inner_group));
        assert_eq!(engine.entered_group.as_ref(), Some(&inner_group));

        engine.selection = [c2].into_iter().collect();
        let _ = engine.run_action(ActionId::CutSelection, vp);
        assert!(!engine.doc().nodes.contains_key(&inner_group));
        assert!(engine.doc().nodes.contains_key(&outer_group));
        assert_eq!(engine.entered_group, None);

        engine.selection = [c3.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        assert!(engine.doc().nodes.is_empty());

        assert!(engine.undo());
        assert!(engine.doc().nodes.contains_key(&outer_group));
        assert!(engine.doc().nodes.contains_key(&c3));
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn undo_delete_of_active_widget_resets_tool_to_idle() {
        let mut eng = CanvasEngine::new(BoardId("g2-widget-undo".to_owned()));
        let wid = eng
            .create_widget(
                Rect::new(40.0, 40.0, 260.0, 180.0),
                WidgetCreateSpec {
                    bundle_id: "ai.timer".to_owned(),
                    title: Some("Timer".to_owned()),
                    html: None,
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            )
            .unwrap();
        assert!(eng.begin_widget_interaction(&wid).is_some());
        assert!(eng.undo());
        assert!(!eng.doc().nodes.contains_key(&wid));
        assert!(matches!(eng.tool, ToolState::Idle));
        assert!(eng.active_widget_session().is_none());
        assert!(press_test_key(&mut eng, "v", "KeyV", 0));
    }

    #[test]
    fn undo_delete_of_active_card_resets_tool_to_idle() {
        let mut eng = CanvasEngine::new(BoardId("g2-card-undo".to_owned()));
        let cid = eng
            .create_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Hello")
            .unwrap();
        assert!(eng.begin_editing_node(&cid).is_some());
        assert!(eng.undo());
        assert!(!eng.doc().nodes.contains_key(&cid));
        assert!(matches!(eng.tool, ToolState::Idle));
        assert!(eng.active_edit_session().is_none());
        assert!(press_test_key(&mut eng, "v", "KeyV", 0));
    }

    #[test]
    fn redo_delete_of_active_card_resets_tool_to_idle() {
        let mut eng = CanvasEngine::new(BoardId("g2-card-redo".to_owned()));
        let cid = eng
            .create_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Hello")
            .unwrap();
        eng.selection = [cid.clone()].into_iter().collect();
        let _ = eng.run_action(ActionId::DeleteSelection, Vec2::new(1280.0, 720.0));
        assert!(eng.undo());
        assert!(eng.begin_editing_node(&cid).is_some());
        assert!(eng.redo());
        assert!(!eng.doc().nodes.contains_key(&cid));
        assert!(matches!(eng.tool, ToolState::Idle));
        assert!(eng.active_edit_session().is_none());
        assert!(press_test_key(&mut eng, "p", "KeyP", 0));
        assert_eq!(eng.tool_mode, ToolMode::Ink);
    }

    #[test]
    fn undo_agent_turn_delete_of_active_card_resets_tool_to_idle() {
        let mut eng = CanvasEngine::new(BoardId("g2-agent-undo".to_owned()));
        let turn = AgentTurnId("turn-g2".to_owned());
        let agent_card_id = NodeId("card-agent-g2".to_owned());
        eng.dispatch(&Command::CreateNode {
            node: Node {
                id: agent_card_id.clone(),
                parent: None,
                bounds: Rect::new(50.0, 50.0, 220.0, 140.0),
                rotation_rad: 0.0,
                z_order: "a00001".to_owned(),
                kind: NodeKind::Card {
                    text_key: agent_card_id.0.clone(),
                    fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                    style: CardStyle::default(),
                },
                extra: BTreeMap::new(),
            },
            agent_turn: Some(turn.clone()),
        })
        .unwrap();
        assert!(eng.begin_editing_node(&agent_card_id).is_some());
        assert!(eng.undo_agent_turn(&turn));
        assert!(!eng.doc().nodes.contains_key(&agent_card_id));
        assert!(matches!(eng.tool, ToolState::Idle));
        assert!(eng.active_edit_session().is_none());
        assert!(press_test_key(&mut eng, "v", "KeyV", 0));
    }

    #[test]
    fn remote_delete_mid_drag_single_node_does_not_resurrect() {
        let mut engine = CanvasEngine::new(BoardId("g2-mid-drag-1".to_owned()));
        let c1 = engine
            .create_card(Rect::new(100.0, 100.0, 200.0, 140.0), "Dragged")
            .unwrap();
        ack_pending_as_snapshot(&mut engine, "g2-mid-drag-1", 1);

        engine.pointer_down_unified(sample(150.0, 150.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(210.0, 190.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::Dragging(_)));

        assert!(engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 2,
            op_id: canvas_schema::OpId {
                client: ClientId("remote".to_owned()),
                seq: 1,
            },
            ops: vec![canvas_schema::NodeOp::Remove(c1.clone())],
            agent_turn: None,
        }));
        assert!(!engine.doc().nodes.contains_key(&c1));
        assert!(matches!(engine.tool, ToolState::Idle));

        engine.pointer_up_unified(sample(210.0, 190.0, 30));
        assert!(!engine.doc().nodes.contains_key(&c1));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn remote_delete_mid_drag_partial_selection_preserves_survivor() {
        let mut engine = CanvasEngine::new(BoardId("g2-mid-drag-2".to_owned()));
        let c2 = engine
            .create_card(Rect::new(400.0, 100.0, 200.0, 140.0), "Survivor")
            .unwrap();
        let c3 = engine
            .create_card(Rect::new(100.0, 320.0, 200.0, 140.0), "Peer")
            .unwrap();
        ack_pending_as_snapshot(&mut engine, "g2-mid-drag-2", 2);

        engine.selection = [c2.clone(), c3.clone()].into_iter().collect();
        engine.pointer_down_unified(sample(450.0, 150.0, 40), 0, false);
        engine.pointer_move_unified(&[sample(510.0, 180.0, 50)], 0);

        assert!(engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: 3,
            op_id: canvas_schema::OpId {
                client: ClientId("remote".to_owned()),
                seq: 2,
            },
            ops: vec![canvas_schema::NodeOp::Remove(c3.clone())],
            agent_turn: None,
        }));
        assert!(!engine.doc().nodes.contains_key(&c3));
        assert!(matches!(engine.tool, ToolState::Dragging(_)));

        engine.pointer_up_unified(sample(510.0, 180.0, 60));
        assert!(!engine.doc().nodes.contains_key(&c3));
        assert!(engine.doc().nodes.get(&c2).unwrap().bounds.x > 420.0);
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.check_invariants().is_ok());
    }

    fn insert_group_with_locked_media(
        engine: &mut CanvasEngine,
        group_id: &str,
        media_id: &str,
        card_bounds: Rect,
        media_bounds: Rect,
    ) -> (NodeId, NodeId, NodeId) {
        let gid = NodeId(group_id.to_owned());
        let mid = NodeId(media_id.to_owned());
        let cid = NodeId(format!("{group_id}-card"));
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![
                    Node {
                        id: gid.clone(),
                        parent: None,
                        bounds: card_bounds,
                        rotation_rad: 0.0,
                        z_order: "a00001".to_owned(),
                        kind: NodeKind::Group,
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: mid.clone(),
                        parent: Some(gid.clone()),
                        bounds: media_bounds,
                        rotation_rad: 0.0,
                        z_order: "a00002".to_owned(),
                        kind: NodeKind::Media {
                            source: canvas_schema::MediaSource::Image {
                                blob: canvas_schema::BlobHash(
                        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                            .to_owned(),
                    ),
                                mime: "image/png".to_owned(),
                            },
                            is_locked: true,
                        },
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: cid.clone(),
                        parent: Some(gid.clone()),
                        bounds: card_bounds,
                        rotation_rad: 0.0,
                        z_order: "a00003".to_owned(),
                        kind: NodeKind::Card {
                            text_key: cid.0.clone(),
                            fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                            style: CardStyle::default(),
                        },
                        extra: BTreeMap::new(),
                    },
                ],
                agent_turn: None,
            })
            .unwrap();
        (gid, mid, cid)
    }

    #[test]
    fn group_delete_preserves_locked_media_and_reparents_cleanly() {
        let vp = Vec2::new(1280.0, 720.0);
        let mut engine = CanvasEngine::new(BoardId("g3-group-del".to_owned()));
        let (gid, mid, cid) = insert_group_with_locked_media(
            &mut engine,
            "g-del",
            "m-del",
            Rect::new(100.0, 100.0, 140.0, 130.0),
            Rect::new(260.0, 100.0, 120.0, 80.0),
        );
        engine.selection = [gid.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        assert!(!engine.doc().nodes.contains_key(&gid));
        assert!(!engine.doc().nodes.contains_key(&cid));
        assert_eq!(engine.doc().nodes.get(&mid).unwrap().parent, None);
        assert!(engine.check_invariants().is_ok());

        assert!(engine.undo());
        assert!(engine.doc().nodes.contains_key(&gid));
        assert_eq!(engine.doc().nodes.get(&mid).unwrap().parent, Some(gid));
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn group_cut_and_paste_preserves_locked_media() {
        let vp = Vec2::new(1280.0, 720.0);
        let mut engine = CanvasEngine::new(BoardId("g3-group-cut".to_owned()));
        let (g_cut, m_cut, c_cut) = insert_group_with_locked_media(
            &mut engine,
            "g-cut",
            "m-cut",
            Rect::new(100.0, 100.0, 140.0, 130.0),
            Rect::new(260.0, 100.0, 120.0, 80.0),
        );
        engine.selection = [g_cut.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::CutSelection, vp);
        assert!(!engine.doc().nodes.contains_key(&g_cut));
        assert!(!engine.doc().nodes.contains_key(&c_cut));
        assert_eq!(engine.doc().nodes.get(&m_cut).unwrap().parent, None);
        assert!(engine.check_invariants().is_ok());

        let _ = engine.run_action(ActionId::PasteSelection, vp);
        assert_eq!(
            engine
                .doc()
                .nodes
                .values()
                .filter(|n| n.is_locked())
                .count(),
            1
        );
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn section_delete_preserves_locked_media_and_undoes_cleanly() {
        let mut engine = CanvasEngine::new(BoardId("g3-sec-del".to_owned()));
        let vp = Vec2::new(1280.0, 720.0);
        let sid = NodeId("sec-lock".to_owned());
        let mid = NodeId("m-in-sec".to_owned());
        let cid = NodeId("c-in-sec".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![
                    Node {
                        id: sid.clone(),
                        parent: None,
                        bounds: Rect::new(50.0, 50.0, 400.0, 300.0),
                        rotation_rad: 0.0,
                        z_order: "0a".to_owned(),
                        kind: NodeKind::Section {
                            title: "Locked Sec".to_owned(),
                            fill: Oklch::new(0.62, 0.0, 0.0, 0.14),
                        },
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: mid.clone(),
                        parent: Some(sid.clone()),
                        bounds: Rect::new(80.0, 80.0, 120.0, 80.0),
                        rotation_rad: 0.0,
                        z_order: "a00001".to_owned(),
                        kind: NodeKind::Media {
                            source: canvas_schema::MediaSource::Image {
                                blob: canvas_schema::BlobHash(
                        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                            .to_owned(),
                    ),
                                mime: "image/png".to_owned(),
                            },
                            is_locked: true,
                        },
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: cid.clone(),
                        parent: Some(sid.clone()),
                        bounds: Rect::new(220.0, 80.0, 140.0, 130.0),
                        rotation_rad: 0.0,
                        z_order: "a00002".to_owned(),
                        kind: NodeKind::Card {
                            text_key: cid.0.clone(),
                            fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                            style: CardStyle::default(),
                        },
                        extra: BTreeMap::new(),
                    },
                ],
                agent_turn: None,
            })
            .unwrap();

        engine.selection = [sid.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::DeleteSelection, vp);
        assert!(!engine.doc().nodes.contains_key(&sid));
        assert!(!engine.doc().nodes.contains_key(&cid));
        assert_eq!(engine.doc().nodes.get(&mid).unwrap().parent, None);
        assert!(engine.check_invariants().is_ok());

        assert!(engine.undo());
        assert!(engine.doc().nodes.contains_key(&sid));
        assert_eq!(engine.doc().nodes.get(&mid).unwrap().parent, Some(sid));
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn group_align_left_and_enter_selection_ignore_locked_media() {
        let mut engine = CanvasEngine::new(BoardId("g3-align-enter".to_owned()));
        let vp = Vec2::new(1280.0, 720.0);
        let anchor_card = engine
            .create_card(Rect::new(100.0, 100.0, 140.0, 130.0), "Anchor")
            .unwrap();
        let media_orig = Rect::new(650.0, 100.0, 120.0, 80.0);
        let (gid, mid, cid) = insert_group_with_locked_media(
            &mut engine,
            "g-align",
            "m-align",
            Rect::new(650.0, 200.0, 140.0, 130.0),
            media_orig,
        );

        engine.selection = [anchor_card, gid.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::AlignLeft, vp);
        assert_rect_approx(engine.doc().nodes.get(&mid).unwrap().bounds, media_orig);
        assert!((engine.doc().nodes.get(&cid).unwrap().bounds.x - 100.0).abs() < 1e-4);

        // EnterSelection selects unlocked card (skipping lower z-order locked media).
        engine.selection = [gid].into_iter().collect();
        let _ = engine.run_action(ActionId::EnterSelection, vp);
        assert_eq!(engine.selection, [cid].into_iter().collect());

        // EnterSelection on a Group containing ONLY locked media does not select the locked media.
        let locked_group = NodeId("g-lock-only".to_owned());
        let locked_media = NodeId("m-lock-only".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![
                    Node {
                        id: locked_group.clone(),
                        parent: None,
                        bounds: Rect::new(50.0, 400.0, 120.0, 80.0),
                        rotation_rad: 0.0,
                        z_order: "a00010".to_owned(),
                        kind: NodeKind::Group,
                        extra: BTreeMap::new(),
                    },
                    Node {
                        id: locked_media,
                        parent: Some(locked_group.clone()),
                        bounds: Rect::new(50.0, 400.0, 120.0, 80.0),
                        rotation_rad: 0.0,
                        z_order: "a00011".to_owned(),
                        kind: NodeKind::Media {
                            source: canvas_schema::MediaSource::Image {
                                blob: canvas_schema::BlobHash(
                        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                            .to_owned(),
                    ),
                                mime: "image/png".to_owned(),
                            },
                            is_locked: true,
                        },
                        extra: BTreeMap::new(),
                    },
                ],
                agent_turn: None,
            })
            .unwrap();
        engine.entered_group = None;
        engine.selection = [locked_group].into_iter().collect();
        let _ = engine.run_action(ActionId::EnterSelection, vp);
        assert!(engine.selection.is_empty());
    }

    fn setup_g5_bound_connector(
        engine: &mut CanvasEngine,
        board_id: &str,
    ) -> (NodeId, NodeId, NodeId) {
        let card1 = engine
            .create_card(Rect::new(40.0, 40.0, 140.0, 100.0), "Start")
            .unwrap();
        let card_other = engine
            .create_card(Rect::new(340.0, 40.0, 140.0, 100.0), "Target")
            .unwrap();
        let conn1 = NodeId("conn-g5".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: conn1.clone(),
                    parent: None,
                    bounds: Rect::new(172.0, 82.0, 176.0, 16.0),
                    rotation_rad: 0.0,
                    z_order: "a00099".to_owned(),
                    kind: NodeKind::Connector {
                        start: canvas_schema::ConnectorEndpoint::Bound {
                            node_id: card1.clone(),
                            anchor: Vec2::new(1.0, 0.5),
                        },
                        end: canvas_schema::ConnectorEndpoint::Bound {
                            node_id: card_other.clone(),
                            anchor: Vec2::new(0.0, 0.5),
                        },
                        color: Oklch::new(0.54, 0.0, 0.0, 1.0),
                        width: 2.5,
                        start_cap: canvas_schema::ConnectorCap::None,
                        end_cap: canvas_schema::ConnectorCap::Arrow,
                        label: None,
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .unwrap();
        ack_pending_as_snapshot(engine, board_id, 1);
        (card1, card_other, conn1)
    }

    fn remote_remove(engine: &mut CanvasEngine, seq: u64, id: NodeId) {
        assert!(engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: seq,
            op_id: canvas_schema::OpId {
                client: ClientId("remote".to_owned()),
                seq,
            },
            ops: vec![canvas_schema::NodeOp::Remove(id)],
            agent_turn: None,
        }));
    }

    #[test]
    fn g5_dragging_connector_end_with_remote_target_delete_escapes() {
        let mut engine = CanvasEngine::new(BoardId("g5-conn-end-esc".to_owned()));
        let (card1, card_other, conn1) = setup_g5_bound_connector(&mut engine, "g5-conn-end-esc");

        engine.selection = [conn1.clone()].into_iter().collect();
        let handles = engine.selection_overlay().connector_handles.unwrap();
        engine.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
        engine.pointer_move_unified(&[sample(150.0, 160.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::DraggingConnectorEnd(_)));

        remote_remove(&mut engine, 2, card_other);
        assert!(matches!(engine.tool, ToolState::DraggingConnectorEnd(_)));
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.doc().check_invariants().is_ok());

        let node = engine.doc().nodes.get(&conn1).unwrap();
        assert!(matches!(
            &node.kind,
            NodeKind::Connector {
                start: canvas_schema::ConnectorEndpoint::Bound { node_id, .. },
                end: canvas_schema::ConnectorEndpoint::Free { .. },
                ..
            } if *node_id == card1
        ));
    }

    #[test]
    fn g5_dragging_connector_end_with_remote_target_delete_commits() {
        let mut engine = CanvasEngine::new(BoardId("g5-conn-end-up".to_owned()));
        let (_card1, card_other, conn1) = setup_g5_bound_connector(&mut engine, "g5-conn-end-up");

        engine.selection = [conn1].into_iter().collect();
        let handles = engine.selection_overlay().connector_handles.unwrap();
        engine.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
        engine.pointer_move_unified(&[sample(150.0, 160.0, 20)], 0);
        remote_remove(&mut engine, 2, card_other);
        engine.pointer_up_unified(sample(150.0, 160.0, 30));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.doc().check_invariants().is_ok());
    }

    #[test]
    fn g5_dragging_connector_body_with_remote_target_delete_escapes_cleanly() {
        let mut engine = CanvasEngine::new(BoardId("g5-conn-body".to_owned()));
        let (_card1, card_other, conn1) = setup_g5_bound_connector(&mut engine, "g5-conn-body");

        engine.selection = [conn1].into_iter().collect();
        engine.pointer_down_unified(sample(260.0, 90.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(280.0, 130.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::Dragging(_)));

        remote_remove(&mut engine, 2, card_other);
        assert!(matches!(engine.tool, ToolState::Dragging(_)));
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert!(engine.doc().check_invariants().is_ok());
    }

    fn setup_grouped_cards_g5(board_id: &str) -> (CanvasEngine, NodeId, NodeId, NodeId) {
        let mut engine = CanvasEngine::new(BoardId(board_id.to_owned()));
        let c1 = engine
            .create_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Child 1")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(300.0, 100.0, 140.0, 100.0), "Child 2")
            .unwrap();
        let g1 = group_selected(&mut engine, &[c1.clone(), c2.clone()]);
        ack_pending_as_snapshot(&mut engine, board_id, 1);
        (engine, g1, c1, c2)
    }

    fn send_remote_ungroup_g5(
        eng: &mut CanvasEngine,
        seq: u64,
        g1: &NodeId,
        c1: &NodeId,
        c2: &NodeId,
    ) {
        let mut n1 = eng.doc().nodes.get(c1).unwrap().clone();
        let mut n2 = eng.doc().nodes.get(c2).unwrap().clone();
        n1.parent = None;
        n2.parent = None;
        assert!(eng.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: seq,
            op_id: canvas_schema::OpId {
                client: ClientId("remote".to_owned()),
                seq,
            },
            ops: vec![
                canvas_schema::NodeOp::Remove(g1.clone()),
                canvas_schema::NodeOp::Upsert(n1),
                canvas_schema::NodeOp::Upsert(n2),
            ],
            agent_turn: None,
        }));
    }

    #[test]
    fn g5_child_drag_with_remote_ungroup_keeps_invariants() {
        let vp = Vec2::new(1280.0, 720.0);
        let (mut engine, g1, c1, c2) = setup_grouped_cards_g5("g5-ungroup-drag-esc");
        engine.selection = [g1.clone()].into_iter().collect();
        let _ = engine.run_action(ActionId::EnterSelection, vp);
        engine.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(200.0, 175.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::Dragging(_)));
        send_remote_ungroup_g5(&mut engine, 2, &g1, &c1, &c2);
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));
        assert_eq!(engine.doc().nodes.get(&c1).unwrap().parent, None);
        assert!(engine.doc().check_invariants().is_ok());

        let (mut engine2, g2, c3, c4) = setup_grouped_cards_g5("g5-ungroup-drag-up");
        engine2.selection = [g2.clone()].into_iter().collect();
        let _ = engine2.run_action(ActionId::EnterSelection, vp);
        engine2.pointer_down_unified(sample(170.0, 150.0, 30), 0, false);
        engine2.pointer_move_unified(&[sample(210.0, 175.0, 40)], 0);
        send_remote_ungroup_g5(&mut engine2, 2, &g2, &c3, &c4);
        engine2.pointer_up_unified(sample(210.0, 175.0, 50));
        assert_eq!(engine2.doc().nodes.get(&c3).unwrap().parent, None);
        assert!(engine2.doc().check_invariants().is_ok());
    }

    #[test]
    fn g5_child_resize_with_remote_ungroup_keeps_invariants() {
        let (mut engine, g1, c1, c2) = setup_grouped_cards_g5("g5-ungroup-res-esc");
        engine.selection = [c1.clone()].into_iter().collect();
        let se = engine
            .selection_overlay()
            .handles
            .into_iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap();
        engine.pointer_down_unified(sample(se.x, se.y, 10), 0, false);
        engine.pointer_move_unified(&[sample(se.x + 30.0, se.y + 20.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::Resizing(_)));
        send_remote_ungroup_g5(&mut engine, 2, &g1, &c1, &c2);
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));
        assert_eq!(engine.doc().nodes.get(&c1).unwrap().parent, None);
        assert!(engine.doc().check_invariants().is_ok());

        let (mut engine2, g2, c3, c4) = setup_grouped_cards_g5("g5-ungroup-res-up");
        engine2.selection = [c3.clone()].into_iter().collect();
        let se2 = engine2
            .selection_overlay()
            .handles
            .into_iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap();
        engine2.pointer_down_unified(sample(se2.x, se2.y, 30), 0, false);
        engine2.pointer_move_unified(&[sample(se2.x + 30.0, se2.y + 20.0, 40)], 0);
        send_remote_ungroup_g5(&mut engine2, 2, &g2, &c3, &c4);
        engine2.pointer_up_unified(sample(se2.x + 30.0, se2.y + 20.0, 50));
        assert_eq!(engine2.doc().nodes.get(&c3).unwrap().parent, None);
        assert!(engine2.doc().check_invariants().is_ok());
    }

    #[test]
    fn g5_child_rotate_with_remote_ungroup_keeps_invariants() {
        let (mut engine, g1, c1, c2) = setup_grouped_cards_g5("g5-ungroup-rot-esc");
        engine.selection = [c1.clone()].into_iter().collect();
        engine.set_input_modality(InputModality::Coarse);
        let rh = engine.selection_overlay().rotate_handle.unwrap();
        engine.pointer_down_unified(sample(rh.x, rh.y, 10), 0, false);
        engine.pointer_move_unified(&[sample(rh.x + 40.0, rh.y + 20.0, 20)], 0);
        assert!(matches!(engine.tool, ToolState::Rotating(_)));
        send_remote_ungroup_g5(&mut engine, 2, &g1, &c1, &c2);
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));
        assert_eq!(engine.doc().nodes.get(&c1).unwrap().parent, None);
        assert!(engine.doc().check_invariants().is_ok());

        let (mut engine2, g2, c3, c4) = setup_grouped_cards_g5("g5-ungroup-rot-up");
        engine2.selection = [c3.clone()].into_iter().collect();
        engine2.set_input_modality(InputModality::Coarse);
        let rh2 = engine2.selection_overlay().rotate_handle.unwrap();
        engine2.pointer_down_unified(sample(rh2.x, rh2.y, 30), 0, false);
        engine2.pointer_move_unified(&[sample(rh2.x + 40.0, rh2.y + 20.0, 40)], 0);
        send_remote_ungroup_g5(&mut engine2, 2, &g2, &c3, &c4);
        engine2.pointer_up_unified(sample(rh2.x + 40.0, rh2.y + 20.0, 50));
        assert_eq!(engine2.doc().nodes.get(&c3).unwrap().parent, None);
        assert!(engine2.doc().check_invariants().is_ok());
    }

    fn draw_horizontal_ink(engine: &mut CanvasEngine, y: f64, base_ts: i64) {
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(0.0, y, base_ts)));
        let pts: Vec<StylusSample> = (1..=12)
            .map(|i| sample(f64::from(i) * 10.0, y, base_ts + i64::from(i) * 8))
            .collect();
        engine.handle_input(&InputEvent::PointerMove(pts));
        engine.handle_input(&InputEvent::PointerUp(sample(120.0, y, base_ts + 110)));
    }

    #[test]
    fn g5_erasing_vector_split_with_remote_delete_does_not_resurrect_on_cancel() {
        let mut engine = CanvasEngine::new(BoardId("g5-erase-cancel".to_owned()));
        draw_horizontal_ink(&mut engine, 50.0, 10);
        let ink1 = engine.doc().nodes.keys().next().unwrap().clone();
        draw_horizontal_ink(&mut engine, 200.0, 200);
        let ink2 = engine
            .doc()
            .nodes
            .keys()
            .find(|id| *id != &ink1)
            .unwrap()
            .clone();
        ack_pending_as_snapshot(&mut engine, "g5-erase-cancel", 1);

        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 400)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(60.0, 80.0, 410)]));
        assert!(matches!(engine.tool, ToolState::Erasing(_)));
        assert!(!engine.doc().nodes.contains_key(&ink1));
        assert!(engine.doc().nodes.len() >= 3);

        remote_remove(&mut engine, 2, ink1.clone());
        engine.handle_input(&InputEvent::PointerCancel);
        assert!(!engine.doc().nodes.contains_key(&ink1));
        assert!(engine.doc().nodes.contains_key(&ink2));
        assert_eq!(engine.doc().nodes.len(), 1);
        assert!(engine.doc().check_invariants().is_ok());
    }

    #[test]
    fn g5_erasing_vector_split_with_remote_delete_pointer_up_preserves_survivor() {
        let mut engine = CanvasEngine::new(BoardId("g5-erase-up".to_owned()));
        draw_horizontal_ink(&mut engine, 50.0, 10);
        let ink1 = engine.doc().nodes.keys().next().unwrap().clone();
        draw_horizontal_ink(&mut engine, 200.0, 200);
        let ink2 = engine
            .doc()
            .nodes
            .keys()
            .find(|id| *id != &ink1)
            .unwrap()
            .clone();
        ack_pending_as_snapshot(&mut engine, "g5-erase-up", 1);

        engine.set_tool_mode(ToolMode::Eraser);
        engine.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 400)));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(60.0, 80.0, 410),
            sample(60.0, 230.0, 420),
        ]));
        assert!(!engine.doc().nodes.contains_key(&ink1));
        assert!(!engine.doc().nodes.contains_key(&ink2));

        remote_remove(&mut engine, 2, ink1.clone());
        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 230.0, 430)));
        assert!(!engine.doc().nodes.contains_key(&ink1));
        assert!(!engine.doc().nodes.contains_key(&ink2));
        assert_eq!(engine.doc().nodes.len(), 2);
        assert!(engine.doc().check_invariants().is_ok());
    }

    fn send_unrelated_remote_card(engine: &mut CanvasEngine, seq: u64, id: &str) -> NodeId {
        let remote_id = NodeId(id.to_owned());
        let node = Node {
            id: remote_id.clone(),
            parent: None,
            bounds: Rect::new(
                800.0 + f64::from(u32::try_from(seq).unwrap_or(0)) * 20.0,
                600.0,
                120.0,
                80.0,
            ),
            rotation_rad: 0.0,
            z_order: format!("z{seq:05}"),
            kind: NodeKind::Card {
                text_key: remote_id.0.clone(),
                fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
                style: CardStyle::default(),
            },
            extra: BTreeMap::new(),
        };
        assert!(engine.receive_sync_msg(SyncServerMsg::Committed {
            server_seq: seq,
            op_id: canvas_schema::OpId {
                client: ClientId("remote".to_owned()),
                seq,
            },
            ops: vec![canvas_schema::NodeOp::Upsert(node)],
            agent_turn: None,
        }));
        remote_id
    }

    fn assert_alt_clone_active(engine: &CanvasEngine, clone_id: &NodeId) {
        assert!(matches!(
            &engine.tool,
            ToolState::Dragging(d) if d.alt_clones.is_some()
        ));
        assert_eq!(engine.selection, [clone_id.clone()].into_iter().collect());
    }

    #[test]
    fn g6_alt_drag_survives_unrelated_sync_commit_and_clones_on_up() {
        let mut engine = CanvasEngine::new(BoardId("g6-alt-up".to_owned()));
        let orig_bounds = Rect::new(100.0, 100.0, 140.0, 100.0);
        let orig_id = engine.create_card(orig_bounds, "Keep Me").unwrap();
        ack_pending_as_snapshot(&mut engine, "g6-alt-up", 1);

        engine.selection = [orig_id.clone()].into_iter().collect();
        engine.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(170.0, 150.0, 15)], MOD_ALT);
        let clone_id = engine.selection.iter().next().unwrap().clone();
        assert_ne!(clone_id, orig_id);

        let remote_id = send_unrelated_remote_card(&mut engine, 2, "remote-zero");
        assert_alt_clone_active(&engine, &clone_id);

        engine.pointer_move_unified(&[sample(270.0, 210.0, 20)], MOD_ALT);
        let remote_id2 = send_unrelated_remote_card(&mut engine, 3, "remote-moved");
        assert_alt_clone_active(&engine, &clone_id);

        engine.pointer_up_unified(sample(270.0, 210.0, 30));
        assert!(matches!(engine.tool, ToolState::Idle));
        assert_eq!(engine.selection, [clone_id.clone()].into_iter().collect());
        assert_eq!(engine.doc().nodes.len(), 4);
        assert!(engine.doc().nodes.contains_key(&remote_id));
        assert!(engine.doc().nodes.contains_key(&remote_id2));
        assert_rect_approx(
            engine.doc().nodes.get(&orig_id).unwrap().bounds,
            orig_bounds,
        );
        assert_rect_approx(
            engine.doc().nodes.get(&clone_id).unwrap().bounds,
            Rect::new(200.0, 160.0, 140.0, 100.0),
        );
        assert_eq!(engine.sync.text.get_text(&clone_id.0), "Keep Me");
        assert!(engine.doc().check_invariants().is_ok());
    }

    #[test]
    fn g6_alt_drag_survives_unrelated_sync_commit_and_restores_selection_on_escape() {
        let mut engine = CanvasEngine::new(BoardId("g6-alt-esc".to_owned()));
        let orig_bounds = Rect::new(100.0, 100.0, 140.0, 100.0);
        let orig_id = engine.create_card(orig_bounds, "Esc Me").unwrap();
        ack_pending_as_snapshot(&mut engine, "g6-alt-esc", 1);

        engine.selection = [orig_id.clone()].into_iter().collect();
        engine.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(250.0, 190.0, 20)], MOD_ALT);
        let clone_id = engine.selection.iter().next().unwrap().clone();
        assert_ne!(clone_id, orig_id);

        let remote_id = send_unrelated_remote_card(&mut engine, 2, "remote-esc");
        assert_alt_clone_active(&engine, &clone_id);
        assert!(press_test_key(&mut engine, "Escape", "Escape", 0));

        assert!(matches!(engine.tool, ToolState::Idle));
        assert_eq!(engine.selection, [orig_id.clone()].into_iter().collect());
        assert!(!engine.doc().nodes.contains_key(&clone_id));
        assert!(engine.doc().nodes.contains_key(&remote_id));
        assert_eq!(engine.doc().nodes.len(), 2);
        assert_rect_approx(
            engine.doc().nodes.get(&orig_id).unwrap().bounds,
            orig_bounds,
        );
        assert!(engine.doc().check_invariants().is_ok());
    }

    fn verify_g6_resize_survives_sync() {
        let mut eng = CanvasEngine::new(BoardId("g6-res".to_owned()));
        let card = eng
            .create_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Resize")
            .unwrap();
        ack_pending_as_snapshot(&mut eng, "g6-res", 1);
        eng.selection = [card.clone()].into_iter().collect();
        let se = eng
            .selection_overlay()
            .handles
            .into_iter()
            .find(|h| h.kind == ResizeHandle::Se)
            .unwrap();
        eng.pointer_down_unified(sample(se.x, se.y, 10), 0, false);
        eng.pointer_move_unified(&[sample(se.x + 40.0, se.y + 30.0, 20)], 0);
        assert!(matches!(eng.tool, ToolState::Resizing(_)));
        let _ = send_unrelated_remote_card(&mut eng, 2, "remote-res");
        assert!(matches!(eng.tool, ToolState::Resizing(_)));
        eng.pointer_up_unified(sample(se.x + 40.0, se.y + 30.0, 30));
        let resized = eng.doc().nodes.get(&card).unwrap().bounds;
        assert!((resized.width - 180.0).abs() < 1e-4);
        assert!((resized.height - 130.0).abs() < 1e-4);
        assert!(eng.doc().check_invariants().is_ok());
    }

    fn verify_g6_rotate_survives_sync() {
        let mut eng = CanvasEngine::new(BoardId("g6-rot".to_owned()));
        let card = eng
            .create_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Rotate")
            .unwrap();
        ack_pending_as_snapshot(&mut eng, "g6-rot", 1);
        eng.selection = [card.clone()].into_iter().collect();
        eng.set_input_modality(InputModality::Coarse);
        let rh = eng.selection_overlay().rotate_handle.unwrap();
        eng.pointer_down_unified(sample(rh.x, rh.y, 10), 0, false);
        eng.pointer_move_unified(&[sample(rh.x + 60.0, rh.y + 40.0, 20)], 0);
        assert!(matches!(eng.tool, ToolState::Rotating(_)));
        let _ = send_unrelated_remote_card(&mut eng, 2, "remote-rot");
        assert!(matches!(eng.tool, ToolState::Rotating(_)));
        eng.pointer_up_unified(sample(rh.x + 60.0, rh.y + 40.0, 30));
        assert!(eng.doc().nodes.get(&card).unwrap().rotation_rad.abs() > 0.1);
        assert!(eng.doc().check_invariants().is_ok());
    }

    fn verify_g6_connector_end_survives_sync() {
        let mut eng = CanvasEngine::new(BoardId("g6-conn".to_owned()));
        let (_card1, _card_other, conn1) = setup_g5_bound_connector(&mut eng, "g6-conn");
        let card3 = eng
            .create_card(Rect::new(40.0, 260.0, 140.0, 100.0), "Rebind")
            .unwrap();
        ack_pending_as_snapshot(&mut eng, "g6-conn", 2);

        eng.selection = [conn1.clone()].into_iter().collect();
        let handles = eng.selection_overlay().connector_handles.unwrap();
        eng.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
        eng.pointer_move_unified(&[sample(20.0, 210.0, 20)], 0);
        let _ = send_unrelated_remote_card(&mut eng, 3, "remote-conn-1");
        assert!(matches!(eng.tool, ToolState::DraggingConnectorEnd(_)));
        eng.pointer_up_unified(sample(20.0, 210.0, 30));
        assert!(matches!(
            &eng.doc().nodes.get(&conn1).unwrap().kind,
            NodeKind::Connector {
                start: canvas_schema::ConnectorEndpoint::Free { .. },
                ..
            }
        ));

        let handles2 = eng.selection_overlay().connector_handles.unwrap();
        eng.pointer_down_unified(sample(handles2.end.x, handles2.end.y, 40), 0, false);
        eng.pointer_move_unified(&[sample(40.0, 310.0, 50)], 0);
        let _ = send_unrelated_remote_card(&mut eng, 4, "remote-conn-2");
        assert!(matches!(eng.tool, ToolState::DraggingConnectorEnd(_)));
        eng.pointer_up_unified(sample(40.0, 310.0, 60));
        assert!(matches!(
            &eng.doc().nodes.get(&conn1).unwrap().kind,
            NodeKind::Connector {
                start: canvas_schema::ConnectorEndpoint::Free { .. },
                end: canvas_schema::ConnectorEndpoint::Bound { node_id, .. },
                ..
            } if *node_id == card3
        ));
        assert!(eng.doc().check_invariants().is_ok());
    }

    #[test]
    fn g6_resize_rotate_and_connector_end_survive_unrelated_sync_commit_on_up() {
        verify_g6_resize_survives_sync();
        verify_g6_rotate_survives_sync();
        verify_g6_connector_end_survives_sync();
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

        engine.pointer_down_unified(sample(400.0, 300.0, 10), 0, false);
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
        engine.pointer_down_unified(sample(400.0, 300.0, 10), 0, false);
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

        engine.pointer_down_unified(sample(100.0, 120.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(520.0, 360.0, 20)], 0);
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
        engine.pointer_down_unified(sample(600.0, 100.0, 40), 0, false);
        engine.pointer_move_unified(&[sample(640.0, 130.0, 50)], 0);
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

    #[test]
    fn toggle_lock_hotkey_and_undo_redo() {
        let mut engine = CanvasEngine::new(BoardId("f0c-lock".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let mid = insert_media_node(
            &mut engine,
            "m-toggle",
            Rect::new(100.0, 120.0, 200.0, 160.0),
        );

        assert!(
            engine
                .search_actions("unlock", false)
                .iter()
                .all(|a| a.id != "arrange.unlock_all_media")
        );

        engine.select_pointer_down(Vec2::new(150.0, 160.0), false);
        engine.select_pointer_up(Vec2::new(150.0, 160.0));
        assert_eq!(
            engine.selection_overlay().active_media_lock,
            Some(PropertyState::Same(false))
        );

        let lock_res = engine.handle_key_down(
            &KeyPress {
                key: "l",
                code: "KeyL",
                mods: MOD_PRIMARY | MOD_SHIFT,
                now_ms: 10,
            },
            vp,
        );
        assert!(lock_res.handled);
        assert_eq!(lock_res.action_id, Some("arrange.toggle_lock"));
        assert!(engine.doc().nodes.get(&mid).unwrap().is_locked());
        assert!(engine.selection.contains(&mid));
        assert!(engine.selection_overlay().selection_box.is_none());

        assert!(engine.undo());
        assert!(!engine.doc().nodes.get(&mid).unwrap().is_locked());
        assert!(engine.redo());
        assert!(engine.doc().nodes.get(&mid).unwrap().is_locked());
    }

    #[test]
    fn locked_media_context_menu_unlocks_and_omits_edit_actions() {
        let mut engine = CanvasEngine::new(BoardId("f0c-ctx".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let mid =
            insert_locked_media_node(&mut engine, "m-ctx", Rect::new(100.0, 120.0, 200.0, 160.0));

        let menu = engine.prepare_context_menu_at(Vec2::new(150.0, 160.0), false);
        assert!(engine.selection.contains(&mid));
        assert_eq!(menu.len(), 1);
        assert_eq!(menu[0].id, "arrange.toggle_lock");
        assert_eq!(menu[0].fallback_title, "Unlock");

        let _ = engine.run_action(ActionId::ToggleLock, vp);
        assert!(!engine.doc().nodes.get(&mid).unwrap().is_locked());
    }

    #[test]
    fn unlock_all_media_and_semantic_labels() {
        let mut engine = CanvasEngine::new(BoardId("f0c-unlock-all".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let mid =
            insert_locked_media_node(&mut engine, "m-img", Rect::new(100.0, 120.0, 200.0, 160.0));
        let pdf_id = NodeId("m-pdf".to_owned());
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![Node {
                    id: pdf_id.clone(),
                    parent: None,
                    bounds: Rect::new(360.0, 120.0, 180.0, 240.0),
                    rotation_rad: 0.0,
                    z_order: "a00100".to_owned(),
                    kind: NodeKind::Media {
                        source: canvas_schema::MediaSource::PdfPage {
                            blob: canvas_schema::BlobHash("c".repeat(64)),
                            page_index: 0,
                        },
                        is_locked: true,
                    },
                    extra: BTreeMap::new(),
                }],
                agent_turn: None,
            })
            .unwrap();

        let sem = engine.semantic_tree();
        let labels: BTreeMap<String, String> = sem
            .reading_order
            .into_iter()
            .map(|n| (n.id.0, n.label))
            .collect();
        assert_eq!(
            labels.get(&mid.0).map(String::as_str),
            Some("Image (PNG) (Locked)")
        );
        assert_eq!(
            labels.get(&pdf_id.0).map(String::as_str),
            Some("PDF page 1 (Locked)")
        );

        let unlock_all = find_action(&engine, "unlock", "arrange.unlock_all_media");
        assert!(unlock_all.enabled);
        let _ = engine.run_action(ActionId::UnlockAllMedia, vp);
        assert!(!engine.doc().nodes.get(&mid).unwrap().is_locked());
        assert!(!engine.doc().nodes.get(&pdf_id).unwrap().is_locked());
        assert!(engine.selection.contains(&mid));
        assert!(engine.selection.contains(&pdf_id));
    }

    #[test]
    fn prepare_frame_sanitizes_negative_and_nan_viewports_without_panic() {
        let mut engine = CanvasEngine::new(BoardId("vp-sanitize".to_owned()));
        let valid_vp = Vec2::new(1024.0, 768.0);
        let _ = engine.prepare_frame(valid_vp);

        // Add an Ink stroke intersecting the origin.
        engine.set_tool_mode(ToolMode::Ink);
        engine.pointer_down_unified(sample(0.0, 10.0, 10), 0, false);
        engine.pointer_move_unified(&[sample(80.0, 40.0, 20)], 0);
        engine.pointer_up_unified(sample(80.0, 40.0, 30));

        // Start an active CreatingConnector preview.
        engine.set_tool_mode(ToolMode::Connector);
        engine.pointer_down_unified(sample(20.0, 20.0, 40), 0, false);
        engine.pointer_move_unified(&[sample(160.0, 120.0, 50)], 0);
        assert!(matches!(engine.tool, ToolState::CreatingConnector(_)));

        let f_neg = engine.prepare_frame(Vec2::new(-10.0, 600.0));
        assert!(f_neg.draw_op_count() > 0);
        assert_eq!(engine.viewport(), valid_vp);

        let f_nan = engine.prepare_frame(Vec2::new(f64::NAN, 600.0));
        assert!(f_nan.draw_op_count() > 0);
        assert_eq!(engine.viewport(), valid_vp);

        let f_neg_y = engine.prepare_frame(Vec2::new(800.0, -50.0));
        assert!(f_neg_y.draw_op_count() > 0);
        assert_eq!(engine.viewport(), valid_vp);
    }

    #[test]
    fn locked_media_over_empty_section_right_click_unlocks() {
        let mut engine = CanvasEngine::new(BoardId("sec-media-ctx".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        let sec_id = NodeId("sec-empty".to_owned());
        let sec = Node {
            id: sec_id.clone(),
            parent: None,
            bounds: Rect::new(50.0, 50.0, 400.0, 400.0),
            rotation_rad: 0.0,
            z_order: "00".to_owned(),
            kind: NodeKind::Section {
                title: "Empty Section".to_owned(),
                fill: Oklch::new(0.62, 0.0, 0.0, 0.14),
            },
            extra: BTreeMap::new(),
        };
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![sec],
                agent_turn: None,
            })
            .unwrap();

        let media_id = insert_locked_media_node(
            &mut engine,
            "m-over-sec",
            Rect::new(100.0, 100.0, 200.0, 200.0),
        );

        // Right-click overlapping locked Media interior -> must select locked Media & expose Unlock.
        let menu = engine.prepare_context_menu_at(Vec2::new(150.0, 150.0), false);
        assert_eq!(engine.selection, BTreeSet::from([media_id.clone()]));
        assert_eq!(menu.len(), 1);
        assert_eq!(menu[0].id, "arrange.toggle_lock");
        assert_eq!(menu[0].fallback_title, "Unlock");

        // Right-clicking the Section's header pill still selects the Section, not the Media.
        let header_menu = engine.prepare_context_menu_at(Vec2::new(70.0, 30.0), false);
        assert_eq!(engine.selection, BTreeSet::from([sec_id]));
        assert!(header_menu.iter().any(|a| a.id == "edit.delete_selection"));

        // Unlock via ToggleLock works cleanly after right-clicking the Media again.
        let _ = engine.prepare_context_menu_at(Vec2::new(150.0, 150.0), false);
        assert_eq!(
            engine.run_action(ActionId::ToggleLock, vp),
            ActionEffect::Handled
        );
        assert!(!engine.doc().nodes.get(&media_id).unwrap().is_locked());
    }

    #[test]
    fn transform_nodes_rejects_zero_sized_media_and_widget() {
        let mut engine = CanvasEngine::new(BoardId("transform-valid".to_owned()));
        let mid = insert_media_node(&mut engine, "m-zero", Rect::new(10.0, 10.0, 120.0, 80.0));
        let wid = engine
            .create_widget(
                Rect::new(200.0, 10.0, 160.0, 100.0),
                WidgetCreateSpec {
                    bundle_id: "ai.zero".to_owned(),
                    title: None,
                    html: None,
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            )
            .unwrap();

        let err_m = engine
            .dispatch(&Command::TransformNodes {
                updates: vec![canvas_schema::NodeTransform {
                    id: mid,
                    bounds: Rect::new(10.0, 10.0, 0.0, 80.0),
                    rotation_rad: 0.0,
                }],
                agent_turn: None,
            })
            .unwrap_err();
        assert_eq!(err_m, canvas_schema::Rejection::NonFiniteGeometry);

        let err_w = engine
            .dispatch(&Command::TransformNodes {
                updates: vec![canvas_schema::NodeTransform {
                    id: wid,
                    bounds: Rect::new(200.0, 10.0, 160.0, 0.0),
                    rotation_rad: 0.0,
                }],
                agent_turn: None,
            })
            .unwrap_err();
        assert_eq!(err_w, canvas_schema::Rejection::NonFiniteGeometry);
        assert!(engine.check_invariants().is_ok());
    }

    #[test]
    fn nudge_locked_only_selection_is_disabled_and_ignored() {
        let mut engine = CanvasEngine::new(BoardId("nudge-locked".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let orig = Rect::new(100.0, 120.0, 200.0, 160.0);
        let mid = insert_locked_media_node(&mut engine, "m-nudge-lock", orig);

        let _ = engine.prepare_context_menu_at(Vec2::new(150.0, 160.0), false);
        assert_eq!(engine.selection, BTreeSet::from([mid.clone()]));
        assert_eq!(
            actions::action_availability(&engine, ActionId::NudgeLeft),
            actions::ActionAvailability::Disabled("action.reason_locked")
        );
        assert_eq!(
            actions::action_availability(&engine, ActionId::NudgeRightFast),
            actions::ActionAvailability::Disabled("action.reason_locked")
        );
        assert_eq!(
            engine.run_action(ActionId::NudgeLeft, vp),
            ActionEffect::Ignored
        );
        assert_eq!(
            engine.run_action(ActionId::NudgeRightFast, vp),
            ActionEffect::Ignored
        );
        assert_eq!(engine.doc().nodes.get(&mid).unwrap().bounds, orig);
    }

    fn insert_section_node(
        engine: &mut CanvasEngine,
        id: &str,
        bounds: Rect,
        z_order: &str,
    ) -> NodeId {
        let sec_id = NodeId(id.to_owned());
        let sec = Node {
            id: sec_id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: z_order.to_owned(),
            kind: NodeKind::Section {
                title: "Section".to_owned(),
                fill: Oklch::new(0.62, 0.0, 0.0, 0.14),
            },
            extra: BTreeMap::new(),
        };
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![sec],
                agent_turn: None,
            })
            .unwrap();
        sec_id
    }

    fn insert_media_with(
        engine: &mut CanvasEngine,
        id: &str,
        bounds: Rect,
        z_order: &str,
        is_locked: bool,
    ) -> NodeId {
        let mid = NodeId(id.to_owned());
        let node = Node {
            id: mid.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: z_order.to_owned(),
            kind: NodeKind::Media {
                source: canvas_schema::MediaSource::Image {
                    blob: canvas_schema::BlobHash("b".repeat(64)),
                    mime: "image/png".to_owned(),
                },
                is_locked,
            },
            extra: BTreeMap::new(),
        };
        engine
            .dispatch(&Command::ReplaceNodes {
                remove: Vec::new(),
                insert: vec![node],
                agent_turn: None,
            })
            .unwrap();
        mid
    }

    #[test]
    fn context_menu_unlocked_card_beats_locked_media_in_both_z_orders() {
        let mut engine = CanvasEngine::new(BoardId("ctx-card-vs-media".to_owned()));
        let card_above = engine
            .create_card(Rect::new(120.0, 120.0, 140.0, 90.0), "Above")
            .unwrap();
        let m_below = insert_media_with(
            &mut engine,
            "m-below",
            Rect::new(80.0, 80.0, 260.0, 220.0),
            "000010",
            true,
        );
        // Case 1a: Card z_order > locked Media z_order.
        let overlap_menu = engine.prepare_context_menu_at(Vec2::new(160.0, 160.0), false);
        assert_eq!(engine.selection, BTreeSet::from([card_above]));
        assert!(overlap_menu.iter().all(|a| a.id != "arrange.toggle_lock"));

        // Exposed Media region selects locked Media and exposes Unlock.
        let exposed_menu = engine.prepare_context_menu_at(Vec2::new(90.0, 90.0), false);
        assert_eq!(engine.selection, BTreeSet::from([m_below]));
        assert_eq!(exposed_menu.len(), 1);
        assert_eq!(exposed_menu[0].id, "arrange.toggle_lock");
        assert_eq!(exposed_menu[0].fallback_title, "Unlock");

        // Case 1b: Card z_order < locked Media z_order.
        let card_below = engine
            .create_card(Rect::new(420.0, 120.0, 140.0, 90.0), "Below")
            .unwrap();
        let m_above = insert_media_with(
            &mut engine,
            "m-above",
            Rect::new(380.0, 80.0, 260.0, 220.0),
            "zzzzzz",
            true,
        );
        let overlap_menu2 = engine.prepare_context_menu_at(Vec2::new(460.0, 160.0), false);
        assert_eq!(engine.selection, BTreeSet::from([card_below]));
        assert!(overlap_menu2.iter().all(|a| a.id != "arrange.toggle_lock"));

        let exposed_menu2 = engine.prepare_context_menu_at(Vec2::new(390.0, 90.0), false);
        assert_eq!(engine.selection, BTreeSet::from([m_above]));
        assert_eq!(exposed_menu2.len(), 1);
        assert_eq!(exposed_menu2[0].id, "arrange.toggle_lock");
    }

    #[test]
    fn context_menu_section_header_and_border_beat_locked_media() {
        let mut engine = CanvasEngine::new(BoardId("ctx-sec-edge-vs-media".to_owned()));
        let sec_id = insert_section_node(
            &mut engine,
            "sec",
            Rect::new(100.0, 100.0, 400.0, 300.0),
            "a00010",
        );
        // Locked Media overlaps both the Section's header pill (above y=100) and its left/top border.
        let mid = insert_media_with(
            &mut engine,
            "m-edge",
            Rect::new(80.0, 60.0, 300.0, 250.0),
            "zzzzzz",
            true,
        );

        // Header pill hit -> selects Section.
        let _ = engine.prepare_context_menu_at(Vec2::new(120.0, 82.0), false);
        assert_eq!(engine.selection, BTreeSet::from([sec_id.clone()]));

        // Section border edge hit -> selects Section.
        let _ = engine.prepare_context_menu_at(Vec2::new(100.0, 200.0), false);
        assert_eq!(engine.selection, BTreeSet::from([sec_id]));

        // Strict interior hit on locked Media -> selects Media.
        let interior_menu = engine.prepare_context_menu_at(Vec2::new(200.0, 200.0), false);
        assert_eq!(engine.selection, BTreeSet::from([mid]));
        assert_eq!(interior_menu[0].id, "arrange.toggle_lock");
    }

    #[test]
    fn context_menu_locked_media_beats_empty_section_across_z_orders() {
        let mut engine = CanvasEngine::new(BoardId("ctx-empty-sec-media".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let sec_id = insert_section_node(
            &mut engine,
            "sec-1",
            Rect::new(50.0, 50.0, 500.0, 400.0),
            "a00050",
        );
        let mid = insert_media_with(
            &mut engine,
            "m-sb",
            Rect::new(120.0, 120.0, 160.0, 140.0),
            "a00080",
            false,
        );

        // Subcase 3a: SendBackward then ToggleLock (m.z_order < sec.z_order).
        engine.selection = BTreeSet::from([mid.clone()]);
        let _ = engine.run_action(ActionId::SendBackward, vp);
        let _ = engine.run_action(ActionId::ToggleLock, vp);
        assert!(engine.doc().nodes.get(&mid).unwrap().is_locked());
        assert!(
            engine.doc().nodes.get(&mid).unwrap().z_order
                < engine.doc().nodes.get(&sec_id).unwrap().z_order
        );

        let menu = engine.prepare_context_menu_at(Vec2::new(180.0, 180.0), false);
        assert_eq!(engine.selection, BTreeSet::from([mid.clone()]));
        assert_eq!(menu[0].id, "arrange.toggle_lock");
        assert_eq!(menu[0].fallback_title, "Unlock");
        assert_eq!(
            engine.run_action(ActionId::ToggleLock, vp),
            ActionEffect::Handled
        );
        assert!(!engine.doc().nodes.get(&mid).unwrap().is_locked());

        // Subcase 3b: BringForward on Section + ToggleLock on Media.
        engine.selection = BTreeSet::from([sec_id.clone()]);
        let _ = engine.run_action(ActionId::BringForward, vp);
        engine.selection = BTreeSet::from([mid.clone()]);
        let _ = engine.run_action(ActionId::ToggleLock, vp);
        let menu_bf = engine.prepare_context_menu_at(Vec2::new(180.0, 180.0), false);
        assert_eq!(engine.selection, BTreeSet::from([mid]));
        assert_eq!(menu_bf[0].id, "arrange.toggle_lock");

        // Away from Media inside the empty Section selects the Section.
        let _ = engine.prepare_context_menu_at(Vec2::new(450.0, 350.0), false);
        assert_eq!(engine.selection, BTreeSet::from([sec_id]));
    }

    #[test]
    fn context_menu_locked_media_parented_to_section_still_selectable() {
        let mut engine = CanvasEngine::new(BoardId("ctx-sec-parent-media".to_owned()));
        let sec_id = insert_section_node(
            &mut engine,
            "sec-parent",
            Rect::new(50.0, 50.0, 500.0, 400.0),
            "a00050",
        );
        let child_mid = insert_media_with(
            &mut engine,
            "m-child",
            Rect::new(320.0, 120.0, 120.0, 120.0),
            "000001",
            true,
        );
        let mut child_node = engine.doc().nodes.get(&child_mid).unwrap().clone();
        child_node.parent = Some(sec_id);
        engine
            .dispatch(&Command::UpdateNodes {
                nodes: vec![child_node],
                agent_turn: None,
            })
            .unwrap();

        let menu_child = engine.prepare_context_menu_at(Vec2::new(360.0, 180.0), false);
        assert_eq!(engine.selection, BTreeSet::from([child_mid]));
        assert_eq!(menu_child[0].id, "arrange.toggle_lock");
    }

    #[test]
    fn context_menu_selected_section_and_multiselect_gap_prefer_locked_media() {
        let mut engine = CanvasEngine::new(BoardId("ctx-sel-box-media".to_owned()));
        let sec_id = insert_section_node(
            &mut engine,
            "sec-pop",
            Rect::new(50.0, 50.0, 500.0, 400.0),
            "a00010",
        );
        let card_in_sec = engine
            .create_card(Rect::new(80.0, 80.0, 120.0, 80.0), "Child")
            .unwrap();
        let mut reparented = engine.doc().nodes.get(&card_in_sec).unwrap().clone();
        reparented.parent = Some(sec_id.clone());
        engine
            .dispatch(&Command::UpdateNodes {
                nodes: vec![reparented],
                agent_turn: None,
            })
            .unwrap();

        let locked_in_sec = insert_media_with(
            &mut engine,
            "m-in-sel-sec",
            Rect::new(260.0, 180.0, 140.0, 120.0),
            "a00005",
            true,
        );

        // Select the non-empty Section so its interior is inside `selection_world_box`.
        engine.selection = BTreeSet::from([sec_id]);
        let menu = engine.prepare_context_menu_at(Vec2::new(320.0, 230.0), false);
        assert_eq!(engine.selection, BTreeSet::from([locked_in_sec]));
        assert_eq!(menu[0].id, "arrange.toggle_lock");
        assert_eq!(menu[0].fallback_title, "Unlock");

        // Multi-selection `{ c1, c2 }` with locked Media in the empty gap of their union AABB.
        let c1 = engine
            .create_card(Rect::new(700.0, 100.0, 100.0, 80.0), "C1")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(1000.0, 300.0, 100.0, 80.0), "C2")
            .unwrap();
        let locked_in_gap = insert_media_with(
            &mut engine,
            "m-in-gap",
            Rect::new(840.0, 180.0, 120.0, 100.0),
            "a00006",
            true,
        );
        engine.selection = BTreeSet::from([c1, c2]);
        let gap_menu = engine.prepare_context_menu_at(Vec2::new(890.0, 220.0), false);
        assert_eq!(engine.selection, BTreeSet::from([locked_in_gap]));
        assert_eq!(gap_menu[0].id, "arrange.toggle_lock");
    }

    #[test]
    fn context_menu_locked_media_overlapping_and_inside_group() {
        let mut engine = CanvasEngine::new(BoardId("ctx-group-media".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);

        // Case 5a: Group overlapping external locked Media.
        let c1 = engine
            .create_card(Rect::new(100.0, 100.0, 100.0, 80.0), "G1")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(320.0, 100.0, 100.0, 80.0), "G2")
            .unwrap();
        engine.selection = BTreeSet::from([c1, c2]);
        let _ = engine.run_action(ActionId::GroupSelection, vp);
        let group_a = engine.selection.iter().next().unwrap().clone();

        let ext_media = insert_media_with(
            &mut engine,
            "m-ext-grp",
            Rect::new(220.0, 90.0, 80.0, 100.0),
            "zzzzzz",
            true,
        );
        // Right-clicking Group child selects Group.
        let _ = engine.prepare_context_menu_at(Vec2::new(140.0, 140.0), false);
        assert_eq!(engine.selection, BTreeSet::from([group_a]));

        // Right-clicking exposed external Media selects Media directly & exposes Unlock.
        let ext_menu = engine.prepare_context_menu_at(Vec2::new(260.0, 140.0), false);
        assert_eq!(engine.selection, BTreeSet::from([ext_media]));
        assert_eq!(ext_menu[0].id, "arrange.toggle_lock");

        // Case 5b: Group containing unlocked Card + locked Media (`m.parent == Some(group_b)`).
        let c3 = engine
            .create_card(Rect::new(600.0, 100.0, 100.0, 80.0), "G3")
            .unwrap();
        let m_in_grp = insert_media_with(
            &mut engine,
            "m-in-grp",
            Rect::new(740.0, 100.0, 120.0, 80.0),
            "a00020",
            false,
        );
        engine.selection = BTreeSet::from([c3, m_in_grp.clone()]);
        let _ = engine.run_action(ActionId::GroupSelection, vp);
        let group_b = engine.selection.iter().next().unwrap().clone();

        // Lock m_in_grp directly via UpdateNodes.
        let mut locked_child = engine.doc().nodes.get(&m_in_grp).unwrap().clone();
        locked_child.kind = NodeKind::Media {
            source: canvas_schema::MediaSource::Image {
                blob: canvas_schema::BlobHash("b".repeat(64)),
                mime: "image/png".to_owned(),
            },
            is_locked: true,
        };
        engine
            .dispatch(&Command::UpdateNodes {
                nodes: vec![locked_child],
                agent_turn: None,
            })
            .unwrap();

        // Right-clicking unlocked Card selects Group.
        let _ = engine.prepare_context_menu_at(Vec2::new(640.0, 140.0), false);
        assert_eq!(engine.selection, BTreeSet::from([group_b]));

        // Right-clicking locked Media child selects Media directly & exposes Unlock.
        let in_grp_menu = engine.prepare_context_menu_at(Vec2::new(790.0, 140.0), false);
        assert_eq!(engine.selection, BTreeSet::from([m_in_grp]));
        assert_eq!(in_grp_menu[0].id, "arrange.toggle_lock");
    }

    #[test]
    fn context_menu_multiselect_empty_gap_preserves_selection() {
        let mut engine = CanvasEngine::new(BoardId("ctx-gap-preserve".to_owned()));
        let c1 = engine
            .create_card(Rect::new(100.0, 100.0, 100.0, 80.0), "One")
            .unwrap();
        let c2 = engine
            .create_card(Rect::new(340.0, 240.0, 100.0, 80.0), "Two")
            .unwrap();
        engine.selection = BTreeSet::from([c1.clone(), c2.clone()]);

        let menu = engine.prepare_context_menu_at(Vec2::new(260.0, 200.0), false);
        assert_eq!(engine.selection, BTreeSet::from([c1, c2]));
        assert!(menu.iter().any(|a| a.id == "arrange.group"));
        assert!(menu.iter().any(|a| a.id == "edit.duplicate_selection"));
        assert!(menu.iter().any(|a| a.id == "edit.delete_selection"));
    }

    #[test]
    fn camera_zoom_center_guards_non_finite_and_extreme_viewport() {
        let mut engine = CanvasEngine::new(BoardId("cam-guard".to_owned()));
        for bad_vp in [
            Vec2::new(f64::NAN, 800.0),
            Vec2::new(f64::INFINITY, -10.0),
            Vec2::new(-10.0, 600.0),
            Vec2::new(f64::MAX, f64::MAX),
        ] {
            let _ = engine.run_action(ActionId::ZoomIn, bad_vp);
            assert!(engine.camera.origin.is_finite());
            assert!(engine.camera.zoom.is_finite() && engine.camera.zoom > 0.0);
            let _ = engine.run_action(ActionId::ZoomOut, bad_vp);
            assert!(engine.camera.origin.is_finite());
            assert!(engine.camera.zoom.is_finite() && engine.camera.zoom > 0.0);
        }
    }

    #[test]
    fn camera_pan_and_zoom_guard_overflow_at_min_zoom() {
        let mut engine = CanvasEngine::new(BoardId("cam-overflow-guard".to_owned()));
        for _ in 0..30 {
            let _ = engine.run_action(ActionId::ZoomOut, Vec2::new(1280.0, 800.0));
        }
        assert!((engine.camera.zoom - Camera::MIN_ZOOM).abs() < 1e-9);

        engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(1e308, 1e308),
        });
        assert!(engine.camera.origin.is_finite());

        engine.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(1e308, 1e308),
            factor: 1.25,
        });
        assert!(engine.camera.origin.is_finite());
        assert!(engine.camera.zoom.is_finite() && engine.camera.zoom > 0.0);

        let inspected_json =
            serde_json::to_string(&engine.inspect_viewport_with(Vec2::new(1280.0, 800.0), 1.0))
                .unwrap();
        let inspected: serde_json::Value = serde_json::from_str(&inspected_json).unwrap();
        assert!(inspected["camera"]["x"].is_f64());
        assert!(inspected["camera"]["y"].is_f64());
        assert!(inspected["camera"]["zoom"].is_f64());
    }

    #[test]
    fn selection_style_and_visible_projections_guard_non_finite_and_overflow() {
        let mut engine = CanvasEngine::new(BoardId("style-vp-guard".to_owned()));
        let card = engine
            .create_card(Rect::new(40.0, 40.0, 140.0, 90.0), "Hi")
            .unwrap();
        engine.selection = BTreeSet::from([card]);
        engine.adjust_selection_font_size(f64::NAN);
        engine.set_selection_ink_color(Oklch::new(f32::NAN, f32::INFINITY, 0.0, 1.0));
        engine.set_selection_section_fill(Oklch::new(0.5, f32::INFINITY, 0.0, 0.16));
        engine.set_selection_connector_color(Oklch::new(0.5, 0.1, f32::NAN, 1.0));
        engine.adjust_selection_ink_width(f32::NAN);
        engine.adjust_selection_connector_width(f32::INFINITY);

        assert!(
            engine
                .visible_rendered_cards(Vec2::new(f64::INFINITY, -5.0))
                .is_empty()
        );
        assert!(
            engine
                .visible_sections(Vec2::new(f64::NAN, f64::INFINITY))
                .is_empty()
        );
        assert!(
            engine
                .visible_connectors(Vec2::new(-10.0, f64::INFINITY))
                .is_empty()
        );
        assert!(
            engine
                .visible_widgets(Vec2::new(f64::INFINITY, f64::NAN))
                .is_empty()
        );

        let frame = engine.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
        assert!(frame.rect_floats.iter().all(|v| v.is_finite()));
        assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn regression_extreme_oklch_chroma_and_hue_produce_finite_gpu_buffers() {
        let mut engine = CanvasEngine::new(BoardId("reg-oklch".to_owned()));
        let idx = engine.prefs.add_color(Oklch::new(-10.0, 1e30, 1e38, 1.0));
        let active = engine.prefs.active_color();
        assert_eq!(idx, engine.prefs.active_color_index);
        assert!(active.l >= 0.0 && active.l <= 1.0);
        assert!(active.c >= 0.0 && active.c <= 1.0);
        assert!(active.h >= 0.0 && active.h <= 360.0);
        let rgb = active.to_linear_srgb();
        assert!(rgb.r.is_finite() && rgb.g.is_finite() && rgb.b.is_finite() && rgb.a.is_finite());

        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(StylusSample {
            screen: Vec2::new(100.0, 100.0),
            timestamp_ms: 1,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }));
        engine.handle_input(&InputEvent::PointerMove(vec![StylusSample {
            screen: Vec2::new(180.0, 160.0),
            timestamp_ms: 2,
            pressure: 0.6,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }]));
        engine.handle_input(&InputEvent::PointerUp(StylusSample {
            screen: Vec2::new(220.0, 190.0),
            timestamp_ms: 3,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }));

        let ink_id = engine
            .doc()
            .nodes
            .keys()
            .next()
            .expect("ink stroke created")
            .clone();
        engine.selection = BTreeSet::from([ink_id]);
        engine.set_selection_ink_color(Oklch::new(0.5, 1e30, 1e38, 1.0));

        // Also verify wet DrawingInk with extreme active color produces finite ink_floats.
        engine.handle_input(&InputEvent::PointerDown(StylusSample {
            screen: Vec2::new(20.0, 20.0),
            timestamp_ms: 10,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }));
        let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
        assert!(!frame.ink_floats.is_empty());
        assert!(frame.ink_floats.iter().all(|v| v.is_finite()));
        assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn regression_drawing_ink_with_max_viewport_emits_finite_draw_ops() {
        let mut engine = CanvasEngine::new(BoardId("reg-wet-max-vp".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(StylusSample {
            screen: Vec2::new(50.0, 50.0),
            timestamp_ms: 1,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }));
        assert!(matches!(engine.tool, ToolState::DrawingInk(_)));

        let frame = engine.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
        assert!(!frame.draw_ops.is_empty());
        assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
        assert!(frame.ink_floats.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn regression_ink_at_half_zoom_with_extreme_screen_coords_keeps_ink_floats_finite() {
        let mut engine = CanvasEngine::new(BoardId("reg-ink-zoom".to_owned()));
        engine.camera.zoom = 0.5;
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(StylusSample {
            screen: Vec2::new(1e308, 1e308),
            timestamp_ms: 1,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }));
        let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
        assert!(frame.ink_floats.iter().all(|v| v.is_finite()));
        assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
    }

    fn assert_selection_json_finite(inspected: &serde_json::Value) {
        assert!(inspected["camera"]["x"].is_f64());
        assert!(inspected["camera"]["y"].is_f64());
        assert!(inspected["camera"]["zoom"].is_f64());
        assert!(inspected["selection"]["box"]["left"].is_f64());
        assert!(inspected["selection"]["box"]["top"].is_f64());
        let handles = inspected["selection"]["handles"]
            .as_array()
            .expect("selection handles");
        assert_eq!(handles.len(), 4);
        for h in handles {
            assert!(h["x"].is_f64());
            assert!(h["y"].is_f64());
        }
    }

    #[test]
    fn regression_extreme_zoom_in_and_pan_keep_inspect_and_rect_floats_finite() {
        let mut engine = CanvasEngine::new(BoardId("reg-cam-bounds".to_owned()));
        let card = engine
            .create_card(Rect::new(0.0, 0.0, 200.0, 120.0), "Origin Card")
            .unwrap();
        engine.selection = BTreeSet::from([card]);

        for _ in 0..5 {
            let _ = engine.run_action(ActionId::ZoomIn, Vec2::new(f64::MAX, f64::MAX));
        }
        assert!(engine.camera.origin.x.abs() <= MAX_CAMERA_ORIGIN);
        assert!(engine.camera.origin.y.abs() <= MAX_CAMERA_ORIGIN);

        let inspected =
            serde_json::to_value(engine.inspect_viewport_with(Vec2::new(1280.0, 800.0), 1.0))
                .unwrap();
        assert_selection_json_finite(&inspected);

        engine.handle_input(&InputEvent::Pan {
            delta: Vec2::new(1e307, 0.0),
        });
        assert!(engine.camera.origin.x.abs() <= MAX_CAMERA_ORIGIN);
        let frame = engine.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
        assert!(!frame.rect_floats.is_empty());
        assert!(frame.rect_floats.iter().all(|v| v.is_finite()));
        assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn alloc_foreground_z_order_preserves_media_background_and_beats_brought_forward_nodes() {
        let mut engine = CanvasEngine::new(BoardId("z-alloc".to_owned()));
        let bg_id = NodeId("bg-media".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: bg_id,
                    parent: None,
                    bounds: Rect::new(40.0, 40.0, 200.0, 200.0),
                    rotation_rad: 0.0,
                    z_order: "a000000z1764490123456000000".to_owned(),
                    kind: NodeKind::Media {
                        source: canvas_schema::MediaSource::Image {
                            blob: canvas_schema::BlobHash("a".repeat(64)),
                            mime: "image/png".to_owned(),
                        },
                        is_locked: false,
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .unwrap();

        let fg_z = engine.alloc_foreground_z_order();
        assert_eq!(fg_z, "a000001");
        assert!(fg_z.as_str() > "a000000z1764490123456000000");

        let high_id = NodeId("high-media".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: high_id,
                    parent: None,
                    bounds: Rect::new(80.0, 80.0, 200.0, 200.0),
                    rotation_rad: 0.0,
                    z_order: "z1z000001".to_owned(),
                    kind: NodeKind::Media {
                        source: canvas_schema::MediaSource::Image {
                            blob: canvas_schema::BlobHash("b".repeat(64)),
                            mime: "image/png".to_owned(),
                        },
                        is_locked: false,
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .unwrap();

        let above_high = engine.alloc_foreground_z_order();
        assert!(
            above_high.as_str() > "z1z000001",
            "expected {above_high} > z1z000001"
        );
    }

    #[test]
    fn drawing_ink_after_bring_forward_emits_ink_after_image_in_draw_ops() {
        let mut engine = CanvasEngine::new(BoardId("z-ink-after-bring-forward".to_owned()));
        let vp = Vec2::new(1280.0, 800.0);
        let img_id = NodeId("z-img".to_owned());
        engine
            .dispatch(&Command::CreateNode {
                node: Node {
                    id: img_id.clone(),
                    parent: None,
                    bounds: Rect::new(140.0, 150.0, 240.0, 180.0),
                    rotation_rad: 0.0,
                    z_order: "z1".to_owned(),
                    kind: NodeKind::Media {
                        source: canvas_schema::MediaSource::Image {
                            blob: canvas_schema::BlobHash("c".repeat(64)),
                            mime: "image/png".to_owned(),
                        },
                        is_locked: false,
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            })
            .unwrap();

        engine.selection = BTreeSet::from([img_id.clone()]);
        assert_eq!(
            engine.run_action(ActionId::BringForward, vp),
            ActionEffect::Handled
        );
        let brought_z = engine.doc().nodes.get(&img_id).unwrap().z_order.clone();
        assert!(brought_z.starts_with("z1z"));

        engine.selection.clear();
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(170.0, 190.0, 10)));
        engine.handle_input(&InputEvent::PointerMove(vec![sample(240.0, 210.0, 20)]));
        engine.handle_input(&InputEvent::PointerUp(sample(300.0, 230.0, 30)));

        let frame = engine.prepare_frame(vp);
        let ops: Vec<(f32, usize)> = frame
            .draw_ops
            .chunks_exact(frame::DRAW_OP_FLOATS)
            .enumerate()
            .map(|(idx, c)| (c[0], idx))
            .collect();
        let img_idx = ops
            .iter()
            .find(|(kind, _)| (*kind - frame::DRAW_OP_IMAGE).abs() < 0.5)
            .map(|(_, idx)| *idx)
            .expect("DRAW_OP_IMAGE op");
        let ink_idx = ops
            .iter()
            .rfind(|(kind, _)| (*kind - frame::DRAW_OP_INK).abs() < 0.5)
            .map(|(_, idx)| *idx)
            .expect("DRAW_OP_INK op");
        assert!(
            ink_idx > img_idx,
            "expected ink op ({ink_idx}) after image op ({img_idx}), ops={ops:?}"
        );
    }
}
