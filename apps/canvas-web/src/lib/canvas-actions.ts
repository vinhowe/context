import type { OklchColor } from "#lib/color";
import { type InvocationSource, showCanvasToast } from "#lib/canvas-toast-state";
import type { RawKeyEvent } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { SyncStatus } from "#lib/sync";
import {
  type CanvasBridge,
  canvasCallRaw,
  canvasCallVoid,
  type CardShape,
  type ConnectorCap,
  type ConnectorRouting,
  type EraserMode,
  type LinkUnfurlSize,
  type MediaFrame,
  type TextAlign,
  type TextFont,
  type TextSizing,
  type TextVerticalAlign,
  type ToolPrefsSnapshot,
} from "#lib/wasm/bridge";

export interface CanvasHudState {
  zoomPercent: number;
  nodeCount: number;
  contentOffscreen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  syncStatus: SyncStatus;
  syncPending: number;
}

export const DEFAULT_HUD_STATE: CanvasHudState = {
  zoomPercent: 100,
  nodeCount: 0,
  contentOffscreen: false,
  canUndo: false,
  canRedo: false,
  syncStatus: "idle",
  syncPending: 0,
};

function downloadFlightTrace(bridge: CanvasBridge): void {
  const json = canvasCallRaw(bridge.canvas, "export_flight_trace");
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `flight-trace-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface CanvasActionHost {
  readonly bridge: CanvasBridge | null;
  readonly canvasEl: HTMLCanvasElement | undefined;
  readonly toolPrefs: ToolPrefsSnapshot;
  spacePanning: boolean;
  readonly togglePalette: () => void;
  readonly toggleUi: () => void;
  readonly editSelectedConnectorLabel: () => void;
  readonly syncUiSlice: () => void;
  readonly markDirty: () => void;
}

function applyBridgeEffect(
  effect: string | null | undefined,
  bridge: CanvasBridge,
  host: CanvasActionHost,
  markDirtyOnConnectorEdit: boolean,
): boolean {
  if (effect === "open_palette") {
    host.togglePalette();
    return true;
  }
  if (effect === "toggle_ui") {
    host.toggleUi();
    return true;
  }
  if (effect === "export_trace") {
    downloadFlightTrace(bridge);
    return true;
  }
  if (effect === "edit_connector_label") {
    host.syncUiSlice();
    host.editSelectedConnectorLabel();
    if (markDirtyOnConnectorEdit) host.markDirty();
    return true;
  }
  return false;
}

/** Route normalized key-down / key-up events through Rust's unified keymap. */
export function createKeyHandlers(host: CanvasActionHost): {
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
} {
  return {
    onKeyDown: (ev) => {
      const bridge = host.bridge;
      if (!bridge) return false;
      const out = bridge.handleKeyDown(ev);
      if (out.toast) showCanvasToast(out.toast);
      if (applyBridgeEffect(out.effect, bridge, host, false)) return true;
      if (out.space_pan !== null) {
        host.spacePanning = out.space_pan;
        host.syncUiSlice();
        host.markDirty();
        return true;
      }
      if (out.handled) {
        host.syncUiSlice();
        if (out.prefs_changed) saveUserPrefs(bridge.readToolPrefs());
        host.markDirty();
      }
      return out.handled || Boolean(out.toast);
    },
    onKeyUp: (code, nowMs) => {
      const bridge = host.bridge;
      if (!bridge) return;
      const out = bridge.handleKeyUp(code, nowMs);
      if (out.space_pan !== null) {
        host.spacePanning = out.space_pan;
        host.syncUiSlice();
        host.markDirty();
      } else if (out.handled) {
        host.syncUiSlice();
        host.markDirty();
      }
    },
  };
}

/** Execute a registered Rust action with its invocation source and persist updated tool preferences. */
export function executeCanvasAction(
  actionId: string,
  host: CanvasActionHost,
  source: InvocationSource = "toolbar",
): void {
  const { bridge, canvasEl } = host;
  if (!bridge || !canvasEl) return;
  const outcome = bridge.runActionWithSource(actionId, source, canvasEl.clientWidth, canvasEl.clientHeight);
  if (outcome.toast) showCanvasToast(outcome.toast);
  if (applyBridgeEffect(outcome.effect, bridge, host, true)) return;
  host.syncUiSlice();
  if (outcome.prefs_changed) saveUserPrefs(host.toolPrefs);
  host.markDirty();
}

/** Bind tool-preference mutations through a single persistence & redraw callback. */
export function createPrefsActions(update: (fn: (c: CanvasBridge["canvas"]) => void) => void) {
  return {
    selectPenPreset: (index: number) => update((c) => canvasCallVoid(c, "select_pen_preset", { index })),
    setPenPresetWidth: (index: number, width: number) =>
      update((c) => canvasCallVoid(c, "set_pen_preset_width", { index, width })),
    selectHighlighterPreset: (index: number) =>
      update((c) => canvasCallVoid(c, "select_highlighter_preset", { index })),
    setHighlighterPresetWidth: (index: number, width: number) =>
      update((c) => canvasCallVoid(c, "set_highlighter_preset_width", { index, width })),
    selectEraserPreset: (index: number) => update((c) => canvasCallVoid(c, "select_eraser_preset", { index })),
    setEraserPresetRadius: (index: number, radius: number) =>
      update((c) => canvasCallVoid(c, "set_eraser_preset_radius", { index, radius })),
    setEraserMode: (mode: EraserMode) => update((c) => canvasCallVoid(c, "set_eraser_mode", { mode })),
    selectColor: (index: number) => update((c) => canvasCallVoid(c, "select_color", { index })),
    addColorOklch: (l: number, ch: number, h: number) =>
      update((c) => canvasCallVoid(c, "add_color_oklch", { l, c: ch, h })),
  };
}

export type PrefsActions = ReturnType<typeof createPrefsActions>;

/** Bind selection typography & ink-style mutations through a single sync & redraw callback. */
export function createSelectionStyleActions(mutate: (fn: (c: CanvasBridge["canvas"]) => void) => void) {
  return {
    setFont: (font: TextFont) => mutate((c) => canvasCallVoid(c, "set_selection_font", { font })),
    setAlign: (align: TextAlign) => mutate((c) => canvasCallVoid(c, "set_selection_align", { align })),
    setVerticalAlign: (verticalAlign: TextVerticalAlign) =>
      mutate((c) => canvasCallVoid(c, "set_selection_vertical_align", { vertical_align: verticalAlign })),
    setTextSizing: (sizing: TextSizing) => mutate((c) => canvasCallVoid(c, "set_selected_text_sizing", { sizing })),
    setTextSize: (sizePx: number) => mutate((c) => canvasCallVoid(c, "set_selected_text_size", { size_px: sizePx })),
    adjustSize: (deltaPx: number) =>
      mutate((c) => canvasCallVoid(c, "adjust_selection_font_size", { delta_px: deltaPx })),
    setInkColor: (l: number, ch: number, h: number) =>
      mutate((c) => canvasCallVoid(c, "set_selection_ink_color", { l, c: ch, h })),
    adjustInkWidth: (delta: number) => mutate((c) => canvasCallVoid(c, "adjust_selection_ink_width", { delta })),
    setSectionTitle: (nodeId: string, title: string) =>
      mutate((c) => canvasCallVoid(c, "set_section_title", { node_id: nodeId, title })),
    setSectionFill: (l: number, ch: number, h: number) =>
      mutate((c) => canvasCallVoid(c, "set_selection_section_fill", { l, c: ch, h })),
    setSectionHidden: (isHidden: boolean) =>
      mutate((c) => canvasCallVoid(c, "set_selection_section_hidden", { is_hidden: isHidden })),
    setCardFill: (color: OklchColor) =>
      mutate((c) => canvasCallVoid(c, "set_selection_card_fill", { l: color.l, c: color.c, h: color.h, a: color.a })),
    setCardShape: (shape: CardShape) => mutate((c) => canvasCallVoid(c, "set_selection_card_shape", { shape })),
    setCardStroke: (color: OklchColor | null, width: number) =>
      mutate((c) =>
        canvasCallVoid(
          c,
          "set_selection_card_stroke",
          color ? { l: color.l, c: color.c, h: color.h, a: color.a, width } : { l: 0, c: 0, h: 0, a: 0, width: 0 },
        ),
      ),
    setConnectorColor: (l: number, ch: number, h: number) =>
      mutate((c) => canvasCallVoid(c, "set_selection_connector_color", { l, c: ch, h })),
    adjustConnectorWidth: (delta: number) =>
      mutate((c) => canvasCallVoid(c, "adjust_selection_connector_width", { delta })),
    setConnectorCaps: (startCap: ConnectorCap, endCap: ConnectorCap) =>
      mutate((c) => canvasCallVoid(c, "set_selection_connector_caps", { start_cap: startCap, end_cap: endCap })),
    setConnectorRouting: (routing: ConnectorRouting) =>
      mutate((c) => canvasCallVoid(c, "set_selection_connector_routing", { routing })),
    setConnectorLabel: (nodeId: string, label: string) =>
      mutate((c) => canvasCallVoid(c, "set_connector_label", { node_id: nodeId, label })),
    setMediaFrame: (frame: MediaFrame) => mutate((c) => canvasCallVoid(c, "set_selection_media_frame", { frame })),
    setMediaCropping: (active: boolean) => mutate((c) => canvasCallVoid(c, "set_media_cropping", { active })),
    resetMediaCrop: () => mutate((c) => canvasCallVoid(c, "reset_selection_media_crop")),
    setLinkUnfurlSize: (size: LinkUnfurlSize) =>
      mutate((c) => canvasCallVoid(c, "set_selection_link_unfurl_size", { size })),
    setWidgetTitle: (nodeId: string, title: string) =>
      mutate((c) => canvasCallVoid(c, "set_widget_title", { node_id: nodeId, title })),
  };
}

export type SelectionStyleActions = ReturnType<typeof createSelectionStyleActions>;
