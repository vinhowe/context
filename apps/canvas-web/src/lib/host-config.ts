import type { LiveAppFrameBridge } from "./live-frames.ts";

export type {
  LiveAppFrameBridge,
  LiveAppFrameInputEvent,
  LiveAppFrameLintIssue,
  LiveAppFrameLintReport,
  LiveAppFramePhase,
  LiveAppFrameSpec,
  LiveAppFrameStatus,
  LiveAppFrameVideo,
} from "./live-frames.ts";

export interface CanvasPaletteAction {
  readonly id: string;
  readonly copy_id: string;
  readonly category: string;
  readonly shortcut: string | null;
  readonly enabled: boolean;
  readonly disabled_reason_copy_id?: string | null | undefined;
  readonly check?:
    | { readonly kind: "checkbox" | "radio"; readonly checked: boolean; readonly mixed?: boolean | undefined }
    | null
    | undefined;
}

export interface CanvasPaletteBoard {
  readonly id: string;
  readonly title: string;
  readonly archived: boolean;
  readonly tags: readonly string[];
}

export interface CanvasPaletteSearchHit {
  readonly board_id: string;
  readonly board_title: string;
  readonly snippet?: string | null | undefined;
}

/** Live Canvas palette source exported to a host application's unified Cmd+K switcher. */
export interface CanvasPaletteSource {
  readonly getActions: (query: string) => readonly CanvasPaletteAction[];
  readonly runAction: (actionId: string) => void;
  readonly getBoards: () => readonly CanvasPaletteBoard[];
  readonly getActiveBoardId: () => string;
  readonly selectBoard: (boardId: string) => void;
  readonly searchWorkspace: (query: string, signal: AbortSignal) => Promise<readonly CanvasPaletteSearchHit[]>;
  readonly isGuest: () => boolean;
}

/** Optional host-managed unified command palette (replaces Canvas's standalone Cmd+K modal). */
export interface CanvasPaletteHost {
  readonly openPalette: () => void;
  readonly registerSource: (source: CanvasPaletteSource | null) => void;
  readonly onBoardChange?: ((boardId: string) => void) | undefined;
}

/** Host environment configuration for standalone `canvas-web` vs embedded Electron Context tab. */
export interface CanvasHostConfig {
  /** URL prefix prepended before `/api/*` paths (default `""` for same-origin `/api/*`). */
  apiBaseUrl?: string | undefined;
  /** Explicit WebSocket base URL (e.g. `wss://canvas-dev.tailnet.ts.net`) when not same-origin. */
  wsBaseUrl?: string | undefined;
  /** Base URL for the 34 bundled `.ttf` fonts (default `"/assets/fonts"`). */
  fontsBaseUrl?: string | undefined;
  /** Base URL for lazy fallback `.ttf` fonts (default `"/assets/fallback-fonts"`). */
  fallbackFontsBaseUrl?: string | undefined;
  /** Sync `?board=<id>` into `window.history` (default `true`; `false` persists in localStorage). */
  syncUrl?: boolean | undefined;
  /** Fallback initial board ID when `syncUrl` is `false` and no board was stored yet. */
  initialBoardId?: string | undefined;
  /** True when mounted inside a host window tab (e.g. Electron Context window). */
  embedded?: boolean | undefined;
  /** Optional Electron offscreen `WebContents` bridge for live `app.frame` dev-server nodes. */
  liveFrames?: LiveAppFrameBridge | undefined;
  /** Optional unified host command palette (e.g. Electron Context Cmd+K). */
  paletteHost?: CanvasPaletteHost | undefined;
}

export interface ResolvedCanvasHostConfig {
  readonly apiBaseUrl: string;
  readonly wsBaseUrl: string | null;
  readonly fontsBaseUrl: string;
  readonly fallbackFontsBaseUrl: string;
  readonly syncUrl: boolean;
  readonly initialBoardId: string;
  readonly embedded: boolean;
  readonly liveFrames: LiveAppFrameBridge | null;
  readonly paletteHost: CanvasPaletteHost | null;
}

