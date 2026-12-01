import {
  type CanvasHudState,
  createPrefsActions,
  createSelectionStyleActions,
  executeCanvasAction,
} from "#lib/canvas-actions";
import { parseToolMode } from "#lib/canvas-helpers";
import type { InvocationSource } from "#lib/canvas-toast-state";
import { isActionAllowedInReadOnly } from "#lib/guest";
import type { ToolMode } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import {
  type CanvasBridge,
  type CanvasContextMenuState,
  type EditSessionView,
  EMPTY_SELECTION_OVERLAY,
  type PeerCursor,
  type SelectionOverlayView,
  type SemanticNode,
  type ToolPrefsSnapshot,
  type VisibleConnector,
  type VisibleSection,
} from "#lib/wasm/bridge";
import type { WidgetLayerActions } from "#lib/widget-session";

/** Find a visible Section whose screen-space header pill contains `(sx, sy)`. */
function findSectionHeaderAt(sections: VisibleSection[], sx: number, sy: number): VisibleSection | undefined {
  return sections.find(
    (s) =>
      sx >= s.header_x && sx <= s.header_x + s.header_width && sy >= s.header_y && sy <= s.header_y + s.header_height,
  );
}

function findConnectorLabelAt(connectors: VisibleConnector[], sx: number, sy: number): VisibleConnector | undefined {
  return connectors.find((c) => {
    if (!c.label) return false;
    const hw = Math.max(28, c.label.length * 4 + 14);
    return Math.abs(sx - c.mid_x) <= hw && Math.abs(sy - c.mid_y) <= 14;
  });
}

export interface CanvasOverlaySnapshot {
  remotePeers: PeerCursor[];
  visibleSections: VisibleSection[];
  visibleConnectors: VisibleConnector[];
  selectionOverlay: SelectionOverlayView;
  editSession: EditSessionView | null;
  semanticNodes: SemanticNode[];
}

export const EMPTY_OVERLAY_SNAPSHOT: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleSections: [],
  visibleConnectors: [],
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
  const w = canvasEl.clientWidth;
  const h = canvasEl.clientHeight;
  return {
    remotePeers: bridge.readRemotePeers(),
    visibleSections: bridge.readVisibleSections(w, h),
    visibleConnectors: bridge.readVisibleConnectors(w, h),
    selectionOverlay: bridge.readSelectionOverlay(),
    editSession: bridge.readActiveEditSession(),
    semanticNodes,
  };
}

/** Sync active section/connector inline-edit target to WASM and optionally mark dirty. */
export function syncInlineEdit(
  bridge: CanvasBridge | null,
  kind: "section" | "connector",
  id: string | null,
  markDirty?: () => void,
): string | null {
  if (kind === "section") bridge?.canvas.setEditingSection(id);
  else bridge?.canvas.setEditingConnector(id);
  markDirty?.();
  return id;
}

/** Read full UI projection slice after canvas mutation. */
export function readSyncUiSlice(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  prev: { hud: CanvasHudState; toolMode: ToolMode; semanticNodes: SemanticNode[] },
): { toolMode: ToolMode; hud: CanvasHudState; toolPrefs: ToolPrefsSnapshot; view: CanvasOverlaySnapshot } {
  return {
    toolMode: parseToolMode(bridge.canvas.toolMode()) ?? prev.toolMode,
    hud: readHudSlice(bridge, prev.hud),
    toolPrefs: bridge.readToolPrefs(),
    view: readOverlaySnapshot(bridge, canvasEl, bridge.readSemanticNodesIfChanged(prev.semanticNodes)),
  };
}

/** Build `WidgetLayerActions` adapter around a widget controller. */
export function buildWidgetActions(ctrl: {
  handleSandboxMessage: (id: string, raw: unknown) => boolean;
  handleTimeout: (id: string) => void;
  deactivate: () => void;
}): WidgetLayerActions {
  return {
    onMessage: (id, raw) => ctrl.handleSandboxMessage(id, raw),
    onTimeout: (id) => ctrl.handleTimeout(id),
    onDone: () => ctrl.deactivate(),
  };
}

/** Create preferences and selection-style action handlers for the canvas page. */
export function createPagePrefsAndStyle(opts: {
  getBridge: () => CanvasBridge | null;
  isReadOnly: () => boolean;
  setToolPrefs: (prefs: ToolPrefsSnapshot) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}) {
  return {
    prefsActions: createPrefsActions((fn) => {
      const b = opts.getBridge();
      if (!b) return;
      fn(b.canvas);
      const prefs = b.readToolPrefs();
      opts.setToolPrefs(prefs);
      saveUserPrefs(prefs);
      opts.markDirty();
    }),
    styleActions: createSelectionStyleActions((fn) => {
      const b = opts.getBridge();
      if (!b || opts.isReadOnly()) return;
      fn(b.canvas);
      opts.syncUiSlice();
      opts.markDirty();
    }),
  };
}

/** Read updated HUD counters from the WASM canvas instance. */
function readHudSlice(bridge: CanvasBridge, prev: CanvasHudState): CanvasHudState {
  const c = bridge.canvas;
  return {
    ...prev,
    zoomPercent: Math.round(c.cameraZoom() * 100),
    nodeCount: c.nodeCount(),
    canUndo: c.canUndo(),
    canRedo: c.canRedo(),
  };
}

export interface DblClickArgs {
  e: MouseEvent;
  canvasEl: HTMLCanvasElement;
  bridge: CanvasBridge;
  readOnly: boolean;
  toolMode: ToolMode;
  visibleSections: VisibleSection[];
  visibleConnectors: VisibleConnector[];
  onEditSection: (nodeId: string) => void;
  onEditConnector: (nodeId: string) => void;
  onActivateWidget?: (sx: number, sy: number) => boolean;
  onEditSession: (session: EditSessionView) => void;
  refreshProjection: () => void;
}

