import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, describe, it } from "node:test";
import type { CanvasViewportInspection } from "./wasm/inspect-types.ts";

function makeInspection(dpr: number): CanvasViewportInspection {
  return {
    viewport: { width: 1024, height: 720, dpr },
    camera: { x: 0, y: 0, zoom: 1 },
    fontGeneration: 3,
    cards: [],
    sections: [],
    connectors: [],
    selection: {
      handles: [],
      lassoPoints: [],
      snapGuides: [],
      connectorHandles: [],
    },
    media: [],
    widgets: [],
    peers: [],
  };
}

let dprHistory: number[] = [];
let editingSectionCalls: (string | null | undefined)[] = [];
let editingConnectorCalls: (string | null | undefined)[] = [];
let currentDpr = 1;

const MOCK_MODULES: Record<string, string> = {
  "$canvas-wasm": `
export function staticCallJson() { return "{}"; }
export function injectPngCicpChunk(b) { return b; }
export class WasmCanvas {
  constructor() {}
  free() {}
  setDpr(dpr) { globalThis.__mockWasmHooks.onSetDpr(dpr); }
  setThemeDark() {}
  prepareFrame() {}
  cameraOriginX() { return 0; }
  cameraOriginY() { return 0; }
  cameraZoom() { return 1; }
  rectDataPtr() { return 0; }
  rectFloatCount() { return 0; }
  inkDataPtr() { return 0; }
  inkFloatCount() { return 0; }
  drawOpDataPtr() { return 0; }
  drawOpFloatCount() { return 0; }
  glyphDataPtr() { return 0; }
  glyphFloatCount() { return 0; }
  slugCurveDataPtr() { return 0; }
  slugCurveFloatCount() { return 0; }
  slugBandDataPtr() { return 0; }
  slugBandU32Count() { return 0; }
  slugEpoch() { return 0n; }
  imageQuadDataPtr() { return 0; }
  imageQuadFloatCount() { return 0; }
  imageAssetsEpoch() { return 0n; }
  registerFont() { return true; }
  callJson(raw) {
    const req = JSON.parse(raw);
    if (req.op === "image_assets") return "[]";
    if (req.op === "inspect_viewport") return globalThis.__mockWasmHooks.inspectJson();
    if (req.op === "set_editing_section") globalThis.__mockWasmHooks.onEditingSection(req.node_id);
    if (req.op === "set_editing_connector") globalThis.__mockWasmHooks.onEditingConnector(req.node_id);
    return "null";
  }
}
export default async function init() {
  return { memory: new WebAssembly.Memory({ initial: 1 }) };
}
`,
  "#lib/canvas-helpers": `
export function buildInputController() {
  return { attach() {}, detach() {}, resetForBoardSwitch() {} };
}
export function createBrowserBoardDeps() { return {}; }
export function stepCanvasFrame() { return { dirty: false, presenceActive: false }; }
export function watchPrimaryPointerModality() { return () => undefined; }
export function parseToolMode(v) { return v; }
`,
  "#lib/board-session": `
export function createBoardSessionManager() {
  return { async start() { return true; }, destroy() {} };
}
`,
  "#lib/media/pdf-rasterizer": "export class PdfRasterizer { dispose() {} }",
  "#lib/media/blob-cache": "export class BlobCache { dispose() {} }",
  "#lib/media/media-import": "export function attachMediaDropPaste() { return () => undefined; }",
  "#lib/media/media-import-ui": "export function resetMediaImportUi() {}",
};