const DEFAULT_HOST_CONFIG: ResolvedCanvasHostConfig = {
  apiBaseUrl: "",
  wsBaseUrl: null,
  fontsBaseUrl: "/assets/fonts",
  fallbackFontsBaseUrl: "/assets/fallback-fonts",
  syncUrl: true,
  initialBoardId: "home",
  embedded: false,
  liveFrames: null,
  paletteHost: null,
};

let currentConfig: ResolvedCanvasHostConfig = DEFAULT_HOST_CONFIG;

export interface CanvasMemoryStats {
  readonly wasmBytes: number;
  readonly gpuEstimateBytes: number;
  readonly activeRenderers: number;
}

let wasmMemoryReader: (() => number) | null = null;
let gpuMemoryReader: (() => { gpuEstimateBytes: number; activeRenderers: number }) | null = null;

/** Register lazy Canvas WASM memory reader once `canvas-wasm` initializes. */
export function registerCanvasWasmMemoryReader(reader: () => number): void {
  wasmMemoryReader = reader;
}

/** Register lazy Canvas WebGPU memory estimator once a renderer mounts. */
export function registerCanvasGpuMemoryReader(
  reader: () => { gpuEstimateBytes: number; activeRenderers: number },
): void {
  gpuMemoryReader = reader;
}

/** Read current Canvas WASM linear memory and tracked WebGPU atlas/surface byte estimates (0 if Canvas unloaded). */
export function getCanvasMemoryStats(): CanvasMemoryStats {
  const gpu = gpuMemoryReader?.() ?? { gpuEstimateBytes: 0, activeRenderers: 0 };
  return {
    wasmBytes: wasmMemoryReader?.() ?? 0,
    gpuEstimateBytes: gpu.gpuEstimateBytes,
    activeRenderers: gpu.activeRenderers,
  };
}

function stripTrailingSlash(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function cleanUrlOr(raw: string | undefined, fallback: string): string {
  const cleaned = raw ? stripTrailingSlash(raw) : "";
  return cleaned || fallback;
}

function optionalCleanUrl(raw: string | undefined): string | null {
  const cleaned = raw ? stripTrailingSlash(raw) : "";
  return cleaned || null;
}

/** Configure the active host endpoints and URL behavior for the mounted `<CanvasApp>`. */
export function setCanvasHostConfig(cfg?: CanvasHostConfig): ResolvedCanvasHostConfig {
  if (!cfg) {
    currentConfig = DEFAULT_HOST_CONFIG;
    return currentConfig;
  }
  const initialBoard = cfg.initialBoardId?.trim();
  currentConfig = {
    ...DEFAULT_HOST_CONFIG,
    apiBaseUrl: cleanUrlOr(cfg.apiBaseUrl, ""),
    wsBaseUrl: optionalCleanUrl(cfg.wsBaseUrl),
    fontsBaseUrl: cleanUrlOr(cfg.fontsBaseUrl, "/assets/fonts"),
    fallbackFontsBaseUrl: cleanUrlOr(cfg.fallbackFontsBaseUrl, "/assets/fallback-fonts"),
    syncUrl: cfg.syncUrl ?? true,
    initialBoardId: initialBoard && initialBoard.length > 0 ? initialBoard : "home",
    embedded: cfg.embedded ?? false,
    liveFrames: cfg.liveFrames ?? null,
    paletteHost: cfg.paletteHost ?? null,
  };
  return currentConfig;
}

/** Return the active host configuration. */
export function getCanvasHostConfig(): ResolvedCanvasHostConfig {
  return currentConfig;
}

/** Delegate palette opening to the host's unified Cmd+K switcher if registered; returns true when handled. */
export function openHostPalette(open?: boolean): boolean {
  const host = currentConfig.paletteHost;
  if (!host) return false;
  if (open !== false) host.openPalette();
  return true;
}

/** Reset host configuration back to standalone web defaults (used in tests). */
export function resetCanvasHostConfig(): void {
  currentConfig = DEFAULT_HOST_CONFIG;
}

/** Prefix an `/api/...` path with the configured `apiBaseUrl` (no-op when same-origin). */
export function canvasApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return currentConfig.apiBaseUrl ? `${currentConfig.apiBaseUrl}${cleanPath}` : cleanPath;
}

