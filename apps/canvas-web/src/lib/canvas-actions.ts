import { downloadFlightTrace } from "#lib/canvas-helpers";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { CanvasBridge, EraserMode, TextAlign, TextFont, ToolPrefsSnapshot } from "#lib/wasm/bridge";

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
  };
}
