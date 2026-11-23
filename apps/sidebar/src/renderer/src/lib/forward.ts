// One name for whichever object it is now: `view` and `outline` (and the rows rendered) are the
// pane with the keyboard's (panes.svelte.ts), so the keys act there, while each pane draws from
// its own. Reads go through to the object `target()` gives at the moment (and, read reactively,
// follow it when it changes); so do writes.

/** An object that is always `target()`'s current one. */
export function forwarding<T extends object>(target: () => T): T {
  return new Proxy(target(), {
    get(_, key) {
      const t = target();
      const v: unknown = Reflect.get(t, key, t);
      const bound: unknown = typeof v === "function" ? v.bind(t) : v;
      return bound;
    },
    set(_, key, value) {
      const t = target();
      return Reflect.set(t, key, value, t);
    },
    has: (_, key) => Reflect.has(target(), key),
  });
}
