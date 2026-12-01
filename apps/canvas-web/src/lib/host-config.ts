import type { LiveAppFrameBridge } from "./live-frames.ts";

export type {
  LiveAppFrameBitmap,
  LiveAppFrameBridge,
  LiveAppFrameInputEvent,
  LiveAppFrameLintIssue,
  LiveAppFrameLintReport,
  LiveAppFramePhase,
  LiveAppFrameSpec,
  LiveAppFrameStatus,
} from "./live-frames.ts";

export interface CanvasPaletteAction {
  readonly id: string;
  readonly copy_id: string;
  readonly category: string;
  readonly shortcut: string | null;
  readonly enabled: boolean;
  readonly disabled_reason_copy_id?: string | null | undefined;
  readonly check?: { readonly kind: "checkbox" | "radio"; readonly checked: boolean; readonly mixed?: boolean } | null;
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
}

/** Host environment configuration for standalone `canvas-web` vs embedded Electron Context tab. */
export interface CanvasHostConfig {
  /** URL prefix prepended before `/api/*` paths (default `""` for same-origin `/api/*`). */
  apiBaseUrl?: string | undefined;
  /** Explicit WebSocket base URL (e.g. `wss://canvas-dev.example.test`) when not same-origin. */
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

function readWsServerOverride(loc?: LocationLike): string | null {
  if (currentConfig.wsBaseUrl) return currentConfig.wsBaseUrl;
  const search = loc?.search ?? (typeof window !== "undefined" ? window.location.search : "");
  const override = new URLSearchParams(search).get("server");
  return override ? stripTrailingSlash(override) : null;
}

function defaultWsOrigin(loc?: LocationLike): string {
  const protocol = loc?.protocol ?? (typeof window !== "undefined" ? window.location.protocol : "http:");
  const host = loc?.host ?? (typeof window !== "undefined" ? window.location.host : "127.0.0.1:4511");
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}`;
}

/** Resolve the WebSocket URL for a board, honoring explicit host `wsBaseUrl`, `?server=`, or same-origin. */
export function canvasWsUrl(boardId: string, isGuest: boolean, loc?: LocationLike): string {
  const encoded = encodeURIComponent(boardId);
  const base = (!isGuest ? readWsServerOverride(loc) : null) ?? defaultWsOrigin(loc);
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