(globalThis as Record<string, unknown>).__mockWasmHooks = {
  onSetDpr: (dpr: number) => {
    currentDpr = dpr;
    dprHistory.push(dpr);
  },
  inspectJson: () => JSON.stringify(makeInspection(currentDpr)),
  onEditingSection: (id: string | null | undefined) => editingSectionCalls.push(id),
  onEditingConnector: (id: string | null | undefined) => editingConnectorCalls.push(id),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in MOCK_MODULES) {
      return { url: `mock:${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith("#lib/") && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("mock:")) {
      const source = MOCK_MODULES[url.slice("mock:".length)];
      if (source !== undefined) return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { createCanvasBridge } = await import("./wasm/bridge.ts");
const { readOverlaySnapshot, syncInlineEdit } = await import("./canvas-projection.ts");

function installFakeBrowserGlobals(devicePixelRatio: number): () => void {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const fakeWindow = {
    devicePixelRatio,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  };
  const fakeDocument = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  (globalThis as { window?: unknown }).window = fakeWindow;
  (globalThis as { document?: unknown }).document = fakeDocument;
  return () => {
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  };
}

void describe("window.__canvasInspect, setDpr, and inline-edit sync", () => {
  afterEach(() => {
    dprHistory = [];
    editingSectionCalls = [];
    editingConnectorCalls = [];
    currentDpr = 1;
  });

  void it("syncs DPR in readFrameView and inspectViewport", async () => {
    const restore = installFakeBrowserGlobals(2);
    try {
      const bridge = await createCanvasBridge("board-1");
      bridge.readFrameView({ viewportW: 800, viewportH: 600, dpr: 1.5, isDark: false, reticle: null });
      assert.deepEqual(dprHistory, [1.5]);

      const inspected = bridge.inspectViewport();
      assert.equal(inspected.viewport.dpr, 2);
      assert.equal(inspected.fontGeneration, 3);
      assert.deepEqual(dprHistory, [1.5, 2]);

      const explicit = bridge.inspectViewport(3);
      assert.equal(explicit.viewport.dpr, 3);
      bridge.dispose();
    } finally {
      restore();
    }
  });

  void it("mounts window.__canvasInspect in canvas-runtime and cleans up on unmount", async () => {
    const restore = installFakeBrowserGlobals(2);
    const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    const prevCancel = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 1;
    (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = () => undefined;

    try {
      const { EMPTY_LIVE_FRAME_STATUSES, mountCanvasRuntime } = await import("./canvas-runtime.ts");
      const { DEFAULT_BOOT_SESSION } = await import("./guest.ts");
      const bridge = await createCanvasBridge("board-2");

      const fakeCanvas = {
        clientWidth: 1024,
        clientHeight: 720,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      } as unknown as HTMLCanvasElement;

      const noop = () => undefined;
      const session = {
        bridge: null as typeof bridge | null,
        renderer: null,
        syncTransport: null,
        sessionManager: null,
        liveFrameCoord: null,
        liveFrameStatuses: EMPTY_LIVE_FRAME_STATUSES,
        bootSession: DEFAULT_BOOT_SESSION,
        meta: { boards: [] },
        toolMode: "select" as const,
        toolPrefs: {
          pen_presets: [2, 4, 8] as [number, number, number],
          active_pen_preset: 1,
          eraser_presets: [8, 16, 32] as [number, number, number],
          active_eraser_preset: 1,
          eraser_mode: "vector_split" as const,
          color_presets: [],
          active_color_index: 0,
          vim_mode: false,
        },
        active: true,
        hideReticle: false,
        editState: { isEditingAny: false, editingSectionId: null, editingConnectorId: null, hasActiveWidget: false },
        spacePanning: false,
        hoverPos: null,
        isDrawingInk: false,
        dirty: false,
        view: {
          remotePeers: [],
          visibleSections: [],
          visibleConnectors: [],
          selectionOverlay: { hover_cursor: "default" } as never,
          editSession: null,
          semanticNodes: [],
        },
        wakeLoop: noop,
        setResources: noop,
        setMetadata: noop,
        setSyncStatus: noop,
        setZoomPercent: noop,
        setBoardDeletedNotice: noop,
        setGpuError: noop,
        setPeers: noop,
        resetOverlays: noop,
        closeContextMenu: noop,
        onKeyDown: () => false,
        onKeyUp: noop,
        refreshWidgets: noop,
        refreshOverlayProjection: noop,
        commitAndDirty: noop,
        searchPaletteActions: () => [],
        runAction: noop,
        selectBoard: noop,
      };

      const unmount = mountCanvasRuntime(fakeCanvas, session);
      const inspectFn = window.__canvasInspect;
      assert.ok(inspectFn);
      assert.throws(() => inspectFn(), /Canvas bridge not ready/);

      session.bridge = bridge;
      const snapshot = inspectFn();
      assert.equal(snapshot.viewport.dpr, 2);
      assert.equal(snapshot.camera.zoom, 1);

      unmount();
      assert.equal(window.__canvasInspect, undefined);
      bridge.dispose();
    } finally {
      if (prevRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
      else (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf;
      if (prevCancel === undefined) delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
      else (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancel;
      restore();
    }
  });

  void it("syncInlineEdit invokes optional WASM hooks and omits visibleCards from overlay snapshot", async () => {
    const restore = installFakeBrowserGlobals(1);
    try {
      const bridge = await createCanvasBridge("board-3");
      let dirtyCount = 0;
      const nextSec = syncInlineEdit(bridge, "section", "sec-1", () => {
        dirtyCount += 1;
      });
      assert.equal(nextSec, "sec-1");
      assert.deepEqual(editingSectionCalls, ["sec-1"]);
      assert.equal(dirtyCount, 1);

      const nextConn = syncInlineEdit(bridge, "connector", "conn-9");
      assert.equal(nextConn, "conn-9");
      assert.deepEqual(editingConnectorCalls, ["conn-9"]);
      assert.equal(dirtyCount, 1);

      const stubBridge = {
        ...bridge,
        readRemotePeers: () => [],
        readVisibleSections: () => [],
        readVisibleConnectors: () => [],
        readSelectionOverlay: () => ({
          selected_ids: [],
          selection_box: null,
          handles: [],
          rotate_handle: null,
          hover_box: null,
          marquee: null,
          lasso_polygon: [],
          creating_text: null,
          creating_card: null,
          creating_section: null,
          connector_handles: null,
          connector_snap_point: null,
          snap_guides: [],
          active_text_style: null,
          active_card_style: null,
          active_ink_style: null,
          active_section_style: null,
          active_connector_style: null,
          active_media_style: null,
          active_link_unfurl_style: null,
          active_media_lock: null,
          active_aspect_lock: null,
          can_group: false,
          can_ungroup: false,
          context_actions: [],
          hover_cursor: "default",
        }),
        readActiveEditSession: () => null,
      };
      const snap = readOverlaySnapshot(stubBridge, { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement, []);
      assert.equal("visibleCards" in snap, false);
      bridge.dispose();
    } finally {
      restore();
    }
  });
});
