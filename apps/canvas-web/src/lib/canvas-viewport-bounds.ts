export interface ViewportBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** Resolve visible bounds of the enclosing `[data-canvas-root]` container (fallback to document viewport). */
export function getCanvasContainerBounds(el: Element | null | undefined): ViewportBounds {
  const root = el?.closest("[data-canvas-root]");
  if (root) {
    const r = root.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    }
  }
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const width = docEl?.clientWidth ?? 0;
  const height = docEl?.clientHeight ?? 0;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
}

/** Compute centered top-anchored popover coordinates clamped inside `bounds` (in viewport px). */
export function clampPopoverAboveAnchor(
  anchor: { readonly left: number; readonly top: number; readonly width: number },
  bounds: ViewportBounds,
  halfWidth: number,
  margin = 8,
): { left: number; bottom: number } {
  const minLeft = bounds.left + halfWidth + margin;
  const maxLeft = Math.max(minLeft, bounds.right - halfWidth - margin);
  const left = Math.min(Math.max(anchor.left + anchor.width / 2, minLeft), maxLeft);
  const docH = typeof document !== "undefined" ? document.documentElement.clientHeight : bounds.bottom;
  const bottom = Math.max(margin, docH - anchor.top + margin);
  return { left, bottom };
}

/** True when focus remains inside `hostEl` or moves to a floating canvas inspector/popover companion. */
export function isFocusWithinEditorScope(
  hostEl: { contains(node: Node): boolean } | null | undefined,
  related: EventTarget | null,
): boolean {
  if (!(related instanceof Node)) return false;
  if (hostEl?.contains(related)) return true;
  const el = related instanceof Element ? related : related.parentElement;
  return el?.closest("[data-editor-companion], [data-selection-bar]") !== null;
}

/** True when focus currently resides inside a floating inspector companion (so editor remounts don't steal it). */
export function isActiveFocusInEditorCompanion(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  return active instanceof Element && active.closest("[data-editor-companion], [data-selection-bar]") !== null;
}
