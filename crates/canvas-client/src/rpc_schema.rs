//! Tagged serde request schema for cold stateful `CanvasClientCore::call_json` RPC calls.

use canvas_engine::{InkOcrResult, InvocationSource, ToolMode};
use canvas_math::{Oklch, Vec2};
use canvas_schema::{
    CardShape, ClientKind, ConnectorCap, ConnectorRouting, EraserMode, LinkUnfurlSize, MediaFrame,
    NodeId, TextAlign, TextFont, TextSizing,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum EnumOrFallback<T> {
    Known(T),
    Other(String),
}

impl<T: Default> EnumOrFallback<T> {
    pub(crate) fn into_or_default(self) -> T {
        match self {
            Self::Known(v) => v,
            Self::Other(_) => T::default(),
        }
    }
}

impl EnumOrFallback<ClientKind> {
    pub(crate) fn resolve(self) -> ClientKind {
        match self {
            Self::Known(k) => k,
            Self::Other(s) => ClientKind::parse(&s),
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum ModeOrCode<T> {
    Known(T),
    Code(u8),
    Other(String),
}

impl<T> ModeOrCode<T> {
    pub(crate) fn resolve(self, from_u8: fn(u8) -> T, fallback: fn(&str) -> T) -> T {
        match self {
            Self::Known(v) => v,
            Self::Code(u) => from_u8(u),
            Self::Other(s) => fallback(&s),
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct OklchArgs {
    pub(crate) l: Option<f32>,
    pub(crate) c: Option<f32>,
    pub(crate) h: Option<f32>,
}

impl OklchArgs {
    pub(crate) fn sanitize(self, a: f32) -> Option<Oklch> {
        crate::sanitize_oklch(
            self.l.unwrap_or(f32::NAN),
            self.c.unwrap_or(f32::NAN),
            self.h.unwrap_or(f32::NAN),
            a,
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct ViewportArgs {
    pub(crate) viewport_w: Option<f64>,
    pub(crate) viewport_h: Option<f64>,
}

impl ViewportArgs {
    pub(crate) fn vec2(self) -> Vec2 {
        Vec2::new(
            self.viewport_w.unwrap_or(f64::NAN),
            self.viewport_h.unwrap_or(f64::NAN),
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct ScreenPosArgs {
    pub(crate) screen_x: Option<f64>,
    pub(crate) screen_y: Option<f64>,
}

impl ScreenPosArgs {
    pub(crate) fn vec2(self) -> Vec2 {
        Vec2::new(
            self.screen_x.unwrap_or(f64::NAN),
            self.screen_y.unwrap_or(f64::NAN),
        )
    }
}

#[derive(Deserialize)]
pub(crate) struct OcrItemPayload {
    node_id: String,
    ocr_text: String,
    #[serde(default)]
    confidence: Option<f32>,
    #[serde(default)]
    lang: Option<String>,
    #[serde(default)]
    updated_at_ms: Option<i64>,
}

impl OcrItemPayload {
    pub(crate) fn into_entry(self) -> Option<(NodeId, InkOcrResult)> {
        if self.node_id.is_empty() {
            return None;
        }
        Some((
            NodeId(self.node_id),
            InkOcrResult {
                ocr_text: self.ocr_text,
                confidence: self.confidence.unwrap_or(1.0),
                lang: self.lang,
                updated_at_ms: self.updated_at_ms.unwrap_or(0),
            },
        ))
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum ClientCall {
    SetToolMode {
        mode: ModeOrCode<ToolMode>,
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
    SelectHighlighterPreset {
        index: u8,
    },
    SetHighlighterPresetWidth {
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
        mode: ModeOrCode<EraserMode>,
    },
    SelectColor {
        index: usize,
    },
    AddColorOklch(OklchArgs),
    ApplyToolPrefs {
        prefs_json: String,
    },
    ToolPrefs,
    ResetCamera,
    SetCamera {
        origin_x: Option<f64>,
        origin_y: Option<f64>,
        zoom: Option<f64>,
    },
    FitToContent {
        #[serde(flatten)]
        vp: ViewportArgs,
    },
    FitToSelection {
        #[serde(flatten)]
        vp: ViewportArgs,
    },
    SetReadOnly {
        read_only: bool,
    },
    IsReadOnly,
    CreateCardCentered {
        #[serde(flatten)]
        vp: ViewportArgs,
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
        #[serde(flatten)]
        vp: ViewportArgs,
    },
    RunActionWithSource {
        action_id: String,
        source: ModeOrCode<InvocationSource>,
        #[serde(flatten)]
        vp: ViewportArgs,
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
    HitTestSelectionHandle(ScreenPosArgs),
    ResolveDoubleClickAt(ScreenPosArgs),
    SetClientIdentity {
        client_id: String,
        display_name: String,
        client_kind: EnumOrFallback<ClientKind>,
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
        font: EnumOrFallback<TextFont>,
    },
    SetSelectionAlign {
        align: EnumOrFallback<TextAlign>,
    },
    SetSelectionVerticalAlign {
        vertical_align: EnumOrFallback<canvas_schema::TextVerticalAlign>,
    },
    SetSelectedTextSizing {
        sizing: EnumOrFallback<TextSizing>,
    },
    SetSelectedTextSize {
        size_px: Option<f64>,
    },
    AdjustSelectionFontSize {
        delta_px: Option<f64>,
    },
    SetSelectionInkColor(OklchArgs),
    AdjustSelectionInkWidth {
        delta: Option<f32>,
    },
    VisibleSections(ViewportArgs),
    SetSectionTitle {
        node_id: String,
        title: String,
    },
    SetEditingSection {
        node_id: Option<String>,
    },
    SetSelectionSectionFill(OklchArgs),
    SetSelectionSectionHidden {
        is_hidden: bool,
    },
    SetSectionHidden {
        node_id: String,
        is_hidden: bool,
    },
    SetSelectionCardFill {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
        a: Option<f32>,
    },
    SetSelectionCardShape {
        shape: EnumOrFallback<CardShape>,
    },
    SetSelectionCardStroke {
        l: Option<f32>,
        c: Option<f32>,
        h: Option<f32>,
        a: Option<f32>,
        width: Option<f32>,
    },
    SetSelectionConnectorColor(OklchArgs),
    AdjustSelectionConnectorWidth {
        delta: Option<f32>,
    },
    SetSelectionConnectorCaps {
        start_cap: EnumOrFallback<ConnectorCap>,
        end_cap: EnumOrFallback<ConnectorCap>,
    },
    SetSelectionConnectorRouting {
        routing: EnumOrFallback<ConnectorRouting>,
    },
    SetSelectionMediaFrame {
        frame: EnumOrFallback<MediaFrame>,
    },
    SetSelectionLinkUnfurlSize {
        size: EnumOrFallback<LinkUnfurlSize>,
    },
    SetSelectionMediaCrop {
        x: Option<f64>,
        y: Option<f64>,
        width: Option<f64>,
        height: Option<f64>,
    },
    ResetSelectionMediaCrop,
    SetMediaCropping {
        active: bool,
    },
    VisibleConnectors(ViewportArgs),
    SetConnectorLabel {
        node_id: String,
        label: String,
    },
    SetEditingConnector {
        node_id: Option<String>,
    },
    PrepareContextMenuAt {
        #[serde(flatten)]
        pos: ScreenPosArgs,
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
    VisibleWidgets(ViewportArgs),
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
    RegisterFavicon {
        host: String,
        sha256: String,
        mime: String,
    },
    HitTestLinkAt(ScreenPosArgs),
    VisibleLinkHosts(ViewportArgs),
    CreateLinkUnfurl {
        url: String,
        #[serde(default)]
        screen_x: Option<f64>,
        #[serde(default)]
        screen_y: Option<f64>,
        #[serde(flatten)]
        meta: crate::rpc_helpers::LinkUnfurlMetaArgs,
    },
    UpdateLinkUnfurl {
        node_id: String,
        #[serde(flatten)]
        meta: crate::rpc_helpers::LinkUnfurlMetaArgs,
    },
}
