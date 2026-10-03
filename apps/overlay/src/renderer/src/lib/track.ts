/** Read values only so the enclosing `$effect` re-runs when they change: Svelte tracks every
 *  read, and the arguments are read at the call site. */
export function track(..._values: unknown[]): void {
  /* nothing to do: evaluating the arguments was the point */
}
