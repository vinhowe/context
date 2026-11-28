import {
  isSafeImageDataUrl,
  parseWidgetPostMessage,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "./wasm/widget-types.ts";

export const WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none';";

interface BuildWidgetSrcdocArgs {
  html: string;
  stateJson: string;
  widgetId: string;
  title?: string | null | undefined;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeInlineJson(raw: string): string {
  return raw
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function normalizeStateJson(stateJson: string): string {
  try {
    const parsed: unknown = JSON.parse(stateJson);
    const reserialized = JSON.stringify(parsed);
    return typeof reserialized === "string" ? escapeInlineJson(reserialized) : "{}";
  } catch {
    return "{}";
  }
}

function nonEmptyOr(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : fallback;
}

function buildBootstrapScript(widgetId: string, stateJson: string): string {
  const safeId = escapeInlineJson(JSON.stringify(widgetId));
  const safeState = normalizeStateJson(stateJson);
  return `<script>(function(){var bootFailed=false;window.__WIDGET_ID__=${safeId};window.__WIDGET_STATE__=${safeState};function post(p){try{window.parent.postMessage(p,"*");}catch(_e){}}window.widgetBridge={setState:function(s,sum){post({type:"widgetState",state:s,summary:sum});},reportSnapshot:function(u){post({type:"snapshot",dataUrl:u});},reportError:function(m){bootFailed=true;post({type:"error",message:String(m||"Widget error")});}};window.addEventListener("error",function(ev){bootFailed=true;post({type:"error",message:(ev&&ev.message)||"Widget script error"});});window.addEventListener("unhandledrejection",function(ev){bootFailed=true;var r=ev&&ev.reason;post({type:"error",message:r?String(r.message||r):"Unhandled rejection"});});window.addEventListener("message",function(ev){if(!ev||!ev.data||ev.data.type!=="captureSnapshot")return;var svg=document.querySelector("svg");if(svg&&typeof XMLSerializer!=="undefined"){var xml=new XMLSerializer().serializeToString(svg);if(xml.toLowerCase().indexOf("<script")===-1){post({type:"snapshot",dataUrl:"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(xml)});}}});window.addEventListener("DOMContentLoaded",function(){if(!bootFailed){post({type:"ready"});}});})();</script>`;
}

/** Build an offline-safe, CSP-locked HTML5 `srcdoc` document for a single sandboxed widget. */
export function buildWidgetSrcdoc(args: BuildWidgetSrcdocArgs): string {
  const titleText = escapeHtml(nonEmptyOr(args.title, "Widget"));
  const bodyHtml = args.html.trim().length > 0 ? args.html : `<div class="empty">${titleText}</div>`;
  const bootstrap = buildBootstrapScript(args.widgetId, args.stateJson);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}"><title>${titleText}</title><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;background:#fff;color:#18181b}.empty{display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:13px;color:#71717a}@media(prefers-color-scheme:dark){html,body{background:#18181b;color:#f4f4f5}.empty{color:#a1a1aa}}</style>${bootstrap}</head><body>${bodyHtml}</body></html>`;
}

function formatScalarPreview(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

/** Format a concise, single-line summary from widget JSON state for declarative previews. */
export function formatWidgetStatePreview(stateJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stateJson) as unknown;
  } catch {
    return "";
  }
  if (typeof parsed === "string") return parsed.trim().slice(0, 80);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "";
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (pairs.length >= 3) break;
    const scalar = formatScalarPreview(v);
    pairs.push(scalar !== null ? `${k}=${scalar}` : k);
  }
  return pairs.join(", ").slice(0, 80);
}

/** Synthesize a deterministic, script-free SVG data-URL snapshot when a widget deactivates. */
export function synthesizeWidgetSnapshotDataUrl(opts: {
  title: string;
  summary?: string | null | undefined;
  stateJson: string;
}): string {
  const safeTitle = escapeHtml(nonEmptyOr(opts.title, "Widget").slice(0, 42));
  const summaryTrimmed = opts.summary?.trim() ?? "";
  const preview = formatWidgetStatePreview(opts.stateJson);
  const subtitleRaw = summaryTrimmed.length > 0 ? summaryTrimmed : preview.length > 0 ? preview : "Interactive widget";
  const safeSub = escapeHtml(subtitleRaw.slice(0, 56));
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
    '<rect x="1" y="1" width="318" height="198" rx="12" fill="#fafafa" stroke="#e4e4e7"/>' +
    `<text x="20" y="38" font-family="system-ui,-apple-system,sans-serif" font-size="14" font-weight="600" fill="#18181b">${safeTitle}</text>` +
    `<text x="20" y="64" font-family="system-ui,-apple-system,sans-serif" font-size="12" fill="#71717a">${safeSub}</text>` +
    "</svg>";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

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
  const active = deps.readActiveWidgetSession();
  if (state.lastActive !== null && active?.node_id !== state.lastActive.node_id) {
    commitSnapshotIfNeeded(deps, state, state.lastActive);
    state.sessionSnapshotSet = false;
    state.sandboxNonce += 1;
  }
  state.lastActive = active;
  deps.onWidgetsUpdated(deps.readVisibleWidgets(), active, state.sandboxNonce);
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
      state.sessionSnapshotSet = false;
      state.lastActive = session;
      state.sandboxNonce += 1;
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
