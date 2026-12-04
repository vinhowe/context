import { getCanvasClientDelegates } from "./client-delegates.ts";

export interface VisibleWidget {
  node_id: string;
  bundle_id: string;
  title: string | null;
  html: string | null;
  html_hash?: number | null | undefined;
  state_json: string;
  snapshot_data_url: string | null;
  has_snapshot?: boolean | undefined;
  summary: string | null;
  error_message: string | null;
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  rotation_rad: number;
  zoom: number;
  is_selected: boolean;
  is_interacting: boolean;
  is_paused?: boolean | undefined;
  untrusted?: boolean | undefined;
}

/** True when a projected widget has non-empty HTML content (either cached hash or inline string). */
export function hasWidgetHtml(w: Pick<VisibleWidget, "html_hash" | "html">): boolean {
  return (typeof w.html_hash === "number" && w.html_hash > 0) || Boolean(w.html?.trim());
}

const RASTER_SNAPSHOT_PREFIX = /^data:image\/(?:png|jpeg|webp|avif);base64,/i;

/** True when a projected widget already has a renderable raster snapshot persisted in Rust. */
export function hasWidgetSnapshot(w: Pick<VisibleWidget, "has_snapshot" | "snapshot_data_url">): boolean {
  return (
    w.has_snapshot === true ||
    (typeof w.snapshot_data_url === "string" && RASTER_SNAPSHOT_PREFIX.test(w.snapshot_data_url))
  );
}

export interface WidgetRuntimeCommit {
  nodeId: string;
  snapshotDataUrl?: string | null | undefined;
  errorMessage?: string | null | undefined;
}

export type WidgetPostMessage =
  | { type: "ready" }
  | { type: "widgetState"; stateJson: string; summary?: string | undefined }
  | { type: "snapshot"; dataUrl: string }
  | { type: "error"; message: string };

const MAX_WIDGET_SNAPSHOT_BYTES = 512 * 1024;
const MAX_WIDGET_STATE_BYTES = 256 * 1024;
const MAX_WIDGET_ERROR_CHARS = 240;
const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(raw: string): number {
  return UTF8_ENCODER.encode(raw).byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const SAFE_RASTER_HEADERS = new Set([
  "data:image/png;base64",
  "data:image/jpeg;base64",
  "data:image/webp;base64",
  "data:image/avif;base64",
]);
const EVENT_HANDLER_ATTR_RE = /(?:^|[^a-z0-9_-])on[a-z]+\s*=/i;

function safePercentDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%[0-9a-f]{2}/gi, (hex) => String.fromCharCode(Number.parseInt(hex.slice(1), 16)));
  }
}

const BLOCKED_SVG_TOKENS = [
  "<script",
  "<foreignobject",
  "<iframe",
  "<object",
  "<embed",
  "<use",
  "<set",
  "<animate",
  "xmlns:",
  "&#",
  "javascript:",
  "vbscript:",
  "data:text/html",
  "text/html",
];

const XML_NS_PREFIX_TAG_RE = /<\/?[a-z0-9_-]+:/i;

function isSafeSvgFragment(lower: string): boolean {
  return (
    !BLOCKED_SVG_TOKENS.some((token) => lower.includes(token)) &&
    !XML_NS_PREFIX_TAG_RE.test(lower) &&
    !EVENT_HANDLER_ATTR_RE.test(lower)
  );
}

function isSafeInlineSvgHeader(headerLower: string): boolean {
  const parts = headerLower.split(";").map((part) => part.trim());
  if (parts[0] !== "data:image/svg+xml") return false;
  return parts.slice(1).every((param) => !param.includes("base64") && (param === "charset=utf-8" || param === "utf8"));
}

function hasSafeSvgPayload(payload: string): boolean {
  if (!isSafeSvgFragment(payload.toLowerCase())) return false;
  let cur = payload;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = safePercentDecode(cur);
    if (next === cur) break;
    if (!isSafeSvgFragment(next.toLowerCase())) return false;
    cur = next;
  }
  return true;
}

