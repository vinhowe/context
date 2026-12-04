import {
  buildDevStressSceneJson,
  injectPngCicpChunk,
  pqByteFromSdrMult,
  styleSchemaJson,
  WasmCanvas,
} from "$canvas-wasm";
import type { ActionOutcome } from "#lib/canvas-toast-state";
import type { FrameView } from "#lib/gpu/types";
import { hydrateStyleSchema } from "#lib/selection-style";
import { ensureCanvasWasm } from "#lib/wasm/init";
import {
  buildFrameView,
  buildWidgetMethods,
  DEFAULT_TOOL_PREFS,
  type FrameQuery,
  IGNORED_ACTION,
  IGNORED_KEY,
  type ImageAssetsCache,
  type KeyDownInput,
  type KeyOutcome,
  parseJson,
  readViewportInspection,
} from "#lib/wasm/bridge-helpers";
import { registerBundledFonts } from "#lib/wasm/font-manifest";
import type { CanvasViewportInspection } from "#lib/wasm/inspect-types";
import {
  type ActionDescriptor,
  type ContextAction,
  type DoubleClickOutcome,
  type EditSessionView,
  EMPTY_SELECTION_OVERLAY,
  type MathLayout,
  type PeerCursor,
  type SelectionOverlayView,
  type SemanticNode,
  type SemanticTree,
  type ToolPrefsSnapshot,
  type VisibleConnector,
  type VisibleSection,
} from "#lib/wasm/types";
import { type VisibleWidget, type WidgetRuntimeCommit } from "#lib/wasm/widget-types";

export { DEFAULT_TOOL_PREFS, type FrameQuery } from "#lib/wasm/bridge-helpers";
export type { CanvasViewportInspection } from "#lib/wasm/inspect-types";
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
  SectionStyleView,
  SelectionOverlayView,
  SemanticNode,
  TextAlign,
  TextFont,
  TextSizing,
  TextSpliceInput,
  TextStyleView,
  ToolPrefsSnapshot,
  VisibleConnector,
  VisibleSection,
} from "#lib/wasm/types";
export { EMPTY_SELECTION_OVERLAY } from "#lib/wasm/types";

export interface CanvasBridge {
  readonly canvas: WasmCanvas;
  readFrameView(query: FrameQuery): FrameView;
  readSemanticTree(): SemanticTree;
  readSemanticNodesIfChanged(prev: SemanticNode[]): SemanticNode[];
  readToolPrefs(): ToolPrefsSnapshot;
  readRemotePeers(): PeerCursor[];
  inspectViewport(dpr?: number): CanvasViewportInspection;
  readVisibleSections(viewportW: number, viewportH: number): VisibleSection[];
  readVisibleConnectors(viewportW: number, viewportH: number): VisibleConnector[];
  hitTestConnectorAt(screenX: number, screenY: number): string | null;
  readVisibleWidgets(viewportW: number, viewportH: number): VisibleWidget[];
  readWidgetHtml(nodeId: string): string | null;
  readImageAssetDataUrl(textureId: number): string | null;
  readActiveWidgetSession(): VisibleWidget | null;
  beginWidgetInteraction(nodeId: string): VisibleWidget | null;
  beginWidgetInteractionAt(screenX: number, screenY: number): VisibleWidget | null;
  endWidgetInteraction(): void;
  setWidgetPaused(nodeId: string, paused: boolean): boolean;
  toggleWidgetPaused(nodeId: string): boolean;
  setWidgetTitle(nodeId: string, title: string): boolean;
  createWidget(specJson: string): string | null;
  resizeNode(nodeId: string, width: number, height: number): boolean;
  updateWidgetState(nodeId: string, stateJson: string, summary?: string | null): boolean;
  updateWidgetRuntime(commit: WidgetRuntimeCommit): boolean;
  readSelectionOverlay(): SelectionOverlayView;
  prepareContextMenuAt(screenX: number, screenY: number, isApple: boolean): ContextAction[];
  readActiveEditSession(): EditSessionView | null;
  beginEditingAt(screenX: number, screenY: number): EditSessionView | null;
  resolveDoubleClickAt(screenX: number, screenY: number): DoubleClickOutcome;
  layoutMath(latex: string, displayMode: boolean): MathLayout | null;
  drainSyncOutbox(): string[];
  receiveSyncMsg(rawJson: string): boolean;
  searchActions(query: string, isApple: boolean): ActionDescriptor[];
  runActionWithSource(actionId: string, source: string, viewportW: number, viewportH: number): ActionOutcome;
  handleKeyDown(input: KeyDownInput): KeyOutcome;
  handleKeyUp(code: string, nowMs: number): KeyOutcome;
  buildDevStressScene(
    preset: "standard" | "mega",
    blobHashes: readonly string[],
  ): { nodes: readonly unknown[]; texts: readonly { id: string; text: string }[] };
  pqByteFromSdrMult(sdrMult: number): number;
  injectPngCicpChunk(pngBytes: Uint8Array, primaries?: number, transfer?: number): Uint8Array;
  dispose(): void;
}

