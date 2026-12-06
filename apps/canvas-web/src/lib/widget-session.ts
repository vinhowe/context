import {
  hasWidgetHtml,
  hasWidgetSnapshot,
  isSafeImageDataUrl,
  parseWidgetPostMessage,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "./wasm/widget-types.ts";
import { createSerializedCaptureQueue, LiveWidgetBudget, type SerializedCaptureQueue } from "./widget-live-budget.ts";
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

interface WidgetRasterCaptureRequest {
  nodeId: string;
  html: string;
  title?: string | null | undefined;
  width: number;
  height: number;
}

interface WidgetBridgeDeps {
  readVisibleWidgets: () => VisibleWidget[];
  readActiveWidgetSession: () => VisibleWidget | null;
  readWidgetHtml?: ((nodeId: string) => string | null) | undefined;
  beginWidgetInteraction?: (nodeId: string) => VisibleWidget | null;
  beginWidgetInteractionAt: (screenX: number, screenY: number) => VisibleWidget | null;
  endWidgetInteraction: () => void;
  updateWidgetState: (nodeId: string, stateJson: string, summary?: string | null) => boolean;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  isReadOnly?: (() => boolean) | undefined;
  captureLiveSnapshot?: ((nodeId: string) => Promise<string | null> | null) | undefined;
  captureRasterSnapshot?: ((req: WidgetRasterCaptureRequest) => Promise<string | null>) | undefined;
  isCaptureBusy?: (() => boolean) | undefined;
  scheduleCaptureIdle?: ((cb: () => void) => () => void) | undefined;
  onWidgetsUpdated: (view: WidgetViewState) => void;
  onCommitUi: () => void;
}

export interface WidgetController {
  refresh(): void;
  activateNode(nodeId: string): boolean;
  activateAt(screenX: number, screenY: number): boolean;
  deactivate(capturedSnapshot?: string | null): void;
  handleSandboxMessage(nodeId: string, raw: unknown): boolean;
  handleTimeout(nodeId: string): void;
  noteActivity(): void;
  noteIdle(): void;
  reset(): void;
}

type ActiveWidgetSession = { kind: "none" } | { kind: "active"; widget: VisibleWidget; snapshotCommitted: boolean };

interface ControllerState {
  session: ActiveWidgetSession;
  sandboxNonce: number;
  resetNonce: number;
  erroredThisTurn: Set<string>;
  autoCapturedKeys: Set<string>;
  dirtySnapshotIds: Set<string>;
  inFlightLiveCaptures: Set<string>;
  captures: SerializedCaptureQueue<WidgetRasterCaptureRequest>;
  liveCaptureGen: number;
  budget: LiveWidgetBudget;
  lastVisibleById: Map<string, VisibleWidget>;
  deferredNewMounts: boolean;
}

function triggerLiveSnapshotCapture(deps: WidgetBridgeDeps, state: ControllerState, nodeId: string): boolean {
  if (state.inFlightLiveCaptures.has(nodeId)) return true;
  const pending = deps.captureLiveSnapshot?.(nodeId) ?? null;
  if (pending === null) return false;
  const gen = state.liveCaptureGen;
  state.inFlightLiveCaptures.add(nodeId);
  void pending
    .then((url) => {
      if (gen !== state.liveCaptureGen || state.erroredThisTurn.has(nodeId)) return;
      if (url && isSafeImageDataUrl(url)) {
        state.dirtySnapshotIds.delete(nodeId);
        deps.updateWidgetRuntime({ nodeId, snapshotDataUrl: url });
        deps.onCommitUi();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (gen === state.liveCaptureGen) state.inFlightLiveCaptures.delete(nodeId);
    });
  return true;
}

/** True when widget HTML depends on runtime JS or `<canvas>`, so a scriptless resting capture would blank it. */
export function widgetRequiresLiveCapture(html: string): boolean {
  return /<(?:script|canvas)\b/i.test(html);
}

function enqueueScriptlessRasterCapture(
  deps: WidgetBridgeDeps,
  state: ControllerState,
  widget: VisibleWidget,
): boolean {
  if (widget.untrusted === true) return false;
  const htmlForCapture = widget.html ?? deps.readWidgetHtml?.(widget.node_id) ?? "";
  if (!deps.captureRasterSnapshot || htmlForCapture.trim().length === 0) return false;
  if (widgetRequiresLiveCapture(htmlForCapture)) return false;
  const z = Math.max(0.01, widget.zoom);
  state.captures.enqueue(widget.node_id, {
    nodeId: widget.node_id,
    html: htmlForCapture,
    title: widget.title ?? widget.bundle_id,
    width: Math.max(32, Math.round(widget.screen_width / z)),
    height: Math.max(32, Math.round(widget.screen_height / z)),
  });
  return true;
}

function triggerAsyncRasterCapture(deps: WidgetBridgeDeps, state: ControllerState, widget: VisibleWidget): boolean {
  if (widget.untrusted === true) return false;
  if (triggerLiveSnapshotCapture(deps, state, widget.node_id)) return true;
  return enqueueScriptlessRasterCapture(deps, state, widget);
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
  const alreadyCommitted =
    state.session.kind === "active" &&
    state.session.widget.node_id === widget.node_id &&
    state.session.snapshotCommitted;
  if (alreadyCommitted || triggerAsyncRasterCapture(deps, state, widget) || hasWidgetSnapshot(widget)) return;
  const snap = synthesizeWidgetSnapshotDataUrl({
    title: widget.title ?? widget.bundle_id,
    summary: widget.summary,
    stateJson: widget.state_json,
  });
  deps.updateWidgetRuntime({ nodeId: widget.node_id, snapshotDataUrl: snap });
}

function widgetAutoCaptureKey(w: VisibleWidget): string | null {
  if (
    w.untrusted === true ||
    w.bundle_id === "app.frame" ||
    hasWidgetSnapshot(w) ||
    w.error_message ||
    !hasWidgetHtml(w)
  ) {
    return null;
  }
  return `${w.node_id}:${w.html_hash ?? w.html?.length ?? 0}`;
}

function captureMissingSnapshots(deps: WidgetBridgeDeps, state: ControllerState, visible: VisibleWidget[]): void {
  if (!deps.captureRasterSnapshot) return;
  for (const w of visible) {
    const key = widgetAutoCaptureKey(w);
    if (!key || state.autoCapturedKeys.has(key)) continue;
    state.autoCapturedKeys.add(key);
    triggerAsyncRasterCapture(deps, state, w);
  }
}

function captureEvictedSnapshots(deps: WidgetBridgeDeps, state: ControllerState, evictedIds: readonly string[]): void {
  for (const id of evictedIds) {
    const prev = state.lastVisibleById.get(id);
    if (state.erroredThisTurn.has(id) || prev?.untrusted === true) continue;
    // Always snapshot the live rendered GPU frame before unmount so animated/WebGL widgets
    // freeze cleanly on their current frame instead of reverting to stale or blank snapshots.
    if (triggerLiveSnapshotCapture(deps, state, id)) continue;
    if (!state.dirtySnapshotIds.has(id)) continue;
    if (prev) enqueueScriptlessRasterCapture(deps, state, prev);
  }
}

function captureIdleMissingLiveSnapshots(deps: WidgetBridgeDeps, state: ControllerState): void {
  for (const w of state.lastVisibleById.values()) {
    if (
      w.untrusted === true ||
      hasWidgetSnapshot(w) ||
      state.erroredThisTurn.has(w.node_id) ||
      !state.budget.has(w.node_id)
    ) {
      continue;
    }
    triggerLiveSnapshotCapture(deps, state, w.node_id);
  }
}

function reconcileLivePool(
  deps: WidgetBridgeDeps,
  state: ControllerState,
  visible: VisibleWidget[],
  active: VisibleWidget | null,
): ReadonlySet<string> {
  const { liveIds, evictedIds, deferredNewcomers } = state.budget.reconcile(visible, active?.node_id ?? null, {
    readOnly: deps.isReadOnly?.() ?? false,
    erroredIds: state.erroredThisTurn,
    deferNewMounts: deps.isCaptureBusy?.() ?? false,
  });
  state.deferredNewMounts = deferredNewcomers;
  captureEvictedSnapshots(deps, state, evictedIds);
  state.lastVisibleById = new Map(visible.map((w) => [w.node_id, w]));
  return liveIds;
}

function setActiveSnapshotCommitted(state: ControllerState, nodeId: string, committed: boolean): void {
  if (state.session.kind === "active" && state.session.widget.node_id === nodeId) {
    state.session.snapshotCommitted = committed;
  }
}

function clearActiveSessionError(deps: WidgetBridgeDeps, state: ControllerState, nodeId: string): void {
  if (state.session.kind !== "active" || state.session.widget.node_id !== nodeId) return;
  if (state.session.widget.error_message === null) return;
  deps.updateWidgetRuntime({ nodeId, errorMessage: "" });
  state.session.widget = { ...state.session.widget, error_message: null };
  refreshWidgets(deps, state);
  deps.onCommitUi();
}

function refreshWidgets(deps: WidgetBridgeDeps, state: ControllerState): void {
  const visible = deps.readVisibleWidgets();
  const active = deps.readActiveWidgetSession();
  if (state.session.kind === "active" && active?.node_id !== state.session.widget.node_id) {
    const prev = state.session.widget;
    if (visible.some((w) => w.node_id === prev.node_id)) commitSnapshotIfNeeded(deps, state, prev);
    state.session = active ? { kind: "active", widget: active, snapshotCommitted: false } : { kind: "none" };
    state.sandboxNonce += 1;
  } else if (state.session.kind === "active" && active !== null) {
    state.session.widget = active;
  } else if (state.session.kind === "none" && active !== null) {
    state.session = { kind: "active", widget: active, snapshotCommitted: false };
  }
  const liveIds = reconcileLivePool(deps, state, visible, active);
  captureMissingSnapshots(deps, state, visible);
  deps.onWidgetsUpdated({
    widgets: visible,
    active,
    nonce: state.sandboxNonce,
    resetNonce: state.resetNonce,
    liveIds,
  });
}

function failActiveWidget(deps: WidgetBridgeDeps, state: ControllerState, nodeId: string, message: string): void {
  state.erroredThisTurn.add(nodeId);
  deps.updateWidgetRuntime({ nodeId, errorMessage: message });
  if (state.session.kind === "active" && state.session.widget.node_id === nodeId) {
    deps.endWidgetInteraction();
    state.session = { kind: "none" };
  }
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
    clearActiveSessionError(deps, state, nodeId);
    return true;
  }
  if (msg.type === "widgetState") {
    state.budget.touch(nodeId);
    setActiveSnapshotCommitted(state, nodeId, false);
    state.dirtySnapshotIds.add(nodeId);
    deps.updateWidgetState(nodeId, msg.stateJson, msg.summary ?? null);
    refreshWidgets(deps, state);
    deps.onCommitUi();
    return true;
  }
  if (msg.type === "snapshot") {
    state.budget.touch(nodeId);
    setActiveSnapshotCommitted(state, nodeId, true);
    state.dirtySnapshotIds.delete(nodeId);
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
  resetNonce: number;
  liveIds: ReadonlySet<string>;
}

export const EMPTY_WIDGET_VIEW: WidgetViewState = {
  widgets: [],
  active: null,
  nonce: 0,
  resetNonce: 0,
  liveIds: new Set(),
};

export interface WidgetLayerActions {
  onMessage: (nodeId: string, raw: unknown) => boolean;
  onTimeout: (nodeId: string) => void;
  onDone: () => void;
}

function finishActivateWidget(deps: WidgetBridgeDeps, state: ControllerState, session: VisibleWidget | null): boolean {
  if (session === null) return false;
  state.erroredThisTurn.delete(session.node_id);
  if (state.session.kind === "none" || state.session.widget.node_id === session.node_id) {
    state.session = { kind: "active", widget: session, snapshotCommitted: false };
    state.sandboxNonce += 1;
  }
  refreshWidgets(deps, state);
  deps.onCommitUi();
  return true;
}

function createControllerState(deps: WidgetBridgeDeps): ControllerState {
  const state: ControllerState = {
    session: { kind: "none" },
    sandboxNonce: 0,
    resetNonce: 0,
    erroredThisTurn: new Set<string>(),
    autoCapturedKeys: new Set<string>(),
    dirtySnapshotIds: new Set<string>(),
    inFlightLiveCaptures: new Set<string>(),
    captures: createSerializedCaptureQueue<WidgetRasterCaptureRequest>(
      async (nodeId, req, isStale) => {
        const url = deps.captureRasterSnapshot ? await deps.captureRasterSnapshot(req) : null;
        if (isStale() || state.erroredThisTurn.has(nodeId)) return;
        if (url && isSafeImageDataUrl(url)) {
          state.dirtySnapshotIds.delete(nodeId);
          deps.updateWidgetRuntime({ nodeId, snapshotDataUrl: url });
          deps.onCommitUi();
        } else if (deps.isCaptureBusy?.()) {
          state.captures.enqueue(nodeId, req);
        }
      },
      { isBusy: deps.isCaptureBusy, scheduleIdle: deps.scheduleCaptureIdle },
    ),
    liveCaptureGen: 0,
    budget: new LiveWidgetBudget(),
    lastVisibleById: new Map(),
    deferredNewMounts: false,
  };
  return state;
}

/** Coordinate budgeted live widget mounting, postMessage state sync, snapshots, and fault isolation. */
export function createWidgetController(deps: WidgetBridgeDeps): WidgetController {
  const state = createControllerState(deps);

  return {
    refresh: () => refreshWidgets(deps, state),
    activateNode: (nodeId) => finishActivateWidget(deps, state, deps.beginWidgetInteraction?.(nodeId) ?? null),
    activateAt: (screenX, screenY) =>
      finishActivateWidget(deps, state, deps.beginWidgetInteractionAt(screenX, screenY)),
    deactivate(capturedSnapshot) {
      const active = state.session.kind === "active" ? state.session.widget : deps.readActiveWidgetSession();
      if (active !== null) commitSnapshotIfNeeded(deps, state, active, capturedSnapshot);
      deps.endWidgetInteraction();
      state.session = { kind: "none" };
      state.sandboxNonce += 1;
      refreshWidgets(deps, state);
      deps.onCommitUi();
    },
    handleSandboxMessage: (nodeId, raw) => handleWidgetMessage(deps, state, nodeId, raw),
    handleTimeout: (nodeId) => failActiveWidget(deps, state, nodeId, "Widget timed out before becoming ready"),
    noteActivity: () => state.captures.defer(),
    noteIdle() {
      state.captures.resume();
      if (state.deferredNewMounts && !(deps.isCaptureBusy?.() ?? false)) refreshWidgets(deps, state);
      if (!(deps.isCaptureBusy?.() ?? false)) captureIdleMissingLiveSnapshots(deps, state);
    },
    reset() {
      state.session = { kind: "none" };
      state.erroredThisTurn.clear();
      state.autoCapturedKeys.clear();
      state.dirtySnapshotIds.clear();
      state.inFlightLiveCaptures.clear();
      state.captures.reset();
      state.liveCaptureGen += 1;
      state.budget.reset();
      state.lastVisibleById.clear();
      state.deferredNewMounts = false;
      state.sandboxNonce += 1;
      state.resetNonce += 1;
    },
  };
}
