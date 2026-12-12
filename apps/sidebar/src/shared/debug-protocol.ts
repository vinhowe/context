// Wire protocol for the always-on Context.app Unix-domain-socket debug daemon.
// Shared between the Electron main-process daemon (`src/main/debug-daemon.ts`) and the
// MCP client/server (`src/debug-mcp/`). Every incoming payload starts as `unknown` and is
// strictly validated here before execution.
import type { Breadcrumb, BuildMeta } from "./crashes";

export const DEBUG_PROTOCOL_VERSION = 1 as const;
export const MAX_REQUEST_BYTES = 262_144; // 256 KiB per NDJSON request line
export const MAX_RESPONSE_BYTES = 8_388_608; // 8 MiB per NDJSON response line
export const MAX_EVAL_RESULT_BYTES = 262_144; // 256 KiB JSON-serialized eval return
export const DEFAULT_EVAL_TIMEOUT_MS = 5_000;
const MAX_EVAL_TIMEOUT_MS = 10_000;
export const DEFAULT_CONSOLE_LIMIT = 100;
const MAX_CONSOLE_LIMIT = 500;
export const DEFAULT_DOM_LIMIT = 40;
const MAX_DOM_LIMIT = 120;
export const DEFAULT_LAYOUT_LIMIT = 60;
const MAX_LAYOUT_LIMIT = 200;

export type DebugErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_REQUEST"
  | "UNKNOWN_METHOD"
  | "TARGET_NOT_FOUND"
  | "FORBIDDEN_TARGET"
  | "PRIVATE_MODE_ACTIVE"
  | "TIMEOUT"
  | "PAYLOAD_TOO_LARGE"
  | "EVAL_ERROR"
  | "INTERNAL_ERROR";

export type DebugLogLevel = "debug" | "info" | "warn" | "error";

export type DebugMethod =
  "ping" | "targets" | "console" | "diag" | "state" | "dom" | "layout" | "screenshot" | "eval" | "audit";

interface DebugTargetSelector {
  /** Target role or id (e.g. "context", "sidebar", "writing", "task-manager", or numeric webContentsId string). */
  readonly target?: string | undefined;
}

export interface DebugConsoleParams extends DebugTargetSelector {
  readonly level?: DebugLogLevel | undefined;
  readonly sinceMs?: number | undefined;
  readonly limit?: number | undefined;
  readonly search?: string | undefined;
  readonly includeMain?: boolean | undefined;
}

export interface DebugDomParams extends DebugTargetSelector {
  readonly selector?: string | undefined;
  readonly limit?: number | undefined;
  readonly includeStyles?: boolean | undefined;
}

export interface DebugLayoutParams extends DebugTargetSelector {
  readonly selector: string;
  readonly limit?: number | undefined;
  readonly measureGaps?: boolean | undefined;
}

export interface DebugScreenshotParams extends DebugTargetSelector {
  readonly colorScheme?: "light" | "dark" | undefined;
  readonly fullPage?: boolean | undefined;
}

export interface DebugEvalParams extends DebugTargetSelector {
  readonly expression: string;
  readonly timeoutMs?: number | undefined;
}

interface DebugAuditParams {
  readonly limit?: number | undefined;
}

export type DebugMethodParamsMap = {
  ping: Record<string, never>;
  targets: Record<string, never>;
  console: DebugConsoleParams;
  diag: Record<string, never>;
  state: DebugTargetSelector;
  dom: DebugDomParams;
  layout: DebugLayoutParams;
  screenshot: DebugScreenshotParams;
  eval: DebugEvalParams;
  audit: DebugAuditParams;
};

export interface DebugRequestEnvelope<M extends DebugMethod = DebugMethod> {
  readonly v: typeof DEBUG_PROTOCOL_VERSION;
  readonly id: string;
  readonly token: string;
  readonly method: M;
  readonly params: DebugMethodParamsMap[M];
}

interface DebugErrorBody {
  readonly code: DebugErrorCode;
  readonly message: string;
}

export type DebugResponseEnvelope<T = unknown> =
  | { readonly v: typeof DEBUG_PROTOCOL_VERSION; readonly id: string; readonly ok: true; readonly result: T }
  | {
      readonly v: typeof DEBUG_PROTOCOL_VERSION;
      readonly id: string;
      readonly ok: false;
      readonly error: DebugErrorBody;
    };

export interface DebugPingResult {
  readonly pid: number;
  readonly uptimeMs: number;
  readonly platform: string;
  readonly arch: string;
  readonly electron?: string;
  readonly node?: string;
  readonly build?: BuildMeta;
  readonly startedAt: string;
  readonly targetCount: number;
}

