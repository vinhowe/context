import { type InvocationSource, showCanvasToast } from "#lib/canvas-toast-state";
import { isActionAllowedInReadOnly } from "#lib/guest";
import type { RawKeyEvent } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { SyncStatus } from "#lib/sync";
import type {
  ActionDescriptor,
  CanvasBridge,
  ConnectorCap,
  EraserMode,
  TextAlign,
  TextFont,
  TextSizing,
  TextSpliceInput,
  ToolPrefsSnapshot,
} from "#lib/wasm/bridge";

export interface CanvasHudState {
  zoomPercent: number;
  nodeCount: number;
  canUndo: boolean;
  canRedo: boolean;
  syncStatus: SyncStatus;
  syncPending: number;
}

export const DEFAULT_HUD_STATE: CanvasHudState = {
  zoomPercent: 100,
  nodeCount: 0,
  canUndo: false,
  canRedo: false,
  syncStatus: "idle",
  syncPending: 0,
};

/** Trigger a browser download of the Flight Recorder JSON trace. */
function downloadFlightTrace(bridge: CanvasBridge | null): void {
  if (!bridge) return;
  const json = bridge.canvas.exportFlightTraceJson();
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
  isReadOnly?: () => boolean;
  togglePalette: () => void;
  onEditConnectorLabel: () => void;
  setSpacePanning: (active: boolean) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

const READ_ONLY_SAFE_KEYS = new Set(["Space", "Equal", "Minus", "Digit0", "KeyK", "Slash", "KeyH"]);
const READ_ONLY_BLOCKED_BARE_CODES = new Set(["KeyP", "KeyE", "KeyT", "KeyS", "KeyA", "KeyL", "Backspace", "Delete"]);
const READ_ONLY_BLOCKED_MOD_CODES = new Set(["KeyZ", "KeyY", "KeyV", "KeyX", "KeyD", "KeyG"]);

function isBlockedReadOnlyKey(ev: RawKeyEvent): boolean {
  if ((ev.mods & 1) !== 0) {
    return READ_ONLY_BLOCKED_MOD_CODES.has(ev.code) || ((ev.mods & 2) !== 0 && ev.code === "KeyL");
  }
  return (ev.mods & 4) === 0 && READ_ONLY_BLOCKED_BARE_CODES.has(ev.code);
}

function handleReadOnlyKeyDown(ev: RawKeyEvent): boolean {
  if (!isBlockedReadOnlyKey(ev)) return false;
  showCanvasToast({ copy_id: "toast.view_only", fallback: "View-only board", tone: "blocked" });
  return true;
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
      if (cb.isReadOnly?.() && !READ_ONLY_SAFE_KEYS.has(ev.code)) {
        return handleReadOnlyKeyDown(ev);
      }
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
  if (outcome.effect === "export_trace") {
    downloadFlightTrace(ctx.bridge);
    return;
  }
  const prevVim = ctx.getPrefs().vim_mode;
  ctx.syncUiSlice();
  if (outcome.effect === "edit_connector_label") {
    ctx.onEditConnectorLabel();
    ctx.markDirty();
    return;
  }
  const nextPrefs = ctx.getPrefs();
  if (nextPrefs.vim_mode !== prevVim || actionId.startsWith("eraser.") || actionId.startsWith("pen.")) {
    saveUserPrefs(nextPrefs);
  }
  ctx.markDirty();
}

export interface PrefsActions {
  selectPenPreset: (index: number) => void;
  setPenPresetWidth: (index: number, width: number) => void;
  selectEraserPreset: (index: number) => void;
  setEraserPresetRadius: (index: number, radius: number) => void;
  setEraserMode: (mode: EraserMode) => void;
  selectColor: (index: number) => void;
  addColorOklch: (l: number, c: number, h: number) => void;
}

export interface SelectionStyleActions {
  setFont: (font: TextFont) => void;
  setAlign: (align: TextAlign) => void;
  setTextSizing: (sizing: TextSizing) => void;
  setTextSize: (sizePx: number) => void;
  adjustSize: (deltaPx: number) => void;
  setInkColor: (l: number, c: number, h: number) => void;
  adjustInkWidth: (delta: number) => void;
  setSectionTitle: (nodeId: string, title: string) => void;
  setSectionFill: (l: number, c: number, h: number) => void;
  setConnectorColor: (l: number, c: number, h: number) => void;
  adjustConnectorWidth: (delta: number) => void;
  setConnectorCaps: (startCap: ConnectorCap, endCap: ConnectorCap) => void;
  setConnectorLabel: (nodeId: string, label: string) => void;
}

/** Bind tool-preference mutations through a single persistence & redraw callback. */
export function createPrefsActions(update: (fn: (c: CanvasBridge["canvas"]) => void) => void): PrefsActions {
  return {
    selectPenPreset: (i) => update((c) => c.selectPenPreset(i)),
    setPenPresetWidth: (i, w) => update((c) => c.setPenPresetWidth(i, w)),
    selectEraserPreset: (i) => update((c) => c.selectEraserPreset(i)),
    setEraserPresetRadius: (i, r) => update((c) => c.setEraserPresetRadius(i, r)),
    setEraserMode: (m) => update((c) => c.setEraserMode(m)),
    selectColor: (i) => update((c) => c.selectColor(i)),
    addColorOklch: (l, ch, h) => update((c) => c.addColorOklch(l, ch, h)),
  };
}

/** Bind selection typography & ink-style mutations through a single sync & redraw callback. */
export function createSelectionStyleActions(
  mutate: (fn: (c: CanvasBridge["canvas"]) => void) => void,
): SelectionStyleActions {
  return {
    setFont: (f) => mutate((c) => c.setSelectionFont(f)),
    setAlign: (a) => mutate((c) => c.setSelectionAlign(a)),
    setTextSizing: (s) => mutate((c) => c.setSelectedTextSizing(s)),
    setTextSize: (px) => mutate((c) => c.setSelectedTextSize(px)),
    adjustSize: (d) => mutate((c) => c.adjustSelectionFontSize(d)),
    setInkColor: (l, ch, h) => mutate((c) => c.setSelectionInkColor(l, ch, h)),
    adjustInkWidth: (d) => mutate((c) => c.adjustSelectionInkWidth(d)),
    setSectionTitle: (id, title) => mutate((c) => c.setSectionTitle(id, title)),
    setSectionFill: (l, ch, h) => mutate((c) => c.setSelectionSectionFill(l, ch, h)),
    setConnectorColor: (l, ch, h) => mutate((c) => c.setSelectionConnectorColor(l, ch, h)),
    adjustConnectorWidth: (d) => mutate((c) => c.adjustSelectionConnectorWidth(d)),
    setConnectorCaps: (s, e) => mutate((c) => c.setSelectionConnectorCaps(s, e)),
    setConnectorLabel: (id, label) => mutate((c) => c.setConnectorLabel(id, label)),
  };
}

/** Search registered actions and filter out write actions in read-only guest mode. */
export function filterPaletteActions(
  bridge: CanvasBridge | null,
  query: string,
  isApple: boolean,
  readOnly: boolean,
): ActionDescriptor[] {
  if (!bridge) return [];
  const list = bridge.searchActions(query, isApple);
  return readOnly ? list.filter((item) => isActionAllowedInReadOnly(item.id)) : list;
}

/** Apply a Focus-Swap text splice when editable, then sync and mark dirty. */
export function applyCardTextSplice(
  bridge: CanvasBridge | null,
  readOnly: boolean,
  splice: TextSpliceInput,
  onCommitted: () => void,
): void {
  if (readOnly || !bridge) return;
  bridge.canvas.applyTextSplice(splice.nodeId, splice.start, splice.delLen, splice.insert, splice.nextCaret);
  onCommitted();
}