interface BridgeOptions {
  onFontsUpdated?: (() => void) | undefined;
}

let nextBridgeEpochBase = 0n;

/** Construct a stateful `readFrameView` reader over a `WasmCanvas` and linear memory. */
export function createFrameViewReader(
  canvas: WasmCanvas,
  memory: WebAssembly.Memory,
  bridgeSeq = 1n,
  opts?: BridgeOptions & { isDisposed?: (() => boolean) | undefined },
): (query: FrameQuery) => FrameView {
  const assetCache: ImageAssetsCache = {
    bridgeSeq,
    epoch: null,
    assets: [],
    lastDpr: 0,
    ...(opts?.isDisposed ? { isDisposed: opts.isDisposed } : {}),
    ...(opts?.onFontsUpdated ? { onFontsUpdated: opts.onFontsUpdated } : {}),
  };
  return (query) => buildFrameView(canvas, memory, query, assetCache);
}

function createSemanticMethods(canvas: WasmCanvas) {
  let lastSemanticHash: bigint | null = null;
  return {
    readSemanticTree: () => parseJson<SemanticTree>(canvas.semanticTreeJson(), { reading_order: [] }),
    readSemanticNodesIfChanged: (prev: SemanticNode[]) => {
      const hash = canvas.semanticHash();
      if (hash === lastSemanticHash) return prev;
      lastSemanticHash = hash;
      if (hash === 0n) return prev.length === 0 ? prev : [];
      return parseJson<SemanticTree>(canvas.semanticTreeJson(), { reading_order: [] }).reading_order;
    },
  };
}

function createActionMethods(canvas: WasmCanvas) {
  return {
    searchActions: (query: string, isApple: boolean) =>
      parseJson<ActionDescriptor[]>(canvas.searchActionsJson(query, isApple), []),
    runActionWithSource: (actionId: string, source: string, viewportW: number, viewportH: number) =>
      parseJson<ActionOutcome>(canvas.runActionWithSourceJson(actionId, source, viewportW, viewportH), IGNORED_ACTION),
    handleKeyDown: (input: KeyDownInput) =>
      parseJson<KeyOutcome>(canvas.handleKeyDown(input.key, input.code, input.mods, input.nowMs), IGNORED_KEY),
    handleKeyUp: (code: string, nowMs: number) => parseJson<KeyOutcome>(canvas.handleKeyUp(code, nowMs), IGNORED_KEY),
  };
}

function createClientHelperMethods() {
  return {
    buildDevStressScene: (preset: "standard" | "mega", blobHashes: readonly string[]) =>
      parseJson<{ nodes: readonly unknown[]; texts: readonly { id: string; text: string }[] }>(
        buildDevStressSceneJson(preset, JSON.stringify(blobHashes)),
        { nodes: [], texts: [] },
      ),
    pqByteFromSdrMult: (sdrMult: number) => pqByteFromSdrMult(sdrMult),
    injectPngCicpChunk: (pngBytes: Uint8Array, primaries = 12, transfer = 16) =>
      injectPngCicpChunk(pngBytes, primaries, transfer),
  };
}

/** Initialize the Rust `canvas-wasm` module and construct a zero-copy board bridge. */
export async function createCanvasBridge(boardId: string, opts?: BridgeOptions): Promise<CanvasBridge> {
  const wasm = await ensureCanvasWasm();
  hydrateStyleSchema(styleSchemaJson());
  const canvas = new WasmCanvas(boardId);
  let disposed = false;
  const assetCache: ImageAssetsCache = {
    bridgeSeq: ++nextBridgeEpochBase,
    epoch: null,
    assets: [],
    lastDpr: 0,
    isDisposed: () => disposed,
    ...(opts?.onFontsUpdated ? { onFontsUpdated: opts.onFontsUpdated } : {}),
  };
  const readFrameView = (query: FrameQuery) => buildFrameView(canvas, wasm.memory, query, assetCache);
  void registerBundledFonts(canvas, {
    isDisposed: () => disposed,
    ...(opts?.onFontsUpdated ? { onFontsUpdated: opts.onFontsUpdated } : {}),
  });

  return {
    canvas,
    ...buildWidgetMethods(canvas),
    ...createSemanticMethods(canvas),
    ...createActionMethods(canvas),
    ...createClientHelperMethods(),
    readFrameView,
    readToolPrefs: () => parseJson<ToolPrefsSnapshot>(canvas.toolPrefsJson(), DEFAULT_TOOL_PREFS),
    readRemotePeers: () => parseJson<PeerCursor[]>(canvas.remotePeersScreenJson(), []),
    inspectViewport: (dpr) => readViewportInspection(canvas, assetCache, dpr),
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
    resolveDoubleClickAt: (screenX, screenY) =>
      parseJson<DoubleClickOutcome>(canvas.resolveDoubleClickAtJson(screenX, screenY), { kind: "none" }),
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
    dispose: () => {
      if (disposed) return;
      disposed = true;
      canvas.free();
    },
  };
}
