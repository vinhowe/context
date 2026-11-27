import initCanvasWasm, { type WasmCanvas } from "$canvas-wasm";
import type { OklchColor } from "#lib/color";
import type { FrameView, HoverReticle } from "#lib/gpu/types";

export interface SemanticNode {
  id: string;
  role: string;
  label: string;
}

interface SemanticTree {
  reading_order: SemanticNode[];
}

export type EraserMode = "vector_split" | "whole_stroke";

export interface ToolPrefsSnapshot {
  pen_presets: [number, number, number];
  active_pen_preset: number;
  eraser_presets: [number, number, number];
  active_eraser_preset: number;
  eraser_mode: EraserMode;
  color_presets: OklchColor[];
  active_color_index: number;
}

export interface ActionDescriptor {
  id: string;
  copy_id: string;
  fallback_title: string;
  category: string;
  shortcut: string | null;
  enabled: boolean;
  disabled_reason_copy_id: string | null;
}

export interface PeerCursor {
  client_id: string;
  display_name: string;
  is_agent: boolean;
  screen_x: number | null;
  screen_y: number | null;
  tool: string;
  hue: number;
}

interface KeyOutcome {
  handled: boolean;
  effect: string;
  action_id: string | null;
  space_pan: boolean | null;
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
};

const IGNORED_KEY: KeyOutcome = {
  handled: false,
  effect: "ignored",
  action_id: null,
  space_pan: null,
};

export interface CanvasBridge {
  readonly canvas: WasmCanvas;
  readFrameView(query: FrameQuery): FrameView;
  readSemanticTree(): SemanticTree;
  readToolPrefs(): ToolPrefsSnapshot;
  readRemotePeers(): PeerCursor[];
  drainSyncOutbox(): string[];
  receiveSyncMsg(rawJson: string): boolean;
  searchActions(query: string, isApple: boolean): ActionDescriptor[];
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

function sliceF32(memory: WebAssembly.Memory, ptr: number, count: number): Float32Array {
  return count > 0 ? new Float32Array(memory.buffer, ptr, count) : new Float32Array(0);
}

function buildFrameView(canvas: WasmCanvas, memory: WebAssembly.Memory, query: FrameQuery): FrameView {
  // prepareFrame may grow WASM linear memory and detach any earlier ArrayBuffer, so read
  // `memory.buffer` only after preparation finishes (inside sliceF32).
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
    inkBatches: sliceF32(memory, canvas.inkBatchDataPtr(), canvas.inkBatchFloatCount()),
    reticle: query.reticle,
  };
}

/** Initialize the Rust `canvas-wasm` module and construct a zero-copy board bridge. */
export async function createCanvasBridge(boardId: string): Promise<CanvasBridge> {
  const wasm = await initCanvasWasm();
  const { WasmCanvas: WasmCanvasCtor } = await import("$canvas-wasm");
  const canvas = new WasmCanvasCtor(boardId);

  return {
    canvas,
    readFrameView: (query) => buildFrameView(canvas, wasm.memory, query),
    readSemanticTree: () => parseJson<SemanticTree>(canvas.semanticTreeJson(), { reading_order: [] }),
    readToolPrefs: () => parseJson<ToolPrefsSnapshot>(canvas.toolPrefsJson(), DEFAULT_TOOL_PREFS),
    readRemotePeers: () => parseJson<PeerCursor[]>(canvas.remotePeersScreenJson(), []),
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
    handleKeyDown: (input) =>
      parseJson<KeyOutcome>(canvas.handleKeyDown(input.key, input.code, input.mods, input.nowMs), IGNORED_KEY),
    handleKeyUp: (code, nowMs) => parseJson<KeyOutcome>(canvas.handleKeyUp(code, nowMs), IGNORED_KEY),
    dispose: () => canvas.free(),
  };
}
