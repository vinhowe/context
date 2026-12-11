import type { OklchColor } from "#lib/color";
import { type InvocationSource, showCanvasToast } from "#lib/canvas-toast-state";
import type { RawKeyEvent } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { SyncStatus } from "#lib/sync";
import {
  type ActionDescriptor,
  type CanvasBridge,
  canvasCallRaw,
  canvasCallVoid,
  type CardShape,
  type ConnectorCap,
  type ConnectorRouting,
  type LinkUnfurlSize,
  type MediaFrame,
  type EraserMode,
  type TextAlign,
  type TextFont,
  type TextSizing,
  type TextSpliceInput,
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

/** Trigger a browser download of the Flight Recorder JSON trace. */
function downloadFlightTrace(bridge: CanvasBridge | null): void {
  if (!bridge) return;
  const json = canvasCallRaw(bridge.canvas, "export_flight_trace");
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `flight-trace-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface KeyActionCallbacks {
  getBridge: () => CanvasBridge | null;
  togglePalette: () => void;
  toggleUi: () => void;
  onEditConnectorLabel: () => void;
  setSpacePanning: (active: boolean) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

function applyKeyOutcome(
  out: ReturnType<CanvasBridge["handleKeyDown"]>,
  bridge: CanvasBridge,
  cb: KeyActionCallbacks,
): boolean {
  if (out.toast) showCanvasToast(out.toast);
  if (out.effect === "open_palette") {
    cb.togglePalette();
    return true;
  }
  if (out.effect === "toggle_ui") {
    cb.toggleUi();
    return true;
  }
  if (out.effect === "export_trace") {
    downloadFlightTrace(bridge);
    return true;
  }
  if (out.effect === "edit_connector_label") {
    cb.syncUiSlice();
    cb.onEditConnectorLabel();
    return true;
  }
  if (out.space_pan !== null) {
    cb.setSpacePanning(out.space_pan);
    cb.syncUiSlice();
    cb.markDirty();
    return true;
  }
  if (out.handled) {
    cb.syncUiSlice();
    if (out.prefs_changed) saveUserPrefs(bridge.readToolPrefs());
    cb.markDirty();
  }
  return out.handled || Boolean(out.toast);
}

/** Route normalized key-down / key-up events through Rust's unified keymap. */
export function createKeyHandlers(cb: KeyActionCallbacks): {
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
} {
  return {
    onKeyDown: (ev) => {
      const bridge = cb.getBridge();
      if (!bridge) return false;
      return applyKeyOutcome(bridge.handleKeyDown(ev), bridge, cb);
    },
    onKeyUp: (code, nowMs) => {
      const bridge = cb.getBridge();
      if (!bridge) return;
      const out = bridge.handleKeyUp(code, nowMs);
      if (out.space_pan !== null) {
        cb.setSpacePanning(out.space_pan);
        cb.syncUiSlice();
        cb.markDirty();
      } else if (out.handled) {
        cb.syncUiSlice();
        cb.markDirty();
      }
    },
  };
}

export interface RunActionContext {
  bridge: CanvasBridge;
  viewportW: number;
  viewportH: number;
  getPrefs: () => ToolPrefsSnapshot;
  togglePalette: () => void;
  toggleUi: () => void;
  onEditConnectorLabel: () => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

/** Execute a registered Rust action with its invocation source and persist updated tool preferences. */
export function executeCanvasAction(
  actionId: string,
  ctx: RunActionContext,
  source: InvocationSource = "toolbar",
): void {
  const outcome = ctx.bridge.runActionWithSource(actionId, source, ctx.viewportW, ctx.viewportH);
  if (outcome.toast) showCanvasToast(outcome.toast);
  if (outcome.effect === "open_palette") {
    ctx.togglePalette();
    return;
  }
  if (outcome.effect === "toggle_ui") {
    ctx.toggleUi();
    return;
  }
  if (outcome.effect === "export_trace") {
    downloadFlightTrace(ctx.bridge);
    return;
  }
  ctx.syncUiSlice();
  if (outcome.effect === "edit_connector_label") {
    ctx.onEditConnectorLabel();
    ctx.markDirty();
    return;
  }
  if (outcome.prefs_changed) {
    saveUserPrefs(ctx.getPrefs());
  }
  ctx.markDirty();
}

export interface PrefsActions {
  selectPenPreset: (index: number) => void;
  setPenPresetWidth: (index: number, width: number) => void;
  selectHighlighterPreset: (index: number) => void;
  setHighlighterPresetWidth: (index: number, width: number) => void;
  selectEraserPreset: (index: number) => void;
  setEraserPresetRadius: (index: number, radius: number) => void;
  setEraserMode: (mode: EraserMode) => void;
  selectColor: (index: number) => void;
  addColorOklch: (l: number, c: number, h: number) => void;
}

export interface SelectionStyleActions {
  setFont: (font: TextFont) => void;
  setAlign: (align: TextAlign) => void;
  setVerticalAlign: (verticalAlign: TextVerticalAlign) => void;
  setTextSizing: (sizing: TextSizing) => void;
  setTextSize: (sizePx: number) => void;
  adjustSize: (deltaPx: number) => void;
  setInkColor: (l: number, c: number, h: number) => void;
  adjustInkWidth: (delta: number) => void;
  setSectionTitle: (nodeId: string, title: string) => void;
  setSectionFill: (l: number, c: number, h: number) => void;
  setSectionHidden: (isHidden: boolean) => void;
  setCardFill: (color: OklchColor) => void;
  setCardShape: (shape: CardShape) => void;
  setCardStroke: (color: OklchColor | null, width: number) => void;
  setConnectorColor: (l: number, c: number, h: number) => void;
  adjustConnectorWidth: (delta: number) => void;
  setConnectorCaps: (startCap: ConnectorCap, endCap: ConnectorCap) => void;
  setConnectorRouting: (routing: ConnectorRouting) => void;
  setConnectorLabel: (nodeId: string, label: string) => void;
  setMediaFrame: (frame: MediaFrame) => void;
  setMediaCropping: (active: boolean) => void;
  resetMediaCrop: () => void;
  setLinkUnfurlSize: (size: LinkUnfurlSize) => void;
  setWidgetTitle: (nodeId: string, title: string) => void;
}

/** Bind tool-preference mutations through a single persistence & redraw callback. */
export function createPrefsActions(update: (fn: (c: CanvasBridge["canvas"]) => void) => void): PrefsActions {
  return {
    selectPenPreset: (index) => update((c) => canvasCallVoid(c, "select_pen_preset", { index })),
    setPenPresetWidth: (index, width) => update((c) => canvasCallVoid(c, "set_pen_preset_width", { index, width })),
    selectHighlighterPreset: (index) => update((c) => canvasCallVoid(c, "select_highlighter_preset", { index })),
    setHighlighterPresetWidth: (index, width) =>
      update((c) => canvasCallVoid(c, "set_highlighter_preset_width", { index, width })),
    selectEraserPreset: (index) => update((c) => canvasCallVoid(c, "select_eraser_preset", { index })),
    setEraserPresetRadius: (index, radius) =>
      update((c) => canvasCallVoid(c, "set_eraser_preset_radius", { index, radius })),
    setEraserMode: (mode) => update((c) => canvasCallVoid(c, "set_eraser_mode", { mode })),
    selectColor: (index) => update((c) => canvasCallVoid(c, "select_color", { index })),
    addColorOklch: (l, ch, h) => update((c) => canvasCallVoid(c, "add_color_oklch", { l, c: ch, h })),
  };
}

/** Bind selection typography & ink-style mutations through a single sync & redraw callback. */
export function createSelectionStyleActions(
  mutate: (fn: (c: CanvasBridge["canvas"]) => void) => void,
): SelectionStyleActions {
  return {
    setFont: (font) => mutate((c) => canvasCallVoid(c, "set_selection_font", { font })),
    setAlign: (align) => mutate((c) => canvasCallVoid(c, "set_selection_align", { align })),
    setVerticalAlign: (verticalAlign) =>
      mutate((c) => canvasCallVoid(c, "set_selection_vertical_align", { vertical_align: verticalAlign })),
    setTextSizing: (sizing) => mutate((c) => canvasCallVoid(c, "set_selected_text_sizing", { sizing })),
    setTextSize: (sizePx) => mutate((c) => canvasCallVoid(c, "set_selected_text_size", { size_px: sizePx })),
    adjustSize: (deltaPx) => mutate((c) => canvasCallVoid(c, "adjust_selection_font_size", { delta_px: deltaPx })),
    setInkColor: (l, ch, h) => mutate((c) => canvasCallVoid(c, "set_selection_ink_color", { l, c: ch, h })),
    adjustInkWidth: (delta) => mutate((c) => canvasCallVoid(c, "adjust_selection_ink_width", { delta })),
    setSectionTitle: (nodeId, title) =>
      mutate((c) => canvasCallVoid(c, "set_section_title", { node_id: nodeId, title })),
    setSectionFill: (l, ch, h) => mutate((c) => canvasCallVoid(c, "set_selection_section_fill", { l, c: ch, h })),
    setSectionHidden: (isHidden) =>
      mutate((c) => canvasCallVoid(c, "set_selection_section_hidden", { is_hidden: isHidden })),
    setCardFill: (color) =>
      mutate((c) => canvasCallVoid(c, "set_selection_card_fill", { l: color.l, c: color.c, h: color.h, a: color.a })),
    setCardShape: (shape) => mutate((c) => canvasCallVoid(c, "set_selection_card_shape", { shape })),
    setCardStroke: (color, width) =>
      mutate((c) =>
        canvasCallVoid(
          c,
          "set_selection_card_stroke",
          color ? { l: color.l, c: color.c, h: color.h, a: color.a, width } : { l: 0, c: 0, h: 0, a: 0, width: 0 },
        ),
      ),
    setConnectorColor: (l, ch, h) => mutate((c) => canvasCallVoid(c, "set_selection_connector_color", { l, c: ch, h })),
    adjustConnectorWidth: (delta) => mutate((c) => canvasCallVoid(c, "adjust_selection_connector_width", { delta })),
    setConnectorCaps: (startCap, endCap) =>
      mutate((c) => canvasCallVoid(c, "set_selection_connector_caps", { start_cap: startCap, end_cap: endCap })),
    setConnectorRouting: (routing) => mutate((c) => canvasCallVoid(c, "set_selection_connector_routing", { routing })),
    setConnectorLabel: (nodeId, label) =>
      mutate((c) => canvasCallVoid(c, "set_connector_label", { node_id: nodeId, label })),
    setMediaFrame: (frame) => mutate((c) => canvasCallVoid(c, "set_selection_media_frame", { frame })),
    setMediaCropping: (active) => mutate((c) => canvasCallVoid(c, "set_media_cropping", { active })),
    resetMediaCrop: () => mutate((c) => canvasCallVoid(c, "reset_selection_media_crop")),
    setLinkUnfurlSize: (size) => mutate((c) => canvasCallVoid(c, "set_selection_link_unfurl_size", { size })),
    setWidgetTitle: (nodeId, title) => mutate((c) => canvasCallVoid(c, "set_widget_title", { node_id: nodeId, title })),
  };
}

/** Search registered actions (read-only filtering is enforced inside Rust `ActionContext`). */
export function filterPaletteActions(bridge: CanvasBridge | null, query: string, isApple: boolean): ActionDescriptor[] {
  return bridge ? bridge.searchActions(query, isApple) : [];
}

/** Apply a Focus-Swap text splice when editable, then sync and mark dirty. */
export function applyCardTextSplice(
  bridge: CanvasBridge | null,
  readOnly: boolean,
  splice: TextSpliceInput,
  onCommitted: () => void,
): void {
  if (readOnly || !bridge) return;
  canvasCallVoid(bridge.canvas, "apply_text_splice", {
    node_id: splice.nodeId,
    utf16_start: splice.start,
    utf16_delete_len: splice.delLen,
    insert_text: splice.insert,
    next_caret: splice.nextCaret,
  });
  onCommitted();
}

/** Pan the canvas camera by `(dx, dy)` screen CSS pixels and refresh overlays + frame when non-trivial. */
export function panCanvasViewport(bridge: CanvasBridge | null, dx: number, dy: number, onPanned: () => void): void {
  if (!bridge || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  bridge.canvas.pan(dx, dy);
  onPanned();
}