/** Validate that a widget snapshot data URL is a safe, bounded PNG/JPEG/WEBP or non-script inline SVG payload. */
export function isSafeImageDataUrl(url: string): boolean {
  const wasmCheck = getCanvasClientDelegates().isSafeWidgetSnapshotUrl;
  if (wasmCheck) return wasmCheck(url);
  if (url.length === 0 || utf8ByteLength(url) > MAX_WIDGET_SNAPSHOT_BYTES) {
    return false;
  }
  const comma = url.indexOf(",");
  if (comma <= 0 || comma === url.length - 1) {
    return false;
  }
  const headerLower = url.slice(0, comma).toLowerCase();
  const payload = url.slice(comma + 1);
  if (SAFE_RASTER_HEADERS.has(headerLower)) {
    return /^[A-Za-z0-9+/=]+$/.test(payload);
  }
  return isSafeInlineSvgHeader(headerLower) && hasSafeSvgPayload(payload);
}

function parseStateObjectJson(value: unknown): string | null {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return null;
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === "string" && utf8ByteLength(encoded) <= MAX_WIDGET_STATE_BYTES ? encoded : null;
  } catch {
    return null;
  }
}

function extractWidgetStateJson(raw: Record<string, unknown>): string | null {
  const rawStateJson = asString(raw.stateJson);
  if (rawStateJson === null) return parseStateObjectJson(raw.state);
  if (utf8ByteLength(rawStateJson) > MAX_WIDGET_STATE_BYTES) return null;
  try {
    JSON.parse(rawStateJson);
    return rawStateJson;
  } catch {
    return null;
  }
}

function parseStatePostMessage(raw: Record<string, unknown>): WidgetPostMessage | null {
  const stateJson = extractWidgetStateJson(raw);
  if (stateJson === null) return null;
  const summaryTrimmed = asString(raw.summary)?.trim() ?? "";
  const summary = summaryTrimmed.length > 0 ? summaryTrimmed : undefined;
  return { type: "widgetState", stateJson, summary };
}

function parseErrorPostMessage(raw: Record<string, unknown>): WidgetPostMessage {
  const msg = asString(raw.message)?.trim() ?? "";
  const message = msg.length > 0 ? Array.from(msg).slice(0, MAX_WIDGET_ERROR_CHARS).join("") : "Widget runtime error";
  return { type: "error", message };
}

function parseSnapshotOrErrorMessage(kind: string, raw: Record<string, unknown>): WidgetPostMessage | null {
  if (kind === "snapshot") {
    const dataUrl = asString(raw.dataUrl);
    return dataUrl !== null && isSafeImageDataUrl(dataUrl) ? { type: "snapshot", dataUrl } : null;
  }
  return kind === "error" ? parseErrorPostMessage(raw) : null;
}

function pickStateMessageWireFields(kind: string, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { type: kind };
  if (typeof raw.stateJson === "string") out.stateJson = raw.stateJson;
  else if (raw.state !== undefined) out.state = raw.state;
  if (typeof raw.summary === "string") out.summary = raw.summary;
  return out;
}

function pickWidgetMessageWireFields(kind: string, raw: Record<string, unknown>): Record<string, unknown> {
  if (kind === "widgetState" || kind === "state") return pickStateMessageWireFields(kind, raw);
  if (kind === "snapshot") {
    return typeof raw.dataUrl === "string" ? { type: "snapshot", dataUrl: raw.dataUrl } : { type: "snapshot" };
  }
  if (kind === "error") {
    return typeof raw.message === "string" ? { type: "error", message: raw.message } : { type: "error" };
  }
  return { type: kind };
}

