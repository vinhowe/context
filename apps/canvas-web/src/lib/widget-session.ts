import {
  isSafeImageDataUrl,
  parseWidgetPostMessage,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "./wasm/widget-types.ts";
import {
  WIDGET_CSP,
  buildWidgetSrcdoc,
  formatWidgetStatePreview,
  parseWidgetStateJson,
  synthesizeWidgetSnapshotDataUrl,
} from "./widget-srcdoc.ts";

export {
  WIDGET_CSP,
  buildWidgetSrcdoc,
  formatWidgetStatePreview,
  parseWidgetStateJson,
  synthesizeWidgetSnapshotDataUrl,
};

interface WidgetWatchdog {
  arm(): void;
  disarm(): void;
  isArmed(): boolean;
}

/** Create a timeout watchdog to isolate unresponsive or hung sandboxed widgets. */
export function createWidgetWatchdog(timeoutMs: number, onTimeout: () => void): WidgetWatchdog {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    arm() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onTimeout();
      }, timeoutMs);
    },
    disarm() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isArmed: () => timer !== null,
  };
}

interface WidgetBridgeDeps {
  readVisibleWidgets: () => VisibleWidget[];
  readActiveWidgetSession: () => VisibleWidget | null;
  beginWidgetInteractionAt: (screenX: number, screenY: number) => VisibleWidget | null;
  endWidgetInteraction: () => void;
  updateWidgetState: (nodeId: string, stateJson: string, summary?: string | null) => boolean;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
  onWidgetsUpdated: (visible: VisibleWidget[], active: VisibleWidget | null, nonce: number) => void;
  onCommitUi: () => void;
}

interface WidgetController {
  refresh(): void;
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
  if (state.sessionSnapshotSet) return;
  const snap = synthesizeWidgetSnapshotDataUrl({
    title: widget.title ?? widget.bundle_id,
    summary: widget.summary,
    stateJson: widget.state_json,
  });
  deps.updateWidgetRuntime({ nodeId: widget.node_id, snapshotDataUrl: snap });
}

function refreshWidgets(deps: WidgetBridgeDeps, state: ControllerState): void {
  const visible = deps.readVisibleWidgets();
  const active = deps.readActiveWidgetSession();
  if (state.lastActive !== null && active?.node_id !== state.lastActive.node_id) {
    const lastStillPresent = visible.some((w) => w.node_id === state.lastActive?.node_id);
    if (lastStillPresent) {
      commitSnapshotIfNeeded(deps, state, state.lastActive);
    }
    state.sessionSnapshotSet = false;
    state.sandboxNonce += 1;
  }
  state.lastActive = active;
  deps.onWidgetsUpdated(visible, active, state.sandboxNonce);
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
}

export const EMPTY_WIDGET_VIEW: WidgetViewState = {
  widgets: [],
  active: null,
  nonce: 0,
};

export interface WidgetLayerActions {
  onMessage: (nodeId: string, raw: unknown) => boolean;
  onTimeout: (nodeId: string) => void;
  onDone: () => void;
}

interface WidgetBridgeLike {
  readVisibleWidgets(viewportW: number, viewportH: number): VisibleWidget[];
  readActiveWidgetSession(): VisibleWidget | null;
  beginWidgetInteractionAt(screenX: number, screenY: number): VisibleWidget | null;
  endWidgetInteraction(): void;
  updateWidgetState(nodeId: string, stateJson: string, summary?: string | null): boolean;
  updateWidgetRuntime(commit: WidgetRuntimeCommit): boolean;
}

/** Bind a `WidgetController` directly to reactive canvas bridge & viewport getters. */
export function bindWidgetController(opts: {
  getBridge: () => WidgetBridgeLike | null;
  getViewport: () => { width: number; height: number } | null;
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
    beginWidgetInteractionAt: (sx, sy) => opts.getBridge()?.beginWidgetInteractionAt(sx, sy) ?? null,
    endWidgetInteraction: () => opts.getBridge()?.endWidgetInteraction(),
    updateWidgetState: (id, json, summary) => opts.getBridge()?.updateWidgetState(id, json, summary) ?? false,
    updateWidgetRuntime: (commit) => opts.getBridge()?.updateWidgetRuntime(commit) ?? false,
    onWidgetsUpdated: (widgets, active, nonce) => opts.onViewChange({ widgets, active, nonce }),
    onCommitUi: opts.onCommitUi,
  });
}

/** Coordinate single-sandbox widget activation, postMessage state sync, snapshots, and fault isolation. */
export function createWidgetController(deps: WidgetBridgeDeps): WidgetController {
  const state: ControllerState = {
    lastActive: null,
    sandboxNonce: 0,
    sessionSnapshotSet: false,
    erroredThisTurn: new Set<string>(),
  };

  return {
    refresh: () => refreshWidgets(deps, state),
    activateAt(screenX, screenY) {
      const session = deps.beginWidgetInteractionAt(screenX, screenY);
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
    },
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
      state.sandboxNonce += 1;
    },
  };
}
