import { readStorageJson, writeStorageJson } from "@context/ui/storage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ISSUE_TABS, type IssueTab } from "./issues.svelte";

const MAX_HISTORY = 50;

export interface RouteHistoryState {
  readonly entries: readonly Route[];
  readonly index: number;
}

/** Stable identity key for a route; ignores transient issue selection within the same tab. */
export function routeHistoryKey(r: Route): string {
  if (r.view === "thread") return `thread:${r.environmentId ?? ""}:${r.threadId}`;
  if (r.view === "issues") return `issues:${r.tab}`;
  return r.view;
}

export function createRouteHistory(initial: Route): RouteHistoryState {
  return { entries: [initial], index: 0 };
}

export function canStepBack(state: RouteHistoryState): boolean {
  return state.index > 0;
}

export function canStepForward(state: RouteHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

/** Push a navigation target, replacing the current entry in-place if it shares the same history key. */
export function pushRoute(state: RouteHistoryState, next: Route): RouteHistoryState {
  const currentEntry = state.entries[state.index];
  if (currentEntry && routeHistoryKey(currentEntry) === routeHistoryKey(next)) {
    const entries = state.entries.slice();
    entries[state.index] = next;
    return { entries, index: state.index };
  }
  const kept = state.entries.slice(0, state.index + 1);
  kept.push(next);
  if (kept.length > MAX_HISTORY) kept.shift();
  return { entries: kept, index: kept.length - 1 };
}

/** Update the active entry in-place (for example, remembering the focused issue within a tab). */
export function replaceCurrentRoute(state: RouteHistoryState, next: Route): RouteHistoryState {
  if (state.index < 0 || state.index >= state.entries.length) return createRouteHistory(next);
  const entries = state.entries.slice();
  entries[state.index] = next;
  return { entries, index: state.index };
}

export function stepRouteHistory(
  state: RouteHistoryState,
  delta: -1 | 1,
): { readonly state: RouteHistoryState; readonly route: Route | null } {
  const nextIndex = state.index + delta;
  const target = state.entries[nextIndex];
  if (!target) return { state, route: null };
  return { state: { entries: state.entries, index: nextIndex }, route: target };
}

/**
 * The selected view, kept in the URL hash when running standalone (so reloads and back/forward
 * work), or in-memory when embedded inside another host window. A thread names its machine:
 * `#t/<machine>/<thread>`. The older `#t/<thread>` means this app's own machine.
 */
export type Route =
  | { readonly view: "new" }
  | { readonly view: "providers"; readonly environmentId?: EnvironmentId | undefined }
  | { readonly view: "outliner" }
  | { readonly view: "canvas" }
  | { readonly view: "browser" }
  | { readonly view: "extensions" }
  | { readonly view: "issues"; readonly tab: IssueTab; readonly issueId?: string | undefined }
  | {
      readonly view: "thread";
      /** Null for a link from before machines: this app's own. */
      readonly environmentId: EnvironmentId | null;
      readonly threadId: ThreadId;
    };

function isIssueTab(value: string | undefined): value is IssueTab {
  return value !== undefined && (ISSUE_TABS as readonly string[]).includes(value);
}

const HASH_ROUTES: Readonly<Record<string, Route>> = {
  "#outliner": { view: "outliner" },
  "#canvas": { view: "canvas" },
  "#browser": { view: "browser" },
  "#extensions": { view: "extensions" },
};

const SIMPLE_SAVED_ROUTES: Readonly<Record<string, Route>> = {
  new: { view: "new" },
  outliner: { view: "outliner" },
  canvas: { view: "canvas" },
  browser: { view: "browser" },
  extensions: { view: "extensions" },
};

function parseIssuesHash(first: string | undefined, second: string | undefined): Route {
  if (isIssueTab(first)) {
    return { view: "issues", tab: first, ...(second ? { issueId: decodeURIComponent(second) } : {}) };
  }
  return { view: "issues", tab: "ready", ...(first ? { issueId: decodeURIComponent(first) } : {}) };
}

function parseRoute(hash: string): Route {
  const direct = HASH_ROUTES[hash];
  if (direct) return direct;
  const providersMatch = /^#providers(?:\/([^/]+))?$/.exec(hash);
  if (providersMatch) {
    const env = providersMatch[1];
    return { view: "providers", ...(env ? { environmentId: decodeURIComponent(env) as EnvironmentId } : {}) };
  }
  const issuesMatch = /^#issues(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(hash);
  if (issuesMatch) return parseIssuesHash(issuesMatch[1], issuesMatch[2]);
  const [, environment, thread] = /^#t\/(?:([^/]+)\/)?([^/]+)$/.exec(hash) ?? [];
  if (thread === undefined) return { view: "new" };
  return {
    view: "thread",
    environmentId: environment ? (decodeURIComponent(environment) as EnvironmentId) : null,
    threadId: decodeURIComponent(thread) as ThreadId,
  };
}

const STORAGE_KEY = "context-agents:route";

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function parseSavedThread(parsed: Record<string, unknown>): Route | null {
  const threadId = nonEmptyString(parsed.threadId);
  if (!threadId) return null;
  const env = nonEmptyString(parsed.environmentId);
  return {
    view: "thread",
    environmentId: (env as EnvironmentId | undefined) ?? null,
    threadId: threadId as ThreadId,
  };
}

function parseSavedRoute(parsed: Record<string, unknown>): Route | null {
  const view = typeof parsed.view === "string" ? parsed.view : "";
  const simple = SIMPLE_SAVED_ROUTES[view];
  if (simple) return simple;
  if (view === "providers") {
    const env = nonEmptyString(parsed.environmentId);
    return { view: "providers", ...(env ? { environmentId: env as EnvironmentId } : {}) };
  }
  if (view === "issues") {
    const rawTab = nonEmptyString(parsed.tab);
    const tab: IssueTab = isIssueTab(rawTab) ? rawTab : "ready";
    const issueId = nonEmptyString(parsed.issueId);
    return { view: "issues", tab, ...(issueId ? { issueId } : {}) };
  }
  return view === "thread" ? parseSavedThread(parsed) : null;
}

function loadSavedRoute(): Route | null {
  const parsed = readStorageJson(STORAGE_KEY);
  return typeof parsed === "object" && parsed !== null ? parseSavedRoute(parsed as Record<string, unknown>) : null;
}

const saveRoute = (next: Route): void => {
  writeStorageJson(STORAGE_KEY, next);
};

function hashForThread(next: Extract<Route, { view: "thread" }>): string {
  return next.environmentId
    ? `t/${encodeURIComponent(next.environmentId)}/${encodeURIComponent(next.threadId)}`
    : `t/${encodeURIComponent(next.threadId)}`;
}

function hashForRoute(next: Route): string {
  if (next.view === "new") return "";
  if (next.view === "providers") {
    return next.environmentId ? `providers/${encodeURIComponent(next.environmentId)}` : "providers";
  }
  if (next.view === "issues") {
    return next.issueId ? `issues/${next.tab}/${encodeURIComponent(next.issueId)}` : `issues/${next.tab}`;
  }
  if (next.view === "thread") return hashForThread(next);
  return next.view;
}

let hashRouting = true;
let hydratedEmbedded = false;
let syncingHash = false;
const initialRoute = parseRoute(typeof window === "undefined" ? "" : window.location.hash);
let current = $state<Route>(initialRoute);
let history = $state<RouteHistoryState>(createRouteHistory(initialRoute));

function applyRoute(next: Route, mode: "push" | "replace" | "history"): void {
  current = next;
  if (mode === "push") history = pushRoute(history, next);
  else if (mode === "replace") history = replaceCurrentRoute(history, next);
  saveRoute(next);
  if (hashRouting && typeof window !== "undefined") {
    const nextHash = hashForRoute(next);
    const desired = nextHash ? `#${nextHash}` : "";
    if (window.location.hash !== desired) {
      syncingHash = true;
      window.location.hash = nextHash;
      queueMicrotask(() => {
        syncingHash = false;
      });
    }
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    if (!hashRouting || syncingHash) return;
    const parsed = parseRoute(window.location.hash);
    current = parsed;
    history = pushRoute(history, parsed);
  });
}

