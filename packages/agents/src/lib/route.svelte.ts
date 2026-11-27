import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

/**
 * The selected view, kept in the URL hash when running standalone (so reloads and back/forward
 * work), or in-memory when embedded inside another host window. A thread names its machine:
 * `#t/<machine>/<thread>`. The older `#t/<thread>` means this app's own machine.
 */
export type Route =
  | { readonly view: "new" }
  | {
      readonly view: "thread";
      /** Null for a link from before machines: this app's own. */
      readonly environmentId: EnvironmentId | null;
      readonly threadId: ThreadId;
    };

function parseRoute(hash: string): Route {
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
  openNew() {
    current = { view: "new" };
    if (hashRouting && typeof window !== "undefined") {
      window.location.hash = "";
    }
  },
};