interface LocationLike {
  protocol: string;
  host: string;
  search: string;
}

function isDevBuild(): boolean {
  return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

function resolvePageHost(loc?: LocationLike): string {
  return loc?.host ?? (typeof window !== "undefined" ? window.location.host : "");
}

function isAllowedWsTarget(parsed: URL, pageHost: string, allowDevOverride: boolean): boolean {
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
  if (parsed.username || parsed.password) return false;
  const sameHost = pageHost.length > 0 && parsed.host.toLowerCase() === pageHost.toLowerCase();
  return allowDevOverride || sameHost || isLoopbackHost(parsed.hostname);
}

function parseAllowedWsOverride(raw: string, loc?: LocationLike, allowDevOverride = isDevBuild()): string | null {
  try {
    const parsed = new URL(stripTrailingSlash(raw));
    if (!isAllowedWsTarget(parsed, resolvePageHost(loc), allowDevOverride)) return null;
    return stripTrailingSlash(parsed.origin);
  } catch {
    return null;
  }
}

function readQueryWsServerOverride(loc?: LocationLike, allowDevOverride = isDevBuild()): string | null {
  const search = loc?.search ?? (typeof window !== "undefined" ? window.location.search : "");
  const override = new URLSearchParams(search).get("server");
  return override ? parseAllowedWsOverride(override, loc, allowDevOverride) : null;
}

function readWsServerOverride(loc?: LocationLike, allowDevOverride = isDevBuild()): string | null {
  if (currentConfig.wsBaseUrl) return currentConfig.wsBaseUrl;
  return readQueryWsServerOverride(loc, allowDevOverride);
}

/** True when a `?server=` query override points at a different host than the current document origin. */
export function hasNonSameOriginWsOverride(loc?: LocationLike, allowDevOverride = isDevBuild()): boolean {
  if (currentConfig.wsBaseUrl) return false;
  const override = readQueryWsServerOverride(loc, allowDevOverride);
  if (!override) return false;
  const pageHost = loc?.host ?? (typeof window !== "undefined" ? window.location.host : "");
  try {
    return new URL(override).host.toLowerCase() !== pageHost.toLowerCase();
  } catch {
    return true;
  }
}

function defaultWsOrigin(loc?: LocationLike): string {
  const protocol = loc?.protocol ?? (typeof window !== "undefined" ? window.location.protocol : "http:");
  const host = loc?.host ?? (typeof window !== "undefined" ? window.location.host : "127.0.0.1:4511");
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}`;
}

/** Resolve the WebSocket URL for a board, honoring explicit host `wsBaseUrl`, validated `?server=`, or same-origin. */
export function canvasWsUrl(boardId: string, isGuest: boolean, loc?: LocationLike, allowDevOverride?: boolean): string {
  const encoded = encodeURIComponent(boardId);
  const base = (!isGuest ? readWsServerOverride(loc, allowDevOverride) : null) ?? defaultWsOrigin(loc);
  return `${base}/ws/board/${encoded}`;
}

/** Resolve the URL for one bundled `.ttf` font file under `fontsBaseUrl`. */
export function canvasFontUrl(file: string): string {
  return `${currentConfig.fontsBaseUrl}/${encodeURIComponent(file)}`;
}

/** Resolve the URL for one lazy fallback `.ttf` font file under `fallbackFontsBaseUrl`. */
export function canvasFallbackFontUrl(file: string): string {
  return `${currentConfig.fallbackFontsBaseUrl}/${encodeURIComponent(file)}`;
}
