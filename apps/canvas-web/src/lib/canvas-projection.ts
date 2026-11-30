import { type CanvasHudState, createPrefsActions, createSelectionStyleActions } from "#lib/canvas-actions";
import type { ToolMode } from "#lib/input";
import { saveUserPrefs } from "#lib/prefs-sync";
import {
  type CanvasBridge,
  type CanvasContextMenuState,
  type EditSessionView,
  EMPTY_SELECTION_OVERLAY,
  type PeerCursor,
  type RenderedCard,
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
  visibleCards: RenderedCard[];
  visibleSections: VisibleSection[];
  visibleConnectors: VisibleConnector[];
  selectionOverlay: SelectionOverlayView;
  editSession: EditSessionView | null;
  semanticNodes: SemanticNode[];
}

export const EMPTY_OVERLAY_SNAPSHOT: CanvasOverlaySnapshot = {
  remotePeers: [],
  visibleCards: [],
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
    visibleCards: bridge.readVisibleCards(w, h),
    visibleSections: bridge.readVisibleSections(w, h),
    visibleConnectors: bridge.readVisibleConnectors(w, h),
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
  const actions = bridge.prepareContextMenuAt(e.clientX - rect.left, e.clientY - rect.top, isApple);
  return actions.length > 0 ? { x: e.clientX, y: e.clientY, actions } : null;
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
