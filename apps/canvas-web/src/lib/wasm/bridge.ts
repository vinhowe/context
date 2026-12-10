import { injectPngCicpChunk, staticCallJson, WasmCanvas } from "$canvas-wasm";
import type { ActionOutcome } from "#lib/canvas-toast-state";
import type { FrameView } from "#lib/gpu/types";
import { hydrateVisibleLinkFavicons } from "#lib/favicon-loader";
import { hydrateStyleSchema } from "#lib/selection-style";
import { ensureCanvasWasm } from "#lib/wasm/init";
import {
  buildFrameView,
  buildWidgetMethods,
  canvasCall,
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

export {
  canvasCall,
  canvasCallRaw,
  canvasCallVoid,
  DEFAULT_TOOL_PREFS,
  type FrameQuery,
} from "#lib/wasm/bridge-helpers";
export type { CanvasViewportInspection } from "#lib/wasm/inspect-types";
export type {
  ActionDescriptor,
  CanvasContextMenuState,
  CardShape,
  CardStyle,
  CardStyleView,
  ClientKind,
  ConnectorCap,
  ConnectorRouting,
  ConnectorStyleView,
  EditSessionView,
  EraserMode,
  InkStyleView,
  LinkUnfurlSize,
  LinkUnfurlStyleView,
  MathLayout,
  MediaFrame,
  MediaStyleView,
  PeerCursor,
  SectionStyleView,
  SelectionOverlayView,
  SemanticNode,
  TextAlign,
  TextFont,
  TextSizing,
  TextSpliceInput,
  TextStyleView,
  TextVerticalAlign,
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
  readVisibleWidgets(viewportW: number, viewportH: number): VisibleWidget[];
  readWidgetHtml(nodeId: string): string | null;
  readImageAssetDataUrl(textureId: number): string | null;
  readActiveWidgetSession(): VisibleWidget | null;
  beginWidgetInteraction(nodeId: string): VisibleWidget | null;
  beginWidgetInteractionAt(screenX: number, screenY: number): VisibleWidget | null;
  updateWidgetRuntime(commit: WidgetRuntimeCommit): boolean;
  readSelectionOverlay(): SelectionOverlayView;
  prepareContextMenuAt(screenX: number, screenY: number, isApple: boolean): ContextAction[];
  readActiveEditSession(): EditSessionView | null;
  resolveDoubleClickAt(screenX: number, screenY: number): DoubleClickOutcome;
  hitTestLinkAt(screenX: number, screenY: number): string | null;
  visibleLinkHosts(viewportW: number, viewportH: number): string[];
  registerFavicon(host: string, sha256: string, mime: string): boolean;
  hydrateVisibleLinkFavicons?(viewportW: number, viewportH: number): void;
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
    readSemanticTree: () => canvasCall<SemanticTree>(canvas, "semantic_tree", undefined, { reading_order: [] }),
    readSemanticNodesIfChanged: (prev: SemanticNode[]) => {
      const hash = canvas.semanticHash();
      if (hash === lastSemanticHash) return prev;
      lastSemanticHash = hash;
      if (hash === 0n) return prev.length === 0 ? prev : [];
      return canvasCall<SemanticTree>(canvas, "semantic_tree", undefined, { reading_order: [] }).reading_order;
    },
  };
}

function createActionMethods(canvas: WasmCanvas) {
  return {
    searchActions: (query: string, isApple: boolean) =>
      canvasCall<ActionDescriptor[]>(canvas, "search_actions", { query, is_apple: isApple }, []),
    runActionWithSource: (actionId: string, source: string, viewportW: number, viewportH: number) =>
      canvasCall<ActionOutcome>(
        canvas,
        "run_action_with_source",
        { action_id: actionId, source, viewport_w: viewportW, viewport_h: viewportH },
        IGNORED_ACTION,
      ),
    handleKeyDown: (input: KeyDownInput) =>
      canvasCall<KeyOutcome>(
        canvas,
        "handle_key_down",
        { key: input.key, code: input.code, mods: input.mods, now_ms: input.nowMs },
        IGNORED_KEY,
      ),
    handleKeyUp: (code: string, nowMs: number) =>
      canvasCall<KeyOutcome>(canvas, "handle_key_up", { code, now_ms: nowMs }, IGNORED_KEY),
  };
}

