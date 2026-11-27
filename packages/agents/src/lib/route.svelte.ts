import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ISSUE_TABS, type IssueTab } from "./issues.svelte";

/**
 * The selected view, kept in the URL hash when running standalone (so reloads and back/forward
 * work), or in-memory when embedded inside another host window. A thread names its machine:
 * `#t/<machine>/<thread>`. The older `#t/<thread>` means this app's own machine.
 */
export type Route =
  | { readonly view: "new" }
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

let hashRouting = true;
let current = $state<Route>(parseRoute(typeof window === "undefined" ? "" : window.location.hash));

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    if (hashRouting) current = parseRoute(window.location.hash);
  });
}

/** Disable URL-hash routing when embedded inside a host window that owns `window.location.hash`. */
export function setHashRouting(enabled: boolean): void {
  hashRouting = enabled;
}

export const route = {
  get current(): Route {
    return current;
  },
  openThread(environmentId: EnvironmentId, threadId: ThreadId) {
    current = { view: "thread", environmentId, threadId };
    if (hashRouting && typeof window !== "undefined") {
      window.location.hash = `t/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
    }
  },
  openIssues(tab: IssueTab = "ready", issueId?: string) {
    current = { view: "issues", tab, ...(issueId ? { issueId } : {}) };
    if (hashRouting && typeof window !== "undefined") {
      window.location.hash = issueId ? `issues/${tab}/${encodeURIComponent(issueId)}` : `issues/${tab}`;
    }
  },
  openNew() {
    current = { view: "new" };
    if (hashRouting && typeof window !== "undefined") {
      window.location.hash = "";
    }
  },
};
