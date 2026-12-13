import { untrack } from "svelte";

/**
 * Run a side effect when `source()` changes, with `fn` executed inside `untrack(...)`.
 *
 * Only reactive reads inside `source()` become dependencies; reads inside `fn` (direct `$state`,
 * `$derived`, helper calls, or controller getters) never accidentally subscribe or re-trigger
 * cleanup mid-flight. Prefer `watch` over raw `$effect` whenever an effect performs async work,
 * caches results, or writes local `$state`.
 */
type WatchCallback<T> = ((value: T) => (() => void) | undefined) | ((value: T) => void);

export function watch<T>(source: () => T, fn: WatchCallback<T>): void {
  // Memoize through `$derived.by` so reading a primitive field off a replaced object
  // (e.g. `watch(() => surface.focusSeq, ...)`) only re-fires when the value itself changes.
  const tracked = $derived.by(source);
  // invariant-ignore: no-unreasoned-effect -- explicit-dependency wrapper around $effect + untrack
  $effect(() => {
    const value = tracked;
    const cleanup = untrack(() => fn(value));
    if (typeof cleanup === "function") return cleanup;
    return undefined;
  });
}
