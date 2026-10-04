/** Read values only so the enclosing `$derived` or `$effect` re-runs when they change: Svelte
 *  tracks every read, and the arguments are read at the call site. Model entries are mutated in
 *  place, so anything derived from the model tracks `store.rev` this way. */
export function track(..._values: unknown[]): void {
  /* nothing to do: evaluating the arguments was the point */
}
