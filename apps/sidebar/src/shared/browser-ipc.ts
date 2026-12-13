// Shared browser & extension-debug IPC types crossed between main, preload, and the Context window.
import type { BrowserOverlayAction, BrowserOverlaySpec, BrowserSiteInfo, OverlayRect } from "./browser-overlay";
import type {
  BrowserHistoryEntry,
  ChromeImportReport,
  ChromeImportRequest,
  ChromeProfilePreview,
  ChromeProfileSummary,
} from "./chrome-import";

export const BROWSER_PARTITION = "persist:browser";
export const DEVTOOLS_DIVIDER_PX = 5;

/** Persistent Electron partition for a task with an isolated browser session. */
export function taskBrowserPartition(taskId: string): string {
  return `persist:context-task-${taskId}`;
}

/** True when `partition` is a task-scoped partition rather than the shared default browser session. */
export function isScopedBrowserPartition(partition: string | undefined): boolean {
  return Boolean(partition && partition !== BROWSER_PARTITION);
}

const MIN_PAGE_WIDTH = 240;
const MIN_DEVTOOLS_WIDTH = 260;
const DEFAULT_DEVTOOLS_RATIO = 0.42;

/** Compute the docked right-hand DevTools pane width shared by main bounds and the renderer splitter. */
export function clampDevToolsWidth(viewportWidth: number, requestedWidth?: number): number {
  const usable = Math.max(0, Math.round(viewportWidth) - DEVTOOLS_DIVIDER_PX);
  if (usable <= 0) return 0;
  const minPage = Math.min(MIN_PAGE_WIDTH, Math.floor(usable / 2));
  const minDt = Math.min(MIN_DEVTOOLS_WIDTH, Math.floor(usable / 2));
  const maxDt = Math.max(minDt, usable - minPage);
  const target =
    requestedWidth !== undefined && requestedWidth > 0
      ? Math.round(requestedWidth)
      : Math.round(viewportWidth * DEFAULT_DEVTOOLS_RATIO);
  return Math.max(minDt, Math.min(maxDt, target));
}

export interface BrowserTabSummary {
  readonly uid: string;
  readonly webContentsId: number | null;
  readonly title: string;
  readonly url: string;
  readonly loading: boolean;
  readonly unloaded: boolean;
  readonly audible: boolean;
  readonly muted: boolean;
  readonly crashed: boolean;
  readonly devtoolsOpen: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly zoom: number;
  readonly favicon: string;
  readonly security: BrowserSiteInfo["security"];
  readonly pinned: boolean;
  readonly pinnedUrl?: string;
  readonly partition?: string;
}

export type BrowserDownloadStatus = "progressing" | "paused" | "completed" | "cancelled" | "interrupted";

export interface BrowserDownloadSummary {
  readonly id: string;
  readonly filename: string;
  readonly url: string;
  readonly savePath: string;
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly status: BrowserDownloadStatus;
}

export type BrowserDownloadAction = "pause" | "resume" | "cancel" | "open" | "reveal";

export interface BrowserFindResult {
  readonly activeMatchOrdinal: number;
  readonly matches: number;
}

type ExtensionSource = "unpacked" | "webstore";
export type ExtensionLogSource = "service-worker" | "popup" | "page" | "load";
export type ExtensionLogLevel = "log" | "info" | "warn" | "error";

export interface ExtensionServiceWorkerInfo {
  readonly status: "running" | "stopped" | "none";
  readonly versionId: number | null;
  readonly scope: string | null;
  readonly scriptUrl: string | null;
}

export interface BrowserExtensionInfo {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly path: string;
  readonly source: ExtensionSource;
  readonly enabled: boolean;
  readonly watching: boolean;
  readonly manifestVersion: number;
  readonly permissions: readonly string[];
  readonly hostPermissions: readonly string[];
  readonly serviceWorker: ExtensionServiceWorkerInfo;
  readonly hasPopup: boolean;
  readonly hasOptions: boolean;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface BrowserExtensionLogEntry {
  readonly id: string;
  readonly extensionId: string;
  readonly at: number;
  readonly source: ExtensionLogSource;
  readonly level: ExtensionLogLevel;
  readonly message: string;
  readonly sourceUrl: string;
  readonly lineNumber: number;
}

interface BrowserTabsPayload {
  readonly tabs: readonly BrowserTabSummary[];
  readonly activeTabUid: string | null;
  readonly canReopenClosed: boolean;
}

export interface BrowserStateSnapshot {
  readonly tabs: readonly BrowserTabSummary[];
  readonly activeTabUid: string | null;
  readonly canReopenClosed: boolean;
  readonly downloads: readonly BrowserDownloadSummary[];
  readonly extensions: readonly BrowserExtensionInfo[];
  readonly extensionLogs: readonly BrowserExtensionLogEntry[];
  readonly versions: { readonly electron: string; readonly chrome: string };
  readonly partition: string;
  readonly isDefaultBrowser: boolean;
}

export interface BrowserPaneSlot {
  readonly tabUid: string;
  readonly x: number;
  readonly y: number;
  readonly rightInset: number;
  readonly bottomInset: number;
  readonly width: number;
  readonly height: number;
  readonly devtoolsWidth?: number;
  readonly active: boolean;
}

export interface BrowserViewportLayout {
  readonly x: number;
  readonly y: number;
  readonly rightInset: number;
  readonly bottomInset: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  /** True while a rare shell-owned fallback modal is open in Layer 0, hiding Layer 1 via setVisible(false) without reparenting. */
  readonly pagesHidden?: boolean;
  /** True while a shell text control owns keyboard focus, so layout updates never steal focus into the page. */
  readonly shellHasFocus?: boolean;
  readonly devtoolsWidth?: number;
  readonly slots?: readonly BrowserPaneSlot[];
}

export interface BrowserActionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly id?: string;
}

