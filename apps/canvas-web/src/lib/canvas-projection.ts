import type { CanvasHudState } from "#lib/canvas-actions";
import { parseToolMode } from "#lib/canvas-helpers";
import { resolveViewportDims } from "#lib/canvas-perf";
import type { ToolMode } from "#lib/input";
import {
  type CanvasBridge,
  canvasCall,
  canvasCallVoid,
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
  viewportSize?: { width: number; height: number },
): CanvasOverlaySnapshot {
  const { w, h } = resolveViewportDims(canvasEl, viewportSize);
  bridge.hydrateVisibleLinkFavicons?.(w, h);
  return {
    remotePeers: bridge.readRemotePeers(),
    visibleSections: bridge.readVisibleSections(w, h),
    visibleConnectors: bridge.readVisibleConnectors(w, h),
    selectionOverlay: bridge.readSelectionOverlay(),
    editSession: bridge.readActiveEditSession(),
    semanticNodes,
  };
}

export type InlineEditKind = "section" | "connector" | "widget";

/** Sync active section/connector/widget inline-edit target to WASM and optionally mark dirty. */
export function syncInlineEdit(
  bridge: CanvasBridge | null,
  kind: InlineEditKind,
  id: string | null,
  markDirty?: () => void,
): string | null {
  if (bridge) {
    const op =
      kind === "section"
        ? "set_editing_section"
        : kind === "connector"
          ? "set_editing_connector"
          : "set_editing_widget";
    canvasCallVoid(bridge.canvas, op, { node_id: id });
  }
  markDirty?.();
  return id;
}

/** Read full UI projection slice after canvas mutation. */
export function readSyncUiSlice(
  bridge: CanvasBridge,
  canvasEl: HTMLCanvasElement,
  prev: { hud: CanvasHudState; toolMode: ToolMode; semanticNodes: SemanticNode[] },
  viewportSize?: { width: number; height: number },
): { toolMode: ToolMode; hud: CanvasHudState; toolPrefs: ToolPrefsSnapshot; view: CanvasOverlaySnapshot } {
  return {
    toolMode: parseToolMode(canvasCall<string>(bridge.canvas, "tool_mode", undefined, "")) ?? prev.toolMode,
    hud: readHudSlice(bridge, prev.hud),
    toolPrefs: bridge.readToolPrefs(),
    view: readOverlaySnapshot(bridge, canvasEl, bridge.readSemanticNodesIfChanged(prev.semanticNodes), viewportSize),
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

/** Read updated HUD counters from the WASM canvas instance. */
function readHudSlice(bridge: CanvasBridge, prev: CanvasHudState): CanvasHudState {
  const c = bridge.canvas;
  return {
    ...prev,
    zoomPercent: Math.round(c.cameraZoom() * 100),
    nodeCount: canvasCall<number>(c, "node_count", undefined, 0),
    contentOffscreen: typeof c.isContentOffscreen === "function" ? c.isContentOffscreen() : false,
    canUndo: canvasCall<boolean>(c, "can_undo", undefined, false),
    canRedo: canvasCall<boolean>(c, "can_redo", undefined, false),
  };
}

export interface DblClickArgs {
  e: MouseEvent;
  canvasEl: HTMLCanvasElement;
  bridge: CanvasBridge;
  onEditSection: (nodeId: string) => void;
  onEditConnector: (nodeId: string) => void;
  onEditWidgetTitle?: (nodeId: string) => void;
  onActivateWidget?: (nodeId: string) => boolean;
  onEditSession: (session: EditSessionView) => void;
  refreshProjection: () => void;
}

/** Resolve double-click editing target via Rust's canonical `resolve_double_click_at` priority. */
export function runCanvasDoubleClick(args: DblClickArgs): void {
  const rect = args.canvasEl.getBoundingClientRect();
  const hit = args.bridge.resolveDoubleClickAt(args.e.clientX - rect.left, args.e.clientY - rect.top);
  switch (hit.kind) {
    case "edit_section":
      args.onEditSection(hit.node_id);
      return;
    case "edit_connector":
      args.onEditConnector(hit.node_id);
      return;
    case "edit_widget_title":
      args.onEditWidgetTitle?.(hit.node_id);
      return;
    case "activate_widget":
      args.onActivateWidget?.(hit.node_id);
      return;
    case "edit_card":
      args.onEditSession(hit.session);
      args.refreshProjection();
      return;
    case "entered_group":
      args.refreshProjection();
      return;
    case "none":
      return;
  }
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
