import type { WidgetHtmlSource } from "./gpu/html-in-canvas.ts";
import {
  isSafeImageDataUrl,
  parseWidgetPostMessage,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "./wasm/widget-types.ts";
import {
  buildWidgetSrcdoc,
  createWidgetWatchdog,
  formatWidgetStatePreview,
  parseWidgetStateJson,
  synthesizeWidgetSnapshotDataUrl,
  WIDGET_CSP,
} from "./widget-srcdoc.ts";

export {
  buildWidgetSrcdoc,
  createWidgetWatchdog,
  formatWidgetStatePreview,
  parseWidgetStateJson,
  synthesizeWidgetSnapshotDataUrl,
  WIDGET_CSP,
};

export interface WidgetRasterCaptureRequest {
  nodeId: string;
  html: string;
  title?: string | null | undefined;
  width: number;
  height: number;
}

interface WidgetBridgeDeps {
  readVisibleWidgets: () => VisibleWidget[];
  readActiveWidgetSession: () => VisibleWidget | null;
  beginWidgetInteraction?: (nodeId: string) => VisibleWidget | null;
  beginWidgetInteractionAt: (screenX: number, screenY: number) => VisibleWidget | null;
  endWidgetInteraction: () => void;
  updateWidgetState: (nodeId: string, stateJson: string, summary?: string | null) => boolean;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  captureRasterSnapshot?: ((req: WidgetRasterCaptureRequest) => Promise<string | null>) | undefined;
  onWidgetsUpdated: (
    visible: VisibleWidget[],
    active: VisibleWidget | null,
    nonce: number,
    htmlSources: ReadonlyMap<string, WidgetHtmlSource>,
  ) => void;
  onCommitUi: () => void;
}

interface WidgetController {
  refresh(): void;
  activateNode(nodeId: string): boolean;
  activateAt(screenX: number, screenY: number): boolean;
  deactivate(capturedSnapshot?: string | null): void;
  handleSandboxMessage(nodeId: string, raw: unknown): boolean;
  handleTimeout(nodeId: string): void;
  reset(): void;
}

interface ControllerState {
  lastActive: VisibleWidget | null;
  sandboxNonce: number;
  sessionSnapshotSet: boolean;
  erroredThisTurn: Set<string>;
  domSnapshotByNodeId: Map<string, { html: string; rev: number }>;
  autoCapturedKeys: Set<string>;
  domRevSeq: number;
}

function buildHtmlSources(
  visible: VisibleWidget[],
  domSnapshots: ReadonlyMap<string, { html: string; rev: number }>,
): Map<string, WidgetHtmlSource> {
  const out = new Map<string, WidgetHtmlSource>();
  for (const w of visible) {
    const live = domSnapshots.get(w.node_id);
    const html = live?.html ?? w.html ?? "";
    if (html.trim().length === 0) continue;
    out.set(w.node_id, {
      html,
      title: w.title ?? w.bundle_id,
      revisionKey: live ? `dom:${live.rev}` : `src:${w.state_json.length}`,
    });
  }
  return out;
}

function triggerAsyncRasterCapture(deps: WidgetBridgeDeps, state: ControllerState, widget: VisibleWidget): boolean {
  const htmlForCapture = state.domSnapshotByNodeId.get(widget.node_id)?.html ?? widget.html ?? "";
  if (!deps.captureRasterSnapshot || htmlForCapture.trim().length === 0) return false;
  const z = Math.max(0.01, widget.zoom);
  void deps
    .captureRasterSnapshot({
      nodeId: widget.node_id,
      html: htmlForCapture,
      title: widget.title ?? widget.bundle_id,
      width: Math.max(32, widget.screen_width / z),
      height: Math.max(32, widget.screen_height / z),
    })
    .then((url) => {
      if (url && isSafeImageDataUrl(url) && !state.erroredThisTurn.has(widget.node_id)) {
        deps.updateWidgetRuntime({ nodeId: widget.node_id, snapshotDataUrl: url });
        deps.onCommitUi();
      }
    });
  return true;
}

function commitSnapshotIfNeeded(
  deps: WidgetBridgeDeps,
  state: ControllerState,
  widget: VisibleWidget,
  captured?: string | null,
): void {
  if (state.erroredThisTurn.has(widget.node_id)) return;
  if (captured && isSafeImageDataUrl(captured)) {
    deps.updateWidgetRuntime({ nodeId: widget.node_id, snapshotDataUrl: captured });
    return;
  }
  if (state.sessionSnapshotSet || triggerAsyncRasterCapture(deps, state, widget)) return;
  const snap = synthesizeWidgetSnapshotDataUrl({
    title: widget.title ?? widget.bundle_id,
    summary: widget.summary,
    stateJson: widget.state_json,
  });
  deps.updateWidgetRuntime({ nodeId: widget.node_id, snapshotDataUrl: snap });
}

function captureMissingSnapshots(deps: WidgetBridgeDeps, state: ControllerState, visible: VisibleWidget[]): void {
  if (!deps.captureRasterSnapshot) return;
  for (const w of visible) {
    if (w.bundle_id === "app.frame" || w.snapshot_data_url || w.error_message || !w.html?.trim()) continue;
    const key = `${w.node_id}:${w.html.length}`;
    if (state.autoCapturedKeys.has(key)) continue;
    state.autoCapturedKeys.add(key);
    triggerAsyncRasterCapture(deps, state, w);
  }
}

function refreshWidgets(deps: WidgetBridgeDeps, state: ControllerState): void {
  const visible = deps.readVisibleWidgets();
  const active = deps.readActiveWidgetSession();
  if (state.lastActive !== null && active?.node_id !== state.lastActive.node_id) {
    if (visible.some((w) => w.node_id === state.lastActive?.node_id))
      commitSnapshotIfNeeded(deps, state, state.lastActive);
    state.sessionSnapshotSet = false;
    state.sandboxNonce += 1;
  }
  state.lastActive = active;
  captureMissingSnapshots(deps, state, visible);
  deps.onWidgetsUpdated(visible, active, state.sandboxNonce, buildHtmlSources(visible, state.domSnapshotByNodeId));
}

function failActiveWidget(deps: WidgetBridgeDeps, state: ControllerState, nodeId: string, message: string): void {
  state.erroredThisTurn.add(nodeId);
  deps.updateWidgetRuntime({ nodeId, errorMessage: message });
  deps.endWidgetInteraction();
  state.lastActive = null;
  state.sessionSnapshotSet = false;
  state.sandboxNonce += 1;
  refreshWidgets(deps, state);
  deps.onCommitUi();
}

function handleWidgetMessage(deps: WidgetBridgeDeps, state: ControllerState, nodeId: string, raw: unknown): boolean {
  const msg = parseWidgetPostMessage(raw);
  if (msg === null) {
    failActiveWidget(deps, state, nodeId, "Malformed widget message payload");
    return false;
  }
  if (msg.type === "ready") {
    state.erroredThisTurn.delete(nodeId);
    if (state.lastActive?.node_id === nodeId && state.lastActive.error_message !== null) {
      deps.updateWidgetRuntime({ nodeId, errorMessage: "" });
      state.lastActive = { ...state.lastActive, error_message: null };
      refreshWidgets(deps, state);
      deps.onCommitUi();
    }
    return true;
  }
  if (msg.type === "widgetState") {
    state.sessionSnapshotSet = false;
    deps.updateWidgetState(nodeId, msg.stateJson, msg.summary ?? null);
    refreshWidgets(deps, state);
    deps.onCommitUi();
    return true;
  }
  if (msg.type === "domSnapshot") {
    state.domRevSeq += 1;
    state.domSnapshotByNodeId.set(nodeId, { html: msg.html, rev: state.domRevSeq });
    refreshWidgets(deps, state);
    deps.onCommitUi();
    return true;
  }
  if (msg.type === "snapshot") {
    state.sessionSnapshotSet = true;
    deps.updateWidgetRuntime({ nodeId, snapshotDataUrl: msg.dataUrl });
    refreshWidgets(deps, state);
    deps.onCommitUi();
    return true;
  }
  failActiveWidget(deps, state, nodeId, msg.message);
  return false;
}

export interface WidgetViewState {
  widgets: VisibleWidget[];
  active: VisibleWidget | null;
  nonce: number;
  htmlSources: ReadonlyMap<string, WidgetHtmlSource>;
}

export const EMPTY_WIDGET_VIEW: WidgetViewState = {
  widgets: [],
  active: null,
  nonce: 0,
  htmlSources: new Map(),
};

export interface WidgetLayerActions {
  onMessage: (nodeId: string, raw: unknown) => boolean;
  onTimeout: (nodeId: string) => void;
  onDone: () => void;
}

interface WidgetBridgeLike {
  readVisibleWidgets(viewportW: number, viewportH: number): VisibleWidget[];
  readActiveWidgetSession(): VisibleWidget | null;
  beginWidgetInteraction(nodeId: string): VisibleWidget | null;
  beginWidgetInteractionAt(screenX: number, screenY: number): VisibleWidget | null;
  endWidgetInteraction(): void;
  updateWidgetState(nodeId: string, stateJson: string, summary?: string | null): boolean;
  updateWidgetRuntime(commit: WidgetRuntimeCommit): boolean;
}

/** Bind a `WidgetController` directly to reactive canvas bridge & viewport getters. */
export function bindWidgetController(opts: {
  getBridge: () => WidgetBridgeLike | null;
  getViewport: () => { width: number; height: number } | null;
  captureRasterSnapshot?: ((req: WidgetRasterCaptureRequest) => Promise<string | null>) | undefined;
  onViewChange: (view: WidgetViewState) => void;
  onCommitUi: () => void;
}): WidgetController {
  return createWidgetController({
    readVisibleWidgets: () => {
      const b = opts.getBridge();
      const vp = opts.getViewport();
      return b && vp ? b.readVisibleWidgets(vp.width, vp.height) : [];
    },
    readActiveWidgetSession: () => opts.getBridge()?.readActiveWidgetSession() ?? null,
    beginWidgetInteraction: (id) => opts.getBridge()?.beginWidgetInteraction(id) ?? null,
    beginWidgetInteractionAt: (sx, sy) => opts.getBridge()?.beginWidgetInteractionAt(sx, sy) ?? null,
    endWidgetInteraction: () => opts.getBridge()?.endWidgetInteraction(),
    updateWidgetState: (id, json, summary) => opts.getBridge()?.updateWidgetState(id, json, summary) ?? false,
    updateWidgetRuntime: (commit) => opts.getBridge()?.updateWidgetRuntime(commit) ?? false,
    captureRasterSnapshot: opts.captureRasterSnapshot,
    onWidgetsUpdated: (widgets, active, nonce, htmlSources) =>
      opts.onViewChange({ widgets, active, nonce, htmlSources }),
    onCommitUi: opts.onCommitUi,
  });
}

function finishActivateWidget(deps: WidgetBridgeDeps, state: ControllerState, session: VisibleWidget | null): boolean {
  if (session === null) return false;
  state.erroredThisTurn.delete(session.node_id);
  if (state.lastActive === null || state.lastActive.node_id === session.node_id) {
    state.sessionSnapshotSet = false;
    state.lastActive = session;
    state.sandboxNonce += 1;
  }
  refreshWidgets(deps, state);
  deps.onCommitUi();
  return true;
}

/** Coordinate single-sandbox widget activation, postMessage state sync, snapshots, and fault isolation. */
export function createWidgetController(deps: WidgetBridgeDeps): WidgetController {
  const state: ControllerState = {
    lastActive: null,
    sandboxNonce: 0,
    sessionSnapshotSet: false,
    erroredThisTurn: new Set<string>(),
    domSnapshotByNodeId: new Map(),
    autoCapturedKeys: new Set<string>(),
    domRevSeq: 0,
  };

  return {
    refresh: () => refreshWidgets(deps, state),
    activateNode: (nodeId) => finishActivateWidget(deps, state, deps.beginWidgetInteraction?.(nodeId) ?? null),
    activateAt: (screenX, screenY) =>
      finishActivateWidget(deps, state, deps.beginWidgetInteractionAt(screenX, screenY)),
    deactivate(capturedSnapshot) {
      const active = state.lastActive ?? deps.readActiveWidgetSession();
      if (active !== null) commitSnapshotIfNeeded(deps, state, active, capturedSnapshot);
      deps.endWidgetInteraction();
      state.lastActive = null;
      state.sessionSnapshotSet = false;
      state.sandboxNonce += 1;
      refreshWidgets(deps, state);
      deps.onCommitUi();
    },
    handleSandboxMessage: (nodeId, raw) => handleWidgetMessage(deps, state, nodeId, raw),
    handleTimeout: (nodeId) => failActiveWidget(deps, state, nodeId, "Widget timed out before becoming ready"),
    reset() {
      state.lastActive = null;
      state.sessionSnapshotSet = false;
      state.erroredThisTurn.clear();
      state.domSnapshotByNodeId.clear();
      state.autoCapturedKeys.clear();
      state.sandboxNonce += 1;
    },
  };
}