function parseWidgetPostMessageViaWasm(
  kind: string,
  raw: Record<string, unknown>,
  wasmParse: (rawJson: string) => string,
): WidgetPostMessage | null {
  let encoded: string;
  try {
    encoded = JSON.stringify(pickWidgetMessageWireFields(kind, raw));
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(wasmParse(encoded)) as WidgetPostMessage | null;
    if (parsed?.type === "widgetState") {
      return { type: "widgetState", stateJson: parsed.stateJson, summary: parsed.summary };
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Parse and validate an untrusted `postMessage` payload from a sandboxed widget iframe. */
export function parseWidgetPostMessage(raw: unknown): WidgetPostMessage | null {
  if (!isRecord(raw)) return null;
  const kind = asString(raw.type);
  if (kind === null) return null;
  const wasmParse = getCanvasClientDelegates().parseWidgetPostMessageJson;
  if (wasmParse) return parseWidgetPostMessageViaWasm(kind, raw, wasmParse);
  if (kind === "ready") return { type: "ready" };
  if (kind === "widgetState" || kind === "state") return parseStatePostMessage(raw);
  return parseSnapshotOrErrorMessage(kind, raw);
}

interface WidgetStrings {
  node_id: string;
  bundle_id: string;
  state_json: string;
  title: string | null;
  html: string | null;
  html_hash?: number | null | undefined;
  snapshot_data_url: string | null;
  has_snapshot?: boolean | undefined;
  summary: string | null;
  error_message: string | null;
}

interface WidgetMetrics {
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  rotation_rad: number;
  zoom: number;
  is_selected: boolean;
  is_interacting: boolean;
  is_paused?: boolean | undefined;
  untrusted?: boolean | undefined;
}

function asOptionalHash(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseWidgetDisplayStrings(raw: Record<string, unknown>) {
  const title = asNullableString(raw.title ?? null);
  const html = asNullableString(raw.html ?? null);
  const summary = asNullableString(raw.summary ?? null);
  const htmlHash = asOptionalHash(raw.html_hash);
  if (title === undefined || html === undefined || summary === undefined) return null;
  return { title, html, ...(htmlHash !== undefined ? { html_hash: htmlHash } : {}), summary };
}

function parseWidgetRuntimeStrings(raw: Record<string, unknown>) {
  const snapshotDataUrl = asNullableString(raw.snapshot_data_url ?? null);
  const errorMessage = asNullableString(raw.error_message ?? null);
  if (snapshotDataUrl === undefined || errorMessage === undefined) return null;
  const hasSnapshot = typeof raw.has_snapshot === "boolean" ? raw.has_snapshot : undefined;
  return {
    snapshot_data_url: snapshotDataUrl,
    ...(hasSnapshot !== undefined ? { has_snapshot: hasSnapshot } : {}),
    error_message: errorMessage,
  };
}

function parseWidgetStrings(raw: Record<string, unknown>): WidgetStrings | null {
  const nodeId = asString(raw.node_id);
  const bundleId = asString(raw.bundle_id);
  const stateJson = asString(raw.state_json);
  const display = parseWidgetDisplayStrings(raw);
  const runtime = parseWidgetRuntimeStrings(raw);
  if (nodeId === null || bundleId === null || stateJson === null || display === null || runtime === null) {
    return null;
  }
  return { node_id: nodeId, bundle_id: bundleId, state_json: stateJson, ...display, ...runtime };
}

function parseWidgetMetrics(raw: Record<string, unknown>): WidgetMetrics | null {
  const screenX = asFiniteNumber(raw.screen_x);
  const screenY = asFiniteNumber(raw.screen_y);
  const screenWidth = asFiniteNumber(raw.screen_width);
  const screenHeight = asFiniteNumber(raw.screen_height);
  const rotationRad = asFiniteNumber(raw.rotation_rad);
  const zoom = asFiniteNumber(raw.zoom);
  if (screenX === null || screenY === null || screenWidth === null || screenHeight === null) return null;
  if (rotationRad === null || zoom === null) return null;
  if (typeof raw.is_selected !== "boolean" || typeof raw.is_interacting !== "boolean") return null;
  return {
    screen_x: screenX,
    screen_y: screenY,
    screen_width: screenWidth,
    screen_height: screenHeight,
    rotation_rad: rotationRad,
    zoom,
    is_selected: raw.is_selected,
    is_interacting: raw.is_interacting,
    is_paused: raw.is_paused === true,
    ...(raw.untrusted === true ? { untrusted: true } : {}),
  };
}

function parseVisibleWidget(raw: unknown): VisibleWidget | null {
  if (!isRecord(raw)) return null;
  const strings = parseWidgetStrings(raw);
  const metrics = parseWidgetMetrics(raw);
  if (strings === null || metrics === null) return null;
  return { ...strings, ...metrics };
}

/** Validate a JSON array returned from WASM `visibleWidgetsJson`. */
export function parseVisibleWidgets(raw: unknown): VisibleWidget[] {
  if (!Array.isArray(raw)) return [];
  const out: VisibleWidget[] = [];
  for (const item of raw) {
    const parsed = parseVisibleWidget(item);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

/** Validate a JSON object or null returned from WASM `activeWidgetSessionJson` / `beginWidgetInteraction*`. */
export function parseActiveWidgetSession(raw: unknown): VisibleWidget | null {
  return raw === null ? null : parseVisibleWidget(raw);
}
