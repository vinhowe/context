import type { OlderSettled, OlderSettledPages, OlderSettledScope } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, OrchestrationV2ThreadFamily } from "@t3tools/contracts";
import type { Atom, AtomRegistry } from "effect/reactivity";

const DEFAULT_MAX_OLDER_SETTLED_PAGES = 20;

export interface OlderSettledAtomsLike {
  readonly olderSettledAtom: (environmentId: EnvironmentId) => Atom.Atom<OlderSettled | null>;
  readonly pagesAtom: (scope: OlderSettledScope, pages: number) => Atom.Atom<OlderSettledPages>;
  readonly pageRowsAtom: (
    scope: OlderSettledScope,
    pages: number,
  ) => Atom.Atom<ReadonlyArray<OrchestrationV2ThreadFamily>>;
  readonly rowsKey: (scope: OlderSettledScope, pages: number) => string;
}

export interface ThreadFamilyMountLike {
  readonly mountRows: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    key: string,
    rows: Atom.Atom<ReadonlyArray<OrchestrationV2ThreadFamily>>,
  ) => () => void;
}

interface EnvLoaderState {
  requestedPages: number;
  mountRelease: (() => void) | null;
  pagesUnsub: (() => void) | null;
  olderUnsub: (() => void) | null;
}

function hasOmittedThreads(older: OlderSettled | null): boolean {
  if (older === null) return false;
  for (const count of older.counts.values()) {
    if (count > 0) return true;
  }
  return false;
}

/**
 * Loads omitted `olderSettled` pages per environment into `threadFamilies.snapshotAtom` so every
 * non-archived thread stays visible in sidebars and Quick Switcher when T3's `subscribeShell`
 * trims settled threads past `NEWEST_SETTLED_KEPT`.
 */
export function createOlderSettledLoader(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly olderSettled: OlderSettledAtomsLike;
  readonly threadFamilies: ThreadFamilyMountLike;
  readonly maxPages?: number | undefined;
}): {
  readonly ensureMounted: (environmentId: EnvironmentId) => void;
  readonly dispose: (environmentId: EnvironmentId) => void;
} {
  const maxPages = input.maxPages ?? DEFAULT_MAX_OLDER_SETTLED_PAGES;
  const states = new Map<EnvironmentId, EnvLoaderState>();

  function releasePages(state: EnvLoaderState): void {
    state.pagesUnsub?.();
    state.pagesUnsub = null;
    state.mountRelease?.();
    state.mountRelease = null;
    state.requestedPages = 0;
  }

  function requestPages(environmentId: EnvironmentId, state: EnvLoaderState, pages: number): void {
    const scope: OlderSettledScope = { environmentId, projectIds: null };
    const nextRowsAtom = input.olderSettled.pageRowsAtom(scope, pages);
    const nextRelease = input.threadFamilies.mountRows(
      input.registry,
      environmentId,
      input.olderSettled.rowsKey(scope, pages),
      nextRowsAtom,
    );
    const prevRelease = state.mountRelease;
    const prevPagesUnsub = state.pagesUnsub;
    state.requestedPages = pages;
    state.mountRelease = nextRelease;
    state.pagesUnsub = null;
    prevPagesUnsub?.();
    prevRelease?.();

    const pagesAtom = input.olderSettled.pagesAtom(scope, pages);
    state.pagesUnsub = input.registry.subscribe(
      pagesAtom,
      (result) => {
        if (state.requestedPages !== pages) return;
        if (result.status !== "ready" || result.frontier === null || pages >= maxPages) return;
        queueMicrotask(() => {
          if (states.get(environmentId) === state && state.requestedPages === pages) {
            requestPages(environmentId, state, pages + 1);
          }
        });
      },
      { immediate: true },
    );
  }

  function ensureMounted(environmentId: EnvironmentId): void {
    if (states.has(environmentId)) return;
    const state: EnvLoaderState = {
      requestedPages: 0,
      mountRelease: null,
      pagesUnsub: null,
      olderUnsub: null,
    };
    states.set(environmentId, state);
    state.olderUnsub = input.registry.subscribe(
      input.olderSettled.olderSettledAtom(environmentId),
      (older) => {
        if (states.get(environmentId) !== state) return;
        if (!hasOmittedThreads(older)) {
          if (state.requestedPages > 0) releasePages(state);
          return;
        }
        if (state.requestedPages === 0) {
          queueMicrotask(() => {
            if (states.get(environmentId) === state && state.requestedPages === 0) {
              requestPages(environmentId, state, 1);
            }
          });
        }
      },
      { immediate: true },
    );
  }

  function dispose(environmentId: EnvironmentId): void {
    const state = states.get(environmentId);
    if (!state) return;
    states.delete(environmentId);
    state.olderUnsub?.();
    releasePages(state);
  }

  return { ensureMounted, dispose };
}
