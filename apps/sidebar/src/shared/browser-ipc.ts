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
  readonly shellOnTop?: boolean;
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

export interface BrowserRequests {
  "browser:state": { args: []; result: BrowserStateSnapshot };
  "browser:new-tab": { args: [url?: string, opts?: BrowserNewTabOptions]; result: string | null };
  "browser:set-tab-partition": { args: [uids: readonly string[], partition: string]; result: undefined };
  "browser:set-private-tabs": { args: [uids: readonly string[]]; result: undefined };
  "browser:clear-partition-data": { args: [partition: string]; result: BrowserActionResult };
  "browser:select-tab": { args: [uid: string]; result: undefined };
  "browser:close-tab": { args: [uid: string]; result: undefined };
  "browser:reopen-tab": { args: []; result: string | null };
  "browser:discard-tab": { args: [uid: string]; result: undefined };
  "browser:toggle-mute": { args: [uid: string]; result: undefined };
  "browser:toggle-pin-tab": { args: [uid: string]; result: undefined };
  "browser:reset-pinned-tab": { args: [uid: string]; result: undefined };
  "browser:duplicate-tab": { args: [uid: string]; result: string | null };
  "browser:tab-menu": { args: [uid: string]; result: undefined };
  "browser:history-menu": { args: [direction: "back" | "forward"]; result: undefined };
  "browser:selection-text": { args: []; result: string };
  "browser:step-tab": { args: [delta: -1 | 1]; result: undefined };
  "browser:jump-tab": { args: [index: number]; result: undefined };
  "browser:navigate": { args: [input: string]; result: undefined };
  "browser:nav": { args: [action: "back" | "forward" | "reload" | "reload-hard" | "stop"]; result: undefined };
  "browser:zoom": { args: [delta: "in" | "out" | "reset"]; result: undefined };
  "browser:find": { args: [text: string, forward: boolean, findNext: boolean]; result: undefined };
  "browser:stop-find": { args: []; result: undefined };
  "browser:print": { args: []; result: undefined };
  "browser:save-page": { args: []; result: BrowserActionResult };
  "browser:save-pdf": { args: []; result: BrowserActionResult };
  "browser:copy-url": { args: []; result: boolean };
  "browser:devtools": { args: []; result: undefined };
  "browser:download-action": { args: [id: string, action: BrowserDownloadAction]; result: undefined };
  "browser:clear-downloads": { args: []; result: undefined };
  "browser:open-overlay": { args: [kind: "downloads" | "site-info", anchor: OverlayRect]; result: undefined };
  "browser:close-overlay": { args: []; result: undefined };
  "browser:overlay-state": { args: []; result: BrowserOverlaySpec };
  "browser:overlay-action": { args: [action: BrowserOverlayAction]; result: undefined };
  "browser:ext-load-unpacked": { args: []; result: BrowserActionResult };
  "browser:ext-reload": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-remove": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-toggle": { args: [id: string, enabled: boolean]; result: BrowserActionResult };
  "browser:ext-watch": { args: [id: string, watching: boolean]; result: BrowserActionResult };
  "browser:ext-install-id": { args: [input: string]; result: BrowserActionResult };
  "browser:ext-start-sw": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-inspect-sw": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-open-options": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-open-popup": { args: [id: string, devtools?: boolean]; result: BrowserActionResult };
  "browser:ext-reveal-path": { args: [id: string]; result: BrowserActionResult };
  "browser:ext-clear-logs": { args: [id?: string]; result: undefined };
  "browser:set-default-browser": { args: []; result: BrowserActionResult & { readonly isDefault: boolean } };
  "browser:history-search": { args: [query: string, limit?: number]; result: readonly BrowserHistoryEntry[] };
  "browser:history-list": { args: [query?: string, limit?: number]; result: readonly BrowserHistoryEntry[] };
  "browser:history-delete": { args: [url: string]; result: undefined };
  "browser:history-clear": { args: [sinceMs: number]; result: undefined };
  "browser:open-history": { args: []; result: undefined };
  "browser:open-nav-offset": { args: [offset: -1 | 0 | 1]; result: string | null };
  "browser:view-source": { args: []; result: undefined };
  "browser:suggest": { args: [query: string]; result: readonly string[] };
  "browser:chrome-profiles": { args: []; result: readonly ChromeProfileSummary[] };
  "browser:chrome-preview": { args: [profileId: string]; result: ChromeProfilePreview | null };
  "browser:chrome-import": { args: [request: ChromeImportRequest]; result: ChromeImportReport };
  "browser:open-chrome-import": { args: []; result: undefined };
}

export interface BrowserCommands {
  "browser:layout": [layout: BrowserViewportLayout];
}

export type BrowserTabEvent =
  | { readonly kind: "created"; readonly uid: string; readonly active: boolean; readonly url: string }
  | { readonly kind: "activated"; readonly uid: string }
  | { readonly kind: "closed"; readonly uid: string; readonly nextUid: string | null };

export interface BrowserPushes {
  "browser:tabs": BrowserTabsPayload;
  "browser:tab-event": BrowserTabEvent;
  "browser:downloads": readonly BrowserDownloadSummary[];
  "browser:extensions": readonly BrowserExtensionInfo[];
  "browser:ext-logs": readonly BrowserExtensionLogEntry[];
  "browser:ext-log-append": BrowserExtensionLogEntry;
  "browser:find-result": BrowserFindResult;
  "browser:overlay-state": BrowserOverlaySpec;
  "browser:host-command": BrowserHostCommand;
}
