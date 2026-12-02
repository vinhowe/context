import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ISSUE_TABS, type IssueTab } from "./issues.svelte";
import {
  canStepBack,
  canStepForward,
  createRouteHistory,
  pushRoute,
  replaceCurrentRoute,
  stepRouteHistory,
  type RouteHistoryState,
} from "./routeHistory";

/**
 * The selected view, kept in the URL hash when running standalone (so reloads and back/forward
 * work), or in-memory when embedded inside another host window. A thread names its machine:
 * `#t/<machine>/<thread>`. The older `#t/<thread>` means this app's own machine.
 */
export type Route =
  | { readonly view: "new" }
  | { readonly view: "outliner" }
  | { readonly view: "canvas" }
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

function parseRoute(hash: string): Route {
  if (hash === "#outliner") return { view: "outliner" };
  if (hash === "#canvas") return { view: "canvas" };
  const issuesMatch = /^#issues(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(hash);
  if (issuesMatch) {
    const [, first, second] = issuesMatch;
    if (isIssueTab(first)) {
      return { view: "issues", tab: first, ...(second ? { issueId: decodeURIComponent(second) } : {}) };
    }
    return { view: "issues", tab: "ready", ...(first ? { issueId: decodeURIComponent(first) } : {}) };
  }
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

function parseSavedRoute(parsed: Record<string, unknown>): Route | null {
  if (parsed.view === "new") return { view: "new" };
  if (parsed.view === "outliner") return { view: "outliner" };
  if (parsed.view === "canvas") return { view: "canvas" };
  if (parsed.view === "issues") {
    const rawTab = nonEmptyString(parsed.tab);
    const tab: IssueTab = isIssueTab(rawTab) ? rawTab : "ready";
    const issueId = nonEmptyString(parsed.issueId);
    return { view: "issues", tab, ...(issueId ? { issueId } : {}) };
  }
  if (parsed.view === "thread") {
    const threadId = nonEmptyString(parsed.threadId);
    if (!threadId) return null;
    const env = nonEmptyString(parsed.environmentId);
    return {
      view: "thread",
      environmentId: (env as EnvironmentId | undefined) ?? null,
      threadId: threadId as ThreadId,
    };
  }
  return null;
}

function loadSavedRoute(): Route | null {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? parseSavedRoute(parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function saveRoute(next: Route): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / disabled storage.
  }
}

function hashForRoute(next: Route): string {
  if (next.view === "outliner") return "outliner";
  if (next.view === "canvas") return "canvas";
  if (next.view === "new") return "";
  if (next.view === "issues") {
    return next.issueId ? `issues/${next.tab}/${encodeURIComponent(next.issueId)}` : `issues/${next.tab}`;
  }
  return next.environmentId
    ? `t/${encodeURIComponent(next.environmentId)}/${encodeURIComponent(next.threadId)}`
    : `t/${encodeURIComponent(next.threadId)}`;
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
  openNew() {
    applyRoute({ view: "new" }, "push");
  },
};