export interface DebugTargetInfo {
  readonly id: string;
  readonly webContentsId: number;
  readonly role: string;
  readonly title: string;
  readonly url: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly private: boolean;
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

export interface DebugTargetsResult {
  readonly targets: readonly DebugTargetInfo[];
}

export interface DebugConsoleEntry {
  readonly seq: number;
  readonly at: number;
  readonly source: "renderer" | "main" | "crash" | "native";
  readonly target: string;
  readonly level: DebugLogLevel;
  readonly message: string;
  readonly where?: string;
  readonly stack?: string;
}

export interface DebugConsoleResult {
  readonly entries: readonly DebugConsoleEntry[];
  readonly totalCaptured: number;
  readonly dropped: number;
  readonly redactedCount: number;
}

export interface DebugDiagResult {
  readonly build?: BuildMeta;
  readonly breadcrumbs: readonly Breadcrumb[];
  readonly recentProblems: readonly DebugConsoleEntry[];
}

interface DebugRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

interface DebugDomNode {
  readonly index: number;
  readonly tag: string;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly role: string | null;
  readonly ariaLabel: string | null;
  readonly dataAttrs: Readonly<Record<string, string>>;
  readonly text: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly rect: DebugRect;
  readonly styles?: Readonly<Record<string, string>>;
}

export interface DebugDomResult {
  readonly target: string;
  readonly selector: string | null;
  readonly matched: number;
  readonly truncated: boolean;
  readonly activeElement: {
    readonly tag: string;
    readonly id: string | null;
    readonly role: string | null;
    readonly dataAttrs: Readonly<Record<string, string>>;
  } | null;
  readonly nodes: readonly DebugDomNode[];
}

interface DebugLayoutNode {
  readonly index: number;
  readonly tag: string;
  readonly id: string | null;
  readonly dataKey: string | null;
  readonly rect: DebugRect;
  readonly display: string;
  readonly position: string;
  readonly fontSize: string;
  readonly lineHeight: string;
  readonly fontFamily: string;
  readonly padding: string;
  readonly borderWidth: string;
  readonly overflowX: string;
  readonly overflowY: string;
  readonly clipped: boolean;
}

interface DebugLayoutGap {
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly verticalGapPx: number;
  readonly horizontalOffsetPx: number;
}

export interface DebugLayoutResult {
  readonly target: string;
  readonly selector: string;
  readonly matched: number;
  readonly truncated: boolean;
  readonly viewport: { readonly width: number; readonly height: number; readonly devicePixelRatio: number };
  readonly nodes: readonly DebugLayoutNode[];
  readonly gaps?: readonly DebugLayoutGap[];
}

export interface DebugStateResult {
  readonly target: DebugTargetInfo;
  readonly url: string;
  readonly title: string;
  readonly documentAttrs: Readonly<Record<string, string>>;
  readonly activeElement: {
    readonly tag: string;
    readonly id: string | null;
    readonly classes: readonly string[];
    readonly dataAttrs: Readonly<Record<string, string>>;
  } | null;
  readonly appState: unknown;
  readonly recentBreadcrumbs: readonly Breadcrumb[];
}

export interface DebugScreenshotResult {
  readonly target: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: "image/png";
  readonly base64: string;
}

export interface DebugEvalResult {
  readonly target: string;
  readonly value: unknown;
  readonly truncated: boolean;
}

export interface DebugAuditEntry {
  readonly at: string;
  readonly method: string;
  readonly target: string | null;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly errorCode?: DebugErrorCode;
}

export interface DebugAuditResult {
  readonly entries: readonly DebugAuditEntry[];
}

const VALID_LEVELS = new Set<DebugLogLevel>(["debug", "info", "warn", "error"]);
const VALID_METHODS = new Set<DebugMethod>([
  "ping",
  "targets",
  "console",
  "diag",
  "state",
  "dom",
  "layout",
  "screenshot",
  "eval",
  "audit",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optString(raw: Record<string, unknown>, key: string, maxLen = 512): string | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "string" || val.length > maxLen) throw new Error(`invalid ${key}`);
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optBool(raw: Record<string, unknown>, key: string): boolean | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") throw new Error(`invalid ${key}`);
  return val;
}

function optInt(raw: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val) || val < min || val > max) {
    throw new Error(`invalid ${key}`);
  }
  return val;
}

