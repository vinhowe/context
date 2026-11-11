// Which panes are drawn, in a window that may not have grown yet (main/window.ts widens it at once,
// but the renderer hears so a moment later): as many as fit, each the strip's width, so nothing
// reflows. The one with the keyboard is always among them and stays at the screen's edge for as long
// as it can; the panes before it come into view as the window grows away from the edge, then the
// ones after.

/** The first and last index drawn (inclusive) of `n` panes, `at` the one with the keyboard. */
export function drawn(n: number, at: number, fit: number, side: "left" | "right"): [number, number] {
  const k = Math.max(1, Math.min(n, fit));
  // Growing leftward (docked right): the ones before `at` first; docked left, the ones after.
  const first = side === "right" ? Math.max(0, Math.min(at - k + 1, n - k)) : Math.min(at, n - k);
  return [Math.max(0, first), Math.max(0, first) + k - 1];
}

/** How many panes of the strip's width fit in the window as wide as it is now (a pixel's rounding
 *  aside). */
export const fits = (width: number, strip: number): number => Math.floor((width + 2) / Math.max(1, strip));
