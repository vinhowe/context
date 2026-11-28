import type { RawKeyEvent } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { SyncStatus } from "#lib/sync";
import {
  type CanvasBridge,
  type CanvasContextMenuState,
  type EditSessionView,
  EMPTY_SELECTION_OVERLAY,
  type EraserMode,
  type PeerCursor,
  type RenderedCard,
  type SelectionOverlayView,
  type SemanticNode,
  type TextAlign,
  type TextFont,
  type ToolPrefsSnapshot,
  type VisibleSection,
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
  setSpacePanning: (active: boolean) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

const READ_ONLY_SAFE_KEYS = new Set(["Space", "Equal", "Minus", "Digit0", "KeyK", "Slash", "KeyH"]);

/** Route normalized key-down / key-up events through Rust's unified keymap. */
export function createKeyHandlers(cb: KeyActionCallbacks): {
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
} {
  return {
    onKeyDown: (ev) => {
      const bridge = cb.getBridge();
      if (!bridge) return false;
      if (cb.isReadOnly?.() && !READ_ONLY_SAFE_KEYS.has(ev.code)) return false;
      const out = bridge.handleKeyDown(ev);
      if (out.effect === "open_palette") {
        cb.togglePalette();
        return true;
      }
      if (out.effect === "export_trace") {
        downloadFlightTrace(bridge);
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
      return out.handled;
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

/** Find a visible Section whose screen-space header pill contains `(sx, sy)`. */
function findSectionHeaderAt(sections: VisibleSection[], sx: number, sy: number): VisibleSection | undefined {
  return sections.find(
    (s) =>
      sx >= s.header_x && sx <= s.header_x + s.header_width && sy >= s.header_y && sy <= s.header_y + s.header_height,
  );
}

export interface CanvasOverlaySnapshot {
  remotePeers: PeerCursor[];
  visibleCards: RenderedCard[];
  visibleSections: VisibleSection[];
  selectionOverlay: SelectionOverlayView;
  editSession: EditSessionView | null;
  semanticNodes: SemanticNode[];
}

export const EMPTY_OVERLAY_SNAPSHOT: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleCards: [],
  visibleSections: [],
  selectionOverlay: EMPTY_SELECTION_OVERLAY,
  editSession: null,
  semanticNodes: [],
};

/** Read screen-projected overlay slices from WASM, preserving existing semantic nodes. */
export function readOverlaySnapshot(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  semanticNodes: SemanticNode[],
): CanvasOverlaySnapshot {
  return {
    remotePeers: bridge.readRemotePeers(),
    visibleCards: bridge.readVisibleCards(canvasEl.clientWidth, canvasEl.clientHeight),
    visibleSections: bridge.readVisibleSections(canvasEl.clientWidth, canvasEl.clientHeight),
    selectionOverlay: bridge.readSelectionOverlay(),
    editSession: bridge.readActiveEditSession(),
    semanticNodes,
  };
}

/** Read updated HUD counters from the WASM canvas instance. */
export function readHudSlice(bridge: CanvasBridge, prev: CanvasHudState): CanvasHudState {
  const c = bridge.canvas;
  return {
    ...prev,
    zoomPercent: Math.round(c.cameraZoom() * 100),
    nodeCount: c.nodeCount(),
    canUndo: c.canUndo(),
    canRedo: c.canRedo(),
  };
}

/** Resolve double-click hit into section-title edit or card focus-swap edit. */
export function resolveDoubleClickEdit(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  visibleSections: VisibleSection[],
  e: MouseEvent,
): { sectionId: string | null; editSession: EditSessionView | null } {
  const rect = canvasEl.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const hitSection = findSectionHeaderAt(visibleSections, sx, sy);
  if (hitSection) return { sectionId: hitSection.node_id, editSession: null };
  return { sectionId: null, editSession: bridge.beginEditingAt(sx, sy) };
}

/** Build context menu state at pointer location, or `null` when no actions apply. */
export function buildContextMenuState(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  e: MouseEvent,
  isApple: boolean,
): CanvasContextMenuState | null {
  const rect = canvasEl.getBoundingClientRect();
  const actions = bridge.prepareContextMenuAt(e.clientX - rect.left, e.clientY - rect.top, isApple);
  return actions.length > 0 ? { x: e.clientX, y: e.clientY, actions } : null;
}

export interface RunActionContext {
  bridge: CanvasBridge;
  viewportW: number;
  viewportH: number;
  getPrefs: () => ToolPrefsSnapshot;
  togglePalette: () => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

/** Execute a registered Rust action and persist any updated tool preferences. */
export function executeCanvasAction(actionId: string, ctx: RunActionContext): void {
  const effect = ctx.bridge.canvas.runAction(actionId, ctx.viewportW, ctx.viewportH);
  if (effect === "open_palette") {
    ctx.togglePalette();
    return;
  }
  if (effect === "export_trace") {
    downloadFlightTrace(ctx.bridge);
    return;
  }
  const prevVim = ctx.getPrefs().vim_mode;
  ctx.syncUiSlice();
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
  adjustSize: (deltaPx: number) => void;
  toggleChrome: () => void;
  setInkColor: (l: number, c: number, h: number) => void;
  adjustInkWidth: (delta: number) => void;
  setSectionTitle: (nodeId: string, title: string) => void;
  setSectionFill: (l: number, c: number, h: number) => void;
  setConnectorColor: (l: number, c: number, h: number) => void;
  adjustConnectorWidth: (delta: number) => void;
  cycleConnectorCaps: () => void;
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
    adjustSize: (d) => mutate((c) => c.adjustSelectionFontSize(d)),
    toggleChrome: () => mutate((c) => c.toggleSelectionChrome()),
    setInkColor: (l, ch, h) => mutate((c) => c.setSelectionInkColor(l, ch, h)),
    adjustInkWidth: (d) => mutate((c) => c.adjustSelectionInkWidth(d)),
    setSectionTitle: (id, title) => mutate((c) => c.setSectionTitle(id, title)),
    setSectionFill: (l, ch, h) => mutate((c) => c.setSelectionSectionFill(l, ch, h)),
    setConnectorColor: (l, ch, h) => mutate((c) => c.setSelectionConnectorColor(l, ch, h)),
    adjustConnectorWidth: (d) => mutate((c) => c.adjustSelectionConnectorWidth(d)),
    cycleConnectorCaps: () => mutate((c) => c.cycleSelectionConnectorCaps()),
  };
}
