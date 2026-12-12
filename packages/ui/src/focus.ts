/**
 * Defers reactive state updates triggered by `blur` / `focusout` off the synchronous DOM removal
 * stack.
 *
 * In Svelte 5, removing a DOM subtree that holds focus inside `{#if}` / `{#key}` / `{#each}`
 * synchronously dispatches `blur` and `focusout` during `remove_effect_dom` while `active_reaction`
 * is still the parent `BLOCK_EFFECT` (and in Chromium, before `isConnected` flips to `false`).
 * Writing `$state` synchronously inside those listeners throws `state_unsafe_mutation`, aborting
 * DOM teardown mid-subtree and discarding the rest of the Svelte flush batch.
 *
 * `afterFocusLoss` fast-paths internal focus moves via `relatedTarget`, otherwise waits one
 * microtask and invokes `fn` only if focus genuinely left `container` (or, when
 * `whenDisconnected` is true, if `container` itself was detached).
 */
export function afterFocusLoss(
  container: Element | null | undefined,
  event: FocusEvent,
  fn: (disconnected: boolean) => void,
  options?: { readonly whenDisconnected?: boolean },
): void {
  if (
    container &&
    event.relatedTarget !== null &&
    (typeof Node === "undefined" || event.relatedTarget instanceof Node) &&
    container.contains(event.relatedTarget as Node)
  ) {
    return;
  }
  const whenDisconnected = options?.whenDisconnected ?? false;
  queueMicrotask(() => {
    if (!container || !container.isConnected) {
      if (whenDisconnected) fn(true);
      return;
    }
    const doc = container.ownerDocument;
    if ((typeof doc.hasFocus !== "function" || doc.hasFocus()) && container.contains(doc.activeElement)) return;
    fn(false);
  });
}
