//! Tagged serde request schema for cold stateful `CanvasClientCore::call_json` RPC calls.

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum ModeArg {
    Str(String),
    Code(u8),
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum ClientCall {
    SetToolMode {
        mode: ModeArg,
    },
    ToolMode,
    SetPrimaryInputCoarse {
        coarse: bool,
    },
    ToggleEraser,
    TogglePreviousTool,
    SelectPenPreset {
        index: u8,
    },
    SetPenPresetWidth {
        index: u8,
        width: Option<f32>,
    },
    SelectEraserPreset {
        index: u8,
    },
    SetEraserPresetRadius {
        index: u8,
        radius: Option<f32>,
    },
    SetEraserMode {
        mode: ModeArg,
    },
    SelectColor {
        index: usize,
    },
    AddColorOklch {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
    },
    ApplyToolPrefs {
        prefs_json: String,
    },
    ToolPrefs,
    ResetCamera,
    SetReadOnly {
        read_only: bool,
    },
    IsReadOnly,
    CreateCardCentered {
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
        #[serde(default)]
        label: String,
    },
    Undo,
    Redo,
    CanUndo,
    CanRedo,
    NodeCount,
    Dispatch {
        command_json: String,
    },
    SearchActions {
        query: String,
        is_apple: bool,
    },
    RunAction {
        action_id: String,
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    RunActionWithSource {
        action_id: String,
        source: ModeArg,
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    HandleKeyDown {
        key: String,
        code: String,
        mods: u8,
        now_ms: Option<f64>,
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    HandleKeyUp {
        code: String,
        now_ms: Option<f64>,
    },
    HitTestSelectionHandle {
        screen_x: Option<f64>,
        screen_y: Option<f64>,
    },
    ResolveDoubleClickAt {
        screen_x: Option<f64>,
        screen_y: Option<f64>,
    },
    SetClientIdentity {
        client_id: String,
        display_name: String,
        client_kind: String,
    },
    SyncConnected,
    SyncDisconnected,
    DrainSyncOutbox,
    ReceiveSyncMsg {
        msg_json: String,
    },
    RemotePeersScreen,
    EndEditing,
    ActiveEditSession,
    ApplyTextSplice {
        node_id: String,
        utf16_start: usize,
        utf16_delete_len: usize,
        insert_text: String,
        next_caret: usize,
    },
    LayoutMath {
        latex: String,
        display_mode: bool,
    },
    SelectionOverlay,
    SetSelectionFont {
        font: String,
    },
    SetSelectionAlign {
        align: String,
    },
    SetSelectedTextSizing {
        sizing: String,
    },
    SetSelectedTextSize {
        size_px: Option<f64>,
    },
    AdjustSelectionFontSize {
        delta_px: Option<f64>,
    },
    SetSelectionInkColor {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
    },
    AdjustSelectionInkWidth {
        delta: Option<f32>,
    },
    VisibleSections {
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    SetSectionTitle {
        node_id: String,
        title: String,
    },
    SetEditingSection {
        node_id: Option<String>,
    },
    SetSelectionSectionFill {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
    },
    SetSelectionConnectorColor {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
    },
    AdjustSelectionConnectorWidth {
        delta: Option<f32>,
    },
    SetSelectionConnectorCaps {
        start_cap: String,
        end_cap: String,
    },
    VisibleConnectors {
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    SetConnectorLabel {
        node_id: String,
        label: String,
    },
    SetEditingConnector {
        node_id: Option<String>,
    },
    PrepareContextMenuAt {
        screen_x: Option<f64>,
        screen_y: Option<f64>,
        is_apple: bool,
    },
    SetHtmlInCanvasEnabled {
        enabled: bool,
    },
    SetMediaAssetStatus {
        sha256: String,
        page_index: Option<u32>,
        status: String,
    },
    ImageAssets,
    ImageAssetDataUrl {
        texture_id: u32,
    },
    InspectViewport,
    SemanticTree,
    ExportFlightTrace,
    VisibleWidgets {
        viewport_w: Option<f64>,
        viewport_h: Option<f64>,
    },
    WidgetHtml {
        node_id: String,
    },
    ActiveWidgetSession,
    BeginWidgetInteraction {
        node_id: String,
    },
    BeginWidgetInteractionAt {
        world_x: Option<f64>,
        world_y: Option<f64>,
    },
    EndWidgetInteraction,
    SetWidgetPaused {
        node_id: String,
        paused: bool,
    },
    ToggleWidgetPaused {
        node_id: String,
    },
    SetWidgetTitle {
        node_id: String,
        title: String,
    },
    SetEditingWidget {
        node_id: Option<String>,
    },
    CreateWidget {
        spec_json: String,
    },
    CreateMedia {
        spec_json: String,
    },
    ResizeNode {
        node_id: String,
        width: Option<f64>,
        height: Option<f64>,
    },
    UpdateWidgetState {
        node_id: String,
        state_json: String,
        summary: Option<String>,
    },
    UpdateWidgetRuntime {
        node_id: String,
        snapshot_data_url: Option<String>,
        error_message: Option<String>,
    },
    PendingOcrCount,
    PendingOcrStrokesLimited {
        max_strokes: usize,
    },
    ApplyInkOcr {
        payload_json: String,
    },
    ApplyInkOcrBatch {
        payload_json: String,
    },
}
