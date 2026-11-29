/** The element for an entry, marked with `data-nav-id`. */
function entryElement(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(id)}"]`);
}

/**
 * Scrolls the least that shows `element` synchronously without smooth-scroll animation.
 * An element taller than the pane shows its top, so moving onto a long reply starts at its beginning.
 */
export function revealElement(scroller: HTMLElement, element: HTMLElement | null, margin = 8): void {
  if (!element) return;
  const pane = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const top = box.top - pane.top - margin;
  const bottom = box.bottom - pane.bottom + margin;
  if (top < 0 || box.height + 2 * margin > pane.height) scroller.scrollTop += top;
  else if (bottom > 0) scroller.scrollTop += bottom;
}

/**
 * Scrolls the least that shows the entry. An entry taller than the pane shows its top, so moving
 * onto a long reply starts at its beginning.
 */
export function reveal(scroller: HTMLElement, id: string, margin = 8) {
  revealElement(scroller, entryElement(scroller, id), margin);
}

/** The entry under the middle of the pane, for moving the cursor after a scroll. */
export function entryAtMiddle(scroller: HTMLElement): string | null {
  const pane = scroller.getBoundingClientRect();
  const middle = pane.top + pane.height / 2;
  let nearest: { id: string; distance: number } | null = null;
  for (const element of scroller.querySelectorAll<HTMLElement>("[data-nav-id]")) {
    const box = element.getBoundingClientRect();
    const distance = box.top > middle ? box.top - middle : box.bottom < middle ? middle - box.bottom : 0;
    const id = element.dataset.navId;
    if (id !== undefined && (nearest === null || distance < nearest.distance)) nearest = { id, distance };
  }
  return nearest?.id ?? null;
}

/** Whether any of the entry is on screen in the pane. */
export function isVisible(scroller: HTMLElement, id: string): boolean {
  const element = entryElement(scroller, id);
  if (!element) return false;
  const pane = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return box.bottom > pane.top && box.top < pane.bottom;
}
