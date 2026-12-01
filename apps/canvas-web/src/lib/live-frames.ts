/**
 * Host-injected Electron Live App Frame contract (`bundle_id === "app.frame"`).
 * Zero Electron imports in `@context/canvas-web` — plain Web/Safari/iPad safely omit this bridge
 * and render the CRDT-synced Retina `snapshot_data_url` automatically.
 */

export const LIVE_APP_FRAME_BUNDLE_ID = "app.frame";
export const LIVE_WIDGET_SANDBOX_URL = "widget://sandbox";

export interface LiveAppFrameSpec {
  readonly frameId: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly active: boolean;
  /** Full sandboxed HTML document for offscreen HTML widgets (`url === "widget://sandbox"`). */
  readonly html?: string | undefined;
  readonly htmlHash?: string | undefined;
  readonly stateJson?: string | undefined;
}

export interface LiveAppFrameBitmap {
  readonly frameId: string;
  readonly width: number;
  readonly height: number;
  /** Raw BGRA8 pixel buffer from Electron `NativeImage.toBitmap()` (uploaded natively to `bgra8unorm`). */
  readonly bgra: Uint8Array;
  readonly seq: number;
}

export type LiveAppFramePhase = "loading" | "live" | "offline" | "error";

export interface LiveAppFrameStatus {
  readonly frameId: string;
  readonly url: string;
  readonly phase: LiveAppFramePhase;
  readonly title?: string | undefined;
  readonly error?: string | undefined;
}

export type LiveAppFrameInputEvent =
  | {
      type: "mouseDown" | "mouseUp" | "mouseMove";
      x: number;
      y: number;
      button?: "left" | "middle" | "right" | undefined;
      clickCount?: number | undefined;
    }
  | { type: "mouseWheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "keyDown" | "keyUp" | "char"; keyCode: string; modifiers?: string[] | undefined };

export interface LiveAppFrameLintIssue {
  readonly severity: "error" | "warn";
  readonly kind: "overflow" | "broken-image" | "tiny-text" | "missing-label" | "console-error";
  readonly message: string;
  readonly selector?: string | undefined;
}

export interface LiveAppFrameLintReport {
  readonly url: string;
  readonly title: string;
  readonly issues: readonly LiveAppFrameLintIssue[];
  readonly metrics: {
    readonly horizontalOverflowPx: number;
    readonly brokenImages: number;
    readonly tinyTextCount: number;
    readonly consoleErrors: number;
  };
}

export interface LiveAppFrameBridge {
  syncFrames(specs: readonly LiveAppFrameSpec[]): void;
  onFramePaint(cb: (frame: LiveAppFrameBitmap) => void): () => void;
  onFrameStatus(cb: (status: LiveAppFrameStatus) => void): () => void;
  onWidgetMessage?: (cb: (msg: { frameId: string; payload: unknown }) => void) => () => void;
  sendInput(frameId: string, event: LiveAppFrameInputEvent): void;
  reload(frameId: string): void;
  captureSnapshot(frameId: string): Promise<string | null>;
  inspectDesign(frameId: string): Promise<LiveAppFrameLintReport | null>;
  disposeAll(): void;
}

export interface LiveAppFrameViewportPreset {
  readonly id: "phone" | "ipad" | "desktop";
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const LIVE_FRAME_VIEWPORT_PRESETS: readonly LiveAppFrameViewportPreset[] = [
  { id: "phone", label: "390", width: 390, height: 844 },
  { id: "ipad", label: "820", width: 820, height: 1180 },
  { id: "desktop", label: "1280", width: 1280, height: 800 },
];

export interface LiveAppFramePersistedLint {
  readonly checkedAt: string;
  readonly issueCount: number;
  readonly issues: readonly LiveAppFrameLintIssue[];
}

export interface LiveAppFrameState {
  url: string;
  viewport?: { width: number; height: number } | undefined;
  lint?: LiveAppFramePersistedLint | undefined;
}

/** Build a concise human- and MCP-readable summary string for a Live App Frame after DOM linting. */
export function buildLiveFrameLintSummary(url: string, report: LiveAppFrameLintReport): string {
  const count = report.issues.length;
  if (count === 0) return `${url} · design lint clean`;
  const preview = report.issues
    .slice(0, 2)
    .map((i) => i.message)
    .join("; ");
  return `${url} · ${count} lint issue${count === 1 ? "" : "s"}: ${preview}`.slice(0, 240);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Validate that a Live App Frame URL is an allowed `http://localhost` / loopback or `https://` URL. */
export function isAllowedLiveFrameUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

/** Normalize user-typed dev server URLs (e.g. `localhost:5175` -> `http://localhost:5175`). */
export function normalizeLiveFrameUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/^(?:javascript|vbscript|data|file|chrome|app):/i.test(trimmed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;
  return isAllowedLiveFrameUrl(withScheme) ? withScheme : null;
}

function asViewportDim(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) && val >= 120 ? Math.round(val) : null;
}

function parseViewport(raw: unknown): { width: number; height: number } | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const width = asViewportDim(rec.width);
  const height = asViewportDim(rec.height);
  return width !== null && height !== null ? { width, height } : undefined;
}

/** Parse persisted `state_json` from a `bundle_id === "app.frame"` widget node. */
export function parseLiveFrameState(stateJson: string): LiveAppFrameState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stateJson) as unknown;
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const url = typeof rec.url === "string" ? rec.url.trim() : "";
  if (!isAllowedLiveFrameUrl(url)) return null;
  const viewport = parseViewport(rec.viewport);
  return viewport ? { url, viewport } : { url };
}

export function isLiveAppFrameWidget(widget: { bundle_id: string }): boolean {
  return widget.bundle_id === LIVE_APP_FRAME_BUNDLE_ID;
}