function createClientHelperMethods() {
  return {
    buildDevStressScene: (preset: "standard" | "mega", blobHashes: readonly string[]) =>
      parseJson<{ nodes: readonly unknown[]; texts: readonly { id: string; text: string }[] }>(
        staticCallJson(
          JSON.stringify({ op: "build_dev_stress_scene", preset, blob_hashes_json: JSON.stringify(blobHashes) }),
        ),
        { nodes: [], texts: [] },
      ),
    pqByteFromSdrMult: (sdrMult: number) =>
      parseJson<number>(staticCallJson(JSON.stringify({ op: "pq_byte_from_sdr_mult", sdr_mult: sdrMult })), 0),
    injectPngCicpChunk: (pngBytes: Uint8Array, primaries = 12, transfer = 16) =>
      injectPngCicpChunk(pngBytes, primaries, transfer),
  };
}

function createOverlayAndSyncMethods(canvas: WasmCanvas) {
  const call = <T>(op: string, args: Record<string, unknown> | undefined, fb: T) => canvasCall(canvas, op, args, fb);
  return {
    readToolPrefs: () => call<ToolPrefsSnapshot>("tool_prefs", undefined, DEFAULT_TOOL_PREFS),
    readRemotePeers: () => call<PeerCursor[]>("remote_peers_screen", undefined, []),
    readVisibleSections: (viewportW: number, viewportH: number) =>
      call<VisibleSection[]>("visible_sections", { viewport_w: viewportW, viewport_h: viewportH }, []),
    readVisibleConnectors: (viewportW: number, viewportH: number) =>
      call<VisibleConnector[]>("visible_connectors", { viewport_w: viewportW, viewport_h: viewportH }, []),
    readSelectionOverlay: () => call<SelectionOverlayView>("selection_overlay", undefined, EMPTY_SELECTION_OVERLAY),
    prepareContextMenuAt: (screenX: number, screenY: number, isApple: boolean) =>
      call<ContextAction[]>("prepare_context_menu_at", { screen_x: screenX, screen_y: screenY, is_apple: isApple }, []),
    readActiveEditSession: () => call<EditSessionView | null>("active_edit_session", undefined, null),
    resolveDoubleClickAt: (screenX: number, screenY: number) =>
      call<DoubleClickOutcome>("resolve_double_click_at", { screen_x: screenX, screen_y: screenY }, { kind: "none" }),
    hitTestLinkAt: (screenX: number, screenY: number) =>
      call<string | null>("hit_test_link_at", { screen_x: screenX, screen_y: screenY }, null),
    visibleLinkHosts: (viewportW: number, viewportH: number) =>
      call<string[]>("visible_link_hosts", { viewport_w: viewportW, viewport_h: viewportH }, []),
    registerFavicon: (host: string, sha256: string, mime: string) =>
      call<boolean>("register_favicon", { host, sha256, mime }, false),
    layoutMath: (latex: string, displayMode: boolean) =>
      call<MathLayout | null>("layout_math", { latex, display_mode: displayMode }, null),
    drainSyncOutbox: () => call<unknown[]>("drain_sync_outbox", undefined, []).map((m) => JSON.stringify(m)),
    receiveSyncMsg: (rawJson: string) => call<boolean>("receive_sync_msg", { msg_json: rawJson }, false),
  };
}

/** Initialize the Rust `canvas-wasm` module and construct a zero-copy board bridge. */
export async function createCanvasBridge(boardId: string, opts?: BridgeOptions): Promise<CanvasBridge> {
  const wasm = await ensureCanvasWasm();
  hydrateStyleSchema(staticCallJson('{"op":"style_schema"}'));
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

  const bridge: CanvasBridge = {
    canvas,
    ...buildWidgetMethods(canvas),
    ...createSemanticMethods(canvas),
    ...createActionMethods(canvas),
    ...createClientHelperMethods(),
    ...createOverlayAndSyncMethods(canvas),
    readFrameView,
    inspectViewport: (dpr) => readViewportInspection(canvas, assetCache, dpr),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      canvas.free();
    },
  };
  bridge.hydrateVisibleLinkFavicons = (viewportW, viewportH) => {
    if (!disposed) {
      hydrateVisibleLinkFavicons(bridge, viewportW, viewportH, {
        onRegistered: opts?.onFontsUpdated,
        isDisposed: () => disposed,
      });
    }
  };
  return bridge;
}
