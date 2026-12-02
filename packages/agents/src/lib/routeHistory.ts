/**
 * Pure bounded back/forward navigation stack for `@context/agents` routes.
 * Keeps in-app history working identically in standalone web and embedded desktop windows.
 */
import type { Route } from "./route.svelte";

const MAX_HISTORY = 50;

export interface RouteHistoryState {
  readonly entries: readonly Route[];
  readonly index: number;
}

/** Stable identity key for a route; ignores transient issue selection within the same tab. */
export function routeHistoryKey(route: Route): string {
  if (route.view === "thread") return `thread:${route.environmentId ?? ""}:${route.threadId}`;
  if (route.view === "issues") return `issues:${route.tab}`;
  return route.view;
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
  const current = state.entries[state.index];
  if (current && routeHistoryKey(current) === routeHistoryKey(next)) {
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
