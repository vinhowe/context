import initCanvasWasm, { type WasmCanvas } from "$canvas-wasm";
import type { ActionOutcome, ActionToast } from "#lib/canvas-toast-state";
import type { FrameView, HoverReticle } from "#lib/gpu/types";
import {
  type ActionDescriptor,
  type ContextAction,
  type EditSessionView,
  EMPTY_SELECTION_OVERLAY,
  type MathLayout,
  type PeerCursor,
  type RenderedCard,
  type SelectionOverlayView,
  type SemanticTree,
  type ToolPrefsSnapshot,
  type VisibleConnector,
  type VisibleSection,
} from "#lib/wasm/types";
import {
  parseActiveWidgetSession,
  parseVisibleWidgets,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "#lib/wasm/widget-types";

export type { ActionOutcome, ActionToast } from "#lib/canvas-toast-state";
export type {
  ActionDescriptor,
  CanvasContextMenuState,
  CardStyle,
  ClientKind,
  ConnectorCap,
  ConnectorStyleView,
  EditSessionView,
  EraserMode,
  InkStyleView,
  MathLayout,
  PeerCursor,
  RenderedCard,
  RunKind,
  SectionStyleView,
  SelectionOverlayView,
  SemanticNode,
  TextAlign,
  TextFont,
  TextSpliceInput,
  TextStyleView,
  ToolPrefsSnapshot,
  VisibleConnector,
  VisibleSection,
} from "#lib/wasm/types";
export { EMPTY_SELECTION_OVERLAY } from "#lib/wasm/types";

interface KeyOutcome {
  handled: boolean;
  effect: string;
  action_id: string | null;
  space_pan: boolean | null;
  toast?: ActionToast | null;
}

interface KeyDownInput {
  key: string;
  code: string;
  mods: number;
  nowMs: number;
}

interface FrameQuery {
  viewportW: number;
  viewportH: number;
  dpr: number;
  isDark: boolean;
  reticle: HoverReticle | null;
}

export const DEFAULT_TOOL_PREFS: ToolPrefsSnapshot = {
  pen_presets: [2, 4, 8],
  active_pen_preset: 1,
  eraser_presets: [8, 16, 32],
  active_eraser_preset: 1,
  eraser_mode: "vector_split",
  color_presets: [
    { l: 0.62, c: 0.19, h: 255, a: 1 },
    { l: 0.54, c: 0, h: 0, a: 1 },
    { l: 0.62, c: 0.21, h: 25, a: 1 },
    { l: 0.64, c: 0.17, h: 155, a: 1 },
    { l: 0.74, c: 0.16, h: 78, a: 1 },
  ],
  active_color_index: 0,
  vim_mode: false,
};

const IGNORED_ACTION: ActionOutcome = { effect: "ignored", handled: false, toast: null };
const IGNORED_KEY: KeyOutcome = { handled: false, effect: "ignored", action_id: null, space_pan: null, toast: null };

export interface CanvasBridge {
  readonly canvas: WasmCanvas;
  readFrameView(query: FrameQuery): FrameView;
  readSemanticTree(): SemanticTree;
  readToolPrefs(): ToolPrefsSnapshot;
  readRemotePeers(): PeerCursor[];
  readVisibleCards(viewportW: number, viewportH: number): RenderedCard[];
  readVisibleSections(viewportW: number, viewportH: number): VisibleSection[];
  readVisibleConnectors(viewportW: number, viewportH: number): VisibleConnector[];
  hitTestConnectorAt(screenX: number, screenY: number): string | null;
  readVisibleWidgets(viewportW: number, viewportH: number): VisibleWidget[];
  readActiveWidgetSession(): VisibleWidget | null;
  beginWidgetInteraction(nodeId: string): VisibleWidget | null;
  beginWidgetInteractionAt(screenX: number, screenY: number): VisibleWidget | null;
  endWidgetInteraction(): void;
  createWidget(specJson: string): string | null;
  updateWidgetState(nodeId: string, stateJson: string, summary?: string | null): boolean;
  updateWidgetRuntime(commit: WidgetRuntimeCommit): boolean;
  readSelectionOverlay(): SelectionOverlayView;
  prepareContextMenuAt(screenX: number, screenY: number, isApple: boolean): ContextAction[];
  readActiveEditSession(): EditSessionView | null;
  beginEditingAt(screenX: number, screenY: number): EditSessionView | null;
  layoutMath(latex: string, displayMode: boolean): MathLayout | null;
  drainSyncOutbox(): string[];
  receiveSyncMsg(rawJson: string): boolean;
  searchActions(query: string, isApple: boolean): ActionDescriptor[];
  runActionWithSource(actionId: string, source: string, viewportW: number, viewportH: number): ActionOutcome;
  handleKeyDown(input: KeyDownInput): KeyOutcome;
  handleKeyUp(code: string, nowMs: number): KeyOutcome;
  dispose(): void;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseJsonCall(read: () => string): unknown {
  try {
    return JSON.parse(read()) as unknown;
  } catch {
    return null;
  }
}

function sliceF32(memory: WebAssembly.Memory, ptr: number, count: number): Float32Array {
  return count > 0 ? new Float32Array(memory.buffer, ptr, count) : new Float32Array(0);
}

function buildFrameView(canvas: WasmCanvas, memory: WebAssembly.Memory, query: FrameQuery): FrameView {
  // prepareFrame may grow WASM linear memory and detach any earlier ArrayBuffer, so read
  // `memory.buffer` only after preparation finishes (inside sliceF32).
  canvas.setThemeDark(query.isDark);
  canvas.prepareFrame(query.viewportW, query.viewportH);
  return {
    originX: canvas.cameraOriginX(),
    originY: canvas.cameraOriginY(),
    zoom: canvas.cameraZoom(),
    viewportW: query.viewportW,
    viewportH: query.viewportH,
    dpr: query.dpr,
    isDark: query.isDark,
    rects: sliceF32(memory, canvas.rectDataPtr(), canvas.rectFloatCount()),
    inkSegments: sliceF32(memory, canvas.inkDataPtr(), canvas.inkFloatCount()),
    drawOps: sliceF32(memory, canvas.drawOpDataPtr(), canvas.drawOpFloatCount()),
    reticle: query.reticle,
  };
}

function buildWidgetMethods(canvas: WasmCanvas) {
  return {
    readVisibleWidgets: (viewportW: number, viewportH: number) =>
      parseVisibleWidgets(parseJsonCall(() => canvas.visibleWidgetsJson(viewportW, viewportH))),
    readActiveWidgetSession: () => parseActiveWidgetSession(parseJsonCall(() => canvas.activeWidgetSessionJson())),
    beginWidgetInteraction: (nodeId: string) =>
      parseActiveWidgetSession(parseJsonCall(() => canvas.beginWidgetInteraction(nodeId))),
    beginWidgetInteractionAt: (screenX: number, screenY: number) => {
      const z = Math.min(Math.max(canvas.cameraZoom(), 0.02), 32.0);
      const worldX = canvas.cameraOriginX() + screenX / z;
      const worldY = canvas.cameraOriginY() + screenY / z;
      return parseActiveWidgetSession(parseJsonCall(() => canvas.beginWidgetInteractionAt(worldX, worldY)));
    },
    endWidgetInteraction: () => {
      canvas.endWidgetInteraction();
    },
    createWidget: (specJson: string) => {
      try {
        return canvas.createWidgetJson(specJson);
      } catch {
        return null;
      }
    },
    updateWidgetState: (nodeId: string, stateJson: string, summary?: string | null) =>
      canvas.updateWidgetState(nodeId, stateJson, summary ?? null),
    updateWidgetRuntime: (commit: WidgetRuntimeCommit) =>
      canvas.updateWidgetRuntime(commit.nodeId, commit.snapshotDataUrl ?? null, commit.errorMessage ?? null),
  };
}

/** Initialize the Rust `canvas-wasm` module and construct a zero-copy board bridge. */
export async function createCanvasBridge(boardId: string): Promise<CanvasBridge> {
  const wasm = await initCanvasWasm();
  const { WasmCanvas: WasmCanvasCtor } = await import("$canvas-wasm");
  const canvas = new WasmCanvasCtor(boardId);

  return {
    canvas,
    ...buildWidgetMethods(canvas),
    readFrameView: (query) => buildFrameView(canvas, wasm.memory, query),
    readSemanticTree: () => parseJson<SemanticTree>(canvas.semanticTreeJson(), { reading_order: [] }),
    readToolPrefs: () => parseJson<ToolPrefsSnapshot>(canvas.toolPrefsJson(), DEFAULT_TOOL_PREFS),
    readRemotePeers: () => parseJson<PeerCursor[]>(canvas.remotePeersScreenJson(), []),
    readVisibleCards: (viewportW, viewportH) =>
      parseJson<RenderedCard[]>(canvas.visibleCardsJson(viewportW, viewportH), []),
    readVisibleSections: (viewportW, viewportH) =>
      parseJson<VisibleSection[]>(canvas.visibleSectionsJson(viewportW, viewportH), []),
    readVisibleConnectors: (viewportW, viewportH) =>
      parseJson<VisibleConnector[]>(canvas.visibleConnectorsJson(viewportW, viewportH), []),
    hitTestConnectorAt: (screenX, screenY) => canvas.hitTestConnectorAt(screenX, screenY) ?? null,
    readSelectionOverlay: () => parseJson<SelectionOverlayView>(canvas.selectionOverlayJson(), EMPTY_SELECTION_OVERLAY),
    prepareContextMenuAt: (screenX, screenY, isApple) =>
      parseJson<ContextAction[]>(canvas.prepareContextMenuAtJson(screenX, screenY, isApple), []),
    readActiveEditSession: () => parseJson<EditSessionView | null>(canvas.activeEditSessionJson(), null),
    beginEditingAt: (screenX, screenY) =>
      parseJson<EditSessionView | null>(canvas.beginEditingAt(screenX, screenY), null),
    layoutMath: (latex, displayMode) => parseJson<MathLayout | null>(canvas.layoutMathJson(latex, displayMode), null),
    drainSyncOutbox: () => {
      const msgs = parseJson<unknown[]>(canvas.drainSyncOutboxJson(), []);
      return msgs.map((m) => JSON.stringify(m));
    },
    receiveSyncMsg: (rawJson) => {
      try {
        return canvas.receiveSyncMsgJson(rawJson);
      } catch {
        return false;
      }
    },
    searchActions: (query, isApple) => parseJson<ActionDescriptor[]>(canvas.searchActionsJson(query, isApple), []),
    runActionWithSource: (actionId, source, viewportW, viewportH) =>
      parseJson<ActionOutcome>(canvas.runActionWithSourceJson(actionId, source, viewportW, viewportH), IGNORED_ACTION),
    handleKeyDown: (input) =>
      parseJson<KeyOutcome>(canvas.handleKeyDown(input.key, input.code, input.mods, input.nowMs), IGNORED_KEY),
    handleKeyUp: (code, nowMs) => parseJson<KeyOutcome>(canvas.handleKeyUp(code, nowMs), IGNORED_KEY),
    dispose: () => canvas.free(),
  };
}