/** Disable URL-hash routing when embedded inside a host window that owns `window.location.hash`. */
export function setHashRouting(enabled: boolean): void {
  hashRouting = enabled;
  if (!enabled && !hydratedEmbedded) {
    hydratedEmbedded = true;
    const saved = loadSavedRoute();
    if (saved) {
      current = saved;
      history = createRouteHistory(saved);
    }
  }
}

export const route = {
  get current(): Route {
    return current;
  },
  get canGoBack(): boolean {
    return canStepBack(history);
  },
  get canGoForward(): boolean {
    return canStepForward(history);
  },
  goBack() {
    const stepped = stepRouteHistory(history, -1);
    if (!stepped.route) return;
    history = stepped.state;
    applyRoute(stepped.route, "history");
  },
  goForward() {
    const stepped = stepRouteHistory(history, 1);
    if (!stepped.route) return;
    history = stepped.state;
    applyRoute(stepped.route, "history");
  },
  openThread(environmentId: EnvironmentId, threadId: ThreadId) {
    applyRoute({ view: "thread", environmentId, threadId }, "push");
  },
  openIssues(tab: IssueTab = "ready", issueId?: string) {
    applyRoute({ view: "issues", tab, ...(issueId ? { issueId } : {}) }, "push");
  },
  rememberIssue(issueId: string | undefined) {
    if (current.view !== "issues" || current.issueId === issueId) return;
    const next: Route = { view: "issues", tab: current.tab, ...(issueId ? { issueId } : {}) };
    current = next;
    history = replaceCurrentRoute(history, next);
    saveRoute(next);
  },
  openOutliner() {
    applyRoute({ view: "outliner" }, "push");
  },
  openCanvas() {
    applyRoute({ view: "canvas" }, "push");
  },
  openBrowser() {
    applyRoute({ view: "browser" }, "push");
  },
  openExtensions() {
    applyRoute({ view: "extensions" }, "push");
  },
  openNew() {
    applyRoute({ view: "new" }, "push");
  },
  openProviders(environmentId?: EnvironmentId) {
    applyRoute({ view: "providers", ...(environmentId ? { environmentId } : {}) }, "push");
  },
};
