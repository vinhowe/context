import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

/**
 * The selected view, kept in the URL hash so reloads and back/forward work. A thread names its
 * machine: `#t/<machine>/<thread>`. The older `#t/<thread>` means this app's own machine.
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

let current = $state<Route>(parseRoute(window.location.hash));
window.addEventListener("hashchange", () => {
  current = parseRoute(window.location.hash);
});

export const route = {
  get current(): Route {
    return current;
  },
  openThread(environmentId: EnvironmentId, threadId: ThreadId) {
    window.location.hash = `t/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  },
  openNew() {
    window.location.hash = "";
  },
};
