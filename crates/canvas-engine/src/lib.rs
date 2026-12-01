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
mod engine_reconcile;
#[cfg(test)]
mod engine_tests;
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

/// Host rendering capabilities negotiated at runtime.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct HostRenderCaps {
    html_in_canvas: bool,
    live_widgets_in_canvas: bool,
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
    host_caps: HostRenderCaps,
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
            host_caps: HostRenderCaps::default(),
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

    /// Enable or disable host HTML-in-Canvas GPU compositing for resting `Widget` nodes.
    pub fn set_html_in_canvas_enabled(&mut self, enabled: bool) {
        self.host_caps.html_in_canvas = enabled;
    }

    #[must_use]
    pub const fn html_in_canvas_enabled(&self) -> bool {
        self.host_caps.html_in_canvas
    }

    /// Enable or disable in-canvas GPU compositing for live interactive `Widget` nodes (e.g. Electron offscreen WebContents).
    pub fn set_live_widgets_in_canvas(&mut self, enabled: bool) {
        self.host_caps.live_widgets_in_canvas = enabled;
    }

    #[must_use]
    pub const fn live_widgets_in_canvas(&self) -> bool {
        self.host_caps.live_widgets_in_canvas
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
            html_in_canvas_enabled: self.host_caps.html_in_canvas,
            live_widgets_in_canvas: self.host_caps.live_widgets_in_canvas,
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