/** Resolve double-click editing target (Section header -> Connector label -> Widget -> Connector -> Card/Group). */
export function runCanvasDoubleClick(args: DblClickArgs): void {
  if (args.readOnly || args.toolMode !== "select") return;
  const rect = args.canvasEl.getBoundingClientRect();
  const sx = args.e.clientX - rect.left;
  const sy = args.e.clientY - rect.top;
  const hitSection = findSectionHeaderAt(args.visibleSections, sx, sy);
  if (hitSection) {
    args.onEditSection(hitSection.node_id);
    return;
  }
  const hitLabel = findConnectorLabelAt(args.visibleConnectors, sx, sy);
  if (hitLabel) {
    args.onEditConnector(hitLabel.node_id);
    return;
  }
  if (args.onActivateWidget?.(sx, sy)) {
    return;
  }
  const hitConnectorId = args.bridge.hitTestConnectorAt(sx, sy);
  if (hitConnectorId) {
    args.onEditConnector(hitConnectorId);
    return;
  }
  const session = args.bridge.beginEditingAt(sx, sy);
  if (session) args.onEditSession(session);
  args.refreshProjection();
}

/** Build context menu state at pointer location, or `null` when no actions apply. */
export function buildContextMenuState(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  e: MouseEvent,
  isApple: boolean,
): CanvasContextMenuState | null {
  const rect = canvasEl.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const actions = bridge.prepareContextMenuAt(x, y, isApple);
  return actions.length > 0 ? { x, y, actions } : null;
}

export interface CanvasUiHandlerDeps {
  getBridge: () => CanvasBridge | null;
  getCanvasEl: () => HTMLCanvasElement | undefined;
  isReadOnly: () => boolean;
  isApple: () => boolean;
  getToolMode: () => ToolMode;
  getToolPrefs: () => ToolPrefsSnapshot;
  getView: () => CanvasOverlaySnapshot;
  setView: (next: CanvasOverlaySnapshot) => void;
  setContextMenu: (menu: CanvasContextMenuState | null) => void;
  setVimSubMode: (mode: null) => void;
  togglePalette: () => void;
  onEditSection: (id: string) => void;
  onEditConnector: (id: string) => void;
  onActivateWidget: (sx: number, sy: number) => boolean;
  refreshProjection: () => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

function runUiAction(
  deps: CanvasUiHandlerDeps,
  onEditConnectorLabel: () => void,
  actionId: string,
  source: InvocationSource,
): void {
  const bridge = deps.getBridge();
  const canvasEl = deps.getCanvasEl();
  if (!bridge || !canvasEl || (deps.isReadOnly() && !isActionAllowedInReadOnly(actionId))) return;
  deps.setContextMenu(null);
  executeCanvasAction(
    actionId,
    {
      bridge,
      viewportW: canvasEl.clientWidth,
      viewportH: canvasEl.clientHeight,
      getPrefs: deps.getToolPrefs,
      togglePalette: deps.togglePalette,
      onEditConnectorLabel,
      syncUiSlice: deps.syncUiSlice,
      markDirty: deps.markDirty,
    },
    source,
  );
}

function handleUiDblClick(deps: CanvasUiHandlerDeps, e: MouseEvent): void {
  const bridge = deps.getBridge();
  const canvasEl = deps.getCanvasEl();
  if (!bridge || !canvasEl) return;
  const w = canvasEl.clientWidth;
  const h = canvasEl.clientHeight;
  runCanvasDoubleClick({
    e,
    canvasEl,
    bridge,
    readOnly: deps.isReadOnly(),
    toolMode: deps.getToolMode(),
    visibleSections: bridge.readVisibleSections(w, h),
    visibleConnectors: bridge.readVisibleConnectors(w, h),
    onEditSection: deps.onEditSection,
    onEditConnector: deps.onEditConnector,
    onActivateWidget: deps.onActivateWidget,
    onEditSession: (editSession) => deps.setView({ ...deps.getView(), editSession }),
    refreshProjection: deps.refreshProjection,
  });
}

/** Bundle CanvasApp's DOM action, double-click, context-menu, and editor-close handlers. */
export function createCanvasUiHandlers(deps: CanvasUiHandlerDeps) {
  const onEditConnectorLabel = (): void => {
    const id = deps.getView().selectionOverlay.selected_ids[0];
    if (id) deps.onEditConnector(id);
  };
  return {
    onEditConnectorLabel,
    runAction: (actionId: string, source: InvocationSource = "toolbar") =>
      runUiAction(deps, onEditConnectorLabel, actionId, source),
    handleDblClick: (e: MouseEvent) => handleUiDblClick(deps, e),
    handleContextMenu: (e: MouseEvent): void => {
      const bridge = deps.getBridge();
      const canvasEl = deps.getCanvasEl();
      if (deps.isReadOnly() || !bridge || !canvasEl) return;
      e.preventDefault();
      deps.setContextMenu(buildContextMenuState(bridge, canvasEl, e, deps.isApple()));
      deps.refreshProjection();
    },
    closeEditor: (): void => {
      const bridge = deps.getBridge();
      const view = deps.getView();
      if (!bridge || !view.editSession) return;
      bridge.canvas.endEditing();
      deps.setVimSubMode(null);
      deps.setView({ ...view, editSession: null });
      deps.syncUiSlice();
      deps.markDirty();
    },
  };
}