function parseParams(method: DebugMethod, raw: unknown): DebugMethodParamsMap[DebugMethod] {
  const obj = raw === undefined ? {} : raw;
  if (!isRecord(obj)) throw new Error("params must be an object");
  switch (method) {
    case "ping":
    case "targets":
    case "diag":
      return {};
    case "audit":
      return { limit: optInt(obj, "limit", 1, 200) };
    case "state":
      return { target: optString(obj, "target", 128) };
    case "console": {
      const level = optString(obj, "level", 16);
      if (level !== undefined && !VALID_LEVELS.has(level as DebugLogLevel)) throw new Error("invalid level");
      return {
        target: optString(obj, "target", 128),
        level: level as DebugLogLevel | undefined,
        sinceMs: optInt(obj, "sinceMs", 0, Number.MAX_SAFE_INTEGER),
        limit: optInt(obj, "limit", 1, MAX_CONSOLE_LIMIT),
        search: optString(obj, "search", 256),
        includeMain: optBool(obj, "includeMain"),
      };
    }
    case "dom":
      return {
        target: optString(obj, "target", 128),
        selector: optString(obj, "selector", 512),
        limit: optInt(obj, "limit", 1, MAX_DOM_LIMIT),
        includeStyles: optBool(obj, "includeStyles"),
      };
    case "layout": {
      const selector = optString(obj, "selector", 512);
      if (!selector) throw new Error("layout requires selector");
      return {
        target: optString(obj, "target", 128),
        selector,
        limit: optInt(obj, "limit", 1, MAX_LAYOUT_LIMIT),
        measureGaps: optBool(obj, "measureGaps"),
      };
    }
    case "screenshot": {
      const scheme = optString(obj, "colorScheme", 16);
      if (scheme !== undefined && scheme !== "light" && scheme !== "dark") throw new Error("invalid colorScheme");
      return {
        target: optString(obj, "target", 128),
        colorScheme: scheme,
        fullPage: optBool(obj, "fullPage"),
      };
    }
    case "eval": {
      const expression = obj.expression;
      if (typeof expression !== "string" || expression.trim().length === 0 || expression.length > 65_536) {
        throw new Error("eval requires non-empty expression (<= 64 KiB)");
      }
      return {
        target: optString(obj, "target", 128),
        expression,
        timeoutMs: optInt(obj, "timeoutMs", 100, MAX_EVAL_TIMEOUT_MS),
      };
    }
  }
}

export type ParsedDebugRequest =
  | { readonly ok: true; readonly request: DebugRequestEnvelope }
  | { readonly ok: false; readonly id: string; readonly code: DebugErrorCode; readonly message: string };

/** Validate an untrusted parsed JSON value into a strict `DebugRequestEnvelope`. */
export function parseDebugRequest(raw: unknown): ParsedDebugRequest {
  if (!isRecord(raw)) {
    return { ok: false, id: "", code: "INVALID_REQUEST", message: "request must be a JSON object" };
  }
  const id = typeof raw.id === "string" && raw.id.length > 0 && raw.id.length <= 128 ? raw.id : "";
  if (!id) {
    return { ok: false, id: "", code: "INVALID_REQUEST", message: "missing or invalid request id" };
  }
  if (raw.v !== DEBUG_PROTOCOL_VERSION) {
    return {
      ok: false,
      id,
      code: "INVALID_REQUEST",
      message: `unsupported protocol version (expected ${String(DEBUG_PROTOCOL_VERSION)})`,
    };
  }
  const token = typeof raw.token === "string" ? raw.token : "";
  if (typeof raw.method !== "string" || !VALID_METHODS.has(raw.method as DebugMethod)) {
    return { ok: false, id, code: "UNKNOWN_METHOD", message: `unknown method: ${String(raw.method)}` };
  }
  const method = raw.method as DebugMethod;
  try {
    const params = parseParams(method, raw.params);
    return { ok: true, request: { v: DEBUG_PROTOCOL_VERSION, id, token, method, params } };
  } catch (e) {
    return {
      ok: false,
      id,
      code: "INVALID_REQUEST",
      message: e instanceof Error ? e.message : "invalid params",
    };
  }
}

/** Validate a response envelope returned by the debug daemon. */
export function parseDebugResponse(raw: unknown): DebugResponseEnvelope | null {
  if (!isRecord(raw) || raw.v !== DEBUG_PROTOCOL_VERSION || typeof raw.id !== "string") return null;
  if (raw.ok === true) {
    return { v: DEBUG_PROTOCOL_VERSION, id: raw.id, ok: true, result: raw.result };
  }
  if (raw.ok === false && isRecord(raw.error)) {
    if (typeof raw.error.code === "string" && typeof raw.error.message === "string") {
      return {
        v: DEBUG_PROTOCOL_VERSION,
        id: raw.id,
        ok: false,
        error: { code: raw.error.code as DebugErrorCode, message: raw.error.message },
      };
    }
  }
  return null;
}