export type BrowserHostCommand =
  | "open-command-bar"
  | "toggle-sidebar"
  | "focus-sidebar"
  | "focus-address"
  | "toggle-find"
  | "find-next"
  | "find-prev"
  | "find-use-selection"
  | "url-copied"
  | "open-downloads"
  | "mru-next"
  | "mru-prev"
  | "toggle-pin"
  | "close-active"
  | "reopen-tab"
  | "pane-split-right"
  | "pane-split-down"
  | "pane-close"
  | "pane-toggle-zoom"
  | "pane-focus-left"
  | "pane-focus-right"
  | "pane-focus-up"
  | "pane-focus-down"
  | "pane-focus-prev"
  | "pane-focus-next"
  | "pause-task";

interface BrowserNewTabOptions {
  readonly partition?: string;
}

const req = <A extends unknown[] = [], R = undefined>() => null as unknown as { args: A; result: R };
const push = <P>() => null as unknown as P;

/** Single source of truth for browser request channels (compile-time types + runtime preload allowlist). */
export const BROWSER_REQUESTS = {
  "browser:state": req<[], BrowserStateSnapshot>(),
  "browser:new-tab": req<[url?: string, opts?: BrowserNewTabOptions], string | null>(),
  "browser:set-tab-partition": req<[uids: readonly string[], partition: string]>(),
  "browser:set-private-tabs": req<[uids: readonly string[]]>(),
  "browser:clear-partition-data": req<[partition: string], BrowserActionResult>(),
  "browser:select-tab": req<[uid: string]>(),
  "browser:close-tab": req<[uid: string]>(),
  "browser:reopen-tab": req<[], string | null>(),
  "browser:discard-tab": req<[uid: string]>(),
  "browser:toggle-mute": req<[uid: string]>(),
  "browser:toggle-pin-tab": req<[uid: string]>(),
  "browser:reset-pinned-tab": req<[uid: string]>(),
  "browser:duplicate-tab": req<[uid: string], string | null>(),
  "browser:tab-menu": req<[uid: string]>(),
  "browser:history-menu": req<[direction: "back" | "forward"]>(),
  "browser:selection-text": req<[], string>(),
  "browser:step-tab": req<[delta: -1 | 1]>(),
  "browser:jump-tab": req<[index: number]>(),
  "browser:navigate": req<[input: string]>(),
  "browser:nav": req<[action: "back" | "forward" | "reload" | "reload-hard" | "stop"]>(),
  "browser:zoom": req<[delta: "in" | "out" | "reset"]>(),
  "browser:find": req<[text: string, forward: boolean, findNext: boolean]>(),
  "browser:stop-find": req(),
  "browser:print": req(),
  "browser:save-page": req<[], BrowserActionResult>(),
  "browser:save-pdf": req<[], BrowserActionResult>(),
  "browser:copy-url": req<[], boolean>(),
  "browser:devtools": req(),
  "browser:download-action": req<[id: string, action: BrowserDownloadAction]>(),
  "browser:clear-downloads": req(),
  "browser:open-overlay": req<[kind: "downloads" | "site-info" | "extensions", anchor: OverlayRect]>(),
  "browser:close-overlay": req(),
  "browser:overlay-state": req<[], BrowserOverlaySpec>(),
  "browser:overlay-action": req<[action: BrowserOverlayAction]>(),
  "browser:ext-load-unpacked": req<[], BrowserActionResult>(),
  "browser:ext-reload": req<[id: string], BrowserActionResult>(),
  "browser:ext-remove": req<[id: string], BrowserActionResult>(),
  "browser:ext-toggle": req<[id: string, enabled: boolean], BrowserActionResult>(),
  "browser:ext-watch": req<[id: string, watching: boolean], BrowserActionResult>(),
  "browser:ext-install-id": req<[input: string], BrowserActionResult>(),
  "browser:ext-start-sw": req<[id: string], BrowserActionResult>(),
  "browser:ext-inspect-sw": req<[id: string], BrowserActionResult>(),
  "browser:ext-open-options": req<[id: string], BrowserActionResult>(),
  "browser:ext-open-popup": req<[id: string, devtools?: boolean], BrowserActionResult>(),
  "browser:ext-reveal-path": req<[id: string], BrowserActionResult>(),
  "browser:ext-clear-logs": req<[id?: string]>(),
  "browser:set-default-browser": req<[], BrowserActionResult & { readonly isDefault: boolean }>(),
  "browser:history-search": req<[query: string, limit?: number], readonly BrowserHistoryEntry[]>(),
  "browser:history-list": req<[query?: string, limit?: number], readonly BrowserHistoryEntry[]>(),
  "browser:history-delete": req<[url: string]>(),
  "browser:history-clear": req<[sinceMs: number]>(),
  "browser:open-history": req(),
  "browser:open-nav-offset": req<[offset: -1 | 0 | 1], string | null>(),
  "browser:view-source": req(),
  "browser:suggest": req<[query: string], readonly string[]>(),
  "browser:chrome-profiles": req<[], readonly ChromeProfileSummary[]>(),
  "browser:chrome-preview": req<[profileId: string], ChromeProfilePreview | null>(),
  "browser:chrome-import": req<[request: ChromeImportRequest], ChromeImportReport>(),
  "browser:open-chrome-import": req(),
};

export type BrowserRequests = typeof BROWSER_REQUESTS;

export interface BrowserCommands {
  "browser:layout": [layout: BrowserViewportLayout];
}

export type BrowserTabEvent =
  | { readonly kind: "created"; readonly uid: string; readonly active: boolean; readonly url: string }
  | { readonly kind: "activated"; readonly uid: string }
  | { readonly kind: "closed"; readonly uid: string; readonly nextUid: string | null };

/** Single source of truth for browser push channels (compile-time types + runtime preload allowlist). */
export const BROWSER_PUSHES = {
  "browser:tabs": push<BrowserTabsPayload>(),
  "browser:tab-event": push<BrowserTabEvent>(),
  "browser:downloads": push<readonly BrowserDownloadSummary[]>(),
  "browser:extensions": push<readonly BrowserExtensionInfo[]>(),
  "browser:ext-logs": push<readonly BrowserExtensionLogEntry[]>(),
  "browser:ext-log-append": push<BrowserExtensionLogEntry>(),
  "browser:find-result": push<BrowserFindResult>(),
  "browser:overlay-state": push<BrowserOverlaySpec>(),
  "browser:host-command": push<BrowserHostCommand>(),
};

export type BrowserPushes = typeof BROWSER_PUSHES;

type KebabToCamel<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}${Capitalize<KebabToCamel<Tail>>}`
  : S;
type StripBrowserPrefix<S extends string> = S extends `browser:${infer Rest}` ? Rest : S;

const BROWSER_METHOD_OVERRIDES = {
  "browser:state": "getState",
  "browser:tab-menu": "openTabMenu",
  "browser:history-menu": "openHistoryMenu",
  "browser:overlay-state": "getOverlayState",
  "browser:history-search": "searchHistory",
  "browser:history-list": "listHistory",
  "browser:history-delete": "deleteHistory",
  "browser:history-clear": "clearHistory",
  "browser:suggest": "suggestSearch",
} as const satisfies Partial<Record<keyof BrowserRequests, string>>;

type BrowserInvokeMethod<K extends keyof BrowserRequests> = K extends keyof typeof BROWSER_METHOD_OVERRIDES
  ? (typeof BROWSER_METHOD_OVERRIDES)[K]
  : KebabToCamel<StripBrowserPrefix<K>>;

type BrowserListenMethod<K extends keyof BrowserPushes> = `on${Capitalize<KebabToCamel<StripBrowserPrefix<K>>>}`;

export type BrowserPreloadApi = {
  [K in keyof BrowserRequests as BrowserInvokeMethod<K>]: (
    ...args: BrowserRequests[K]["args"]
  ) => Promise<BrowserRequests[K]["result"]>;
} & {
  setLayout: (...args: BrowserCommands["browser:layout"]) => void;
} & {
  [K in keyof BrowserPushes as BrowserListenMethod<K>]: (cb: (payload: BrowserPushes[K]) => void) => () => void;
};

const toCamel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

export function browserInvokeMethod(channel: keyof BrowserRequests): string {
  const override = (BROWSER_METHOD_OVERRIDES as Record<string, string | undefined>)[channel];
  return override ?? toCamel(channel.slice("browser:".length));
}

export function browserListenMethod(channel: keyof BrowserPushes): string {
  const camel = toCamel(channel.slice("browser:".length));
  return `on${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
}
