export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ViewportBounds extends ViewportRect {
  readonly width: number;
  readonly height: number;
}

export interface ViewportMargins {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const DEFAULT_CARET_VIEWPORT_MARGINS: ViewportMargins = {
  left: 48,
  right: 48,
  top: 56,
  bottom: 80,
};

function isFiniteRect(r: ViewportRect): boolean {
  return Number.isFinite(r.left) && Number.isFinite(r.right) && Number.isFinite(r.top) && Number.isFinite(r.bottom);
}

function panAxisDelta(minTarget: number, maxTarget: number, safeMin: number, safeMax: number): number {
  const below = minTarget < safeMin;
  const above = maxTarget > safeMax;
  let delta = 0;
  if (below && above) delta = (safeMin + safeMax) * 0.5 - (minTarget + maxTarget) * 0.5;
  else if (above) delta = safeMax - maxTarget;
  else if (below) delta = safeMin - minTarget;
  return Math.abs(delta) < 0.5 ? 0 : delta;
}

/**
 * Compute the screen-pixel camera pan `(dx, dy)` needed to bring `target` (e.g. a live editor caret)
 * inside `viewport` with comfortable `margins` (each clamped to <= 25% of viewport span).
 * Uses `canvas.pan(dx, dy)` sign convention: negative `dx` shifts canvas content left (revealing right overflow).
 */
export function computeKeepRectInViewportPan(
  target: ViewportRect,
  viewport: ViewportBounds,
  margins: ViewportMargins = DEFAULT_CARET_VIEWPORT_MARGINS,
): { dx: number; dy: number } {
  if (!isFiniteRect(target) || !isFiniteRect(viewport) || viewport.width <= 0 || viewport.height <= 0) {
    return { dx: 0, dy: 0 };
  }
  const padL = Math.min(Math.max(0, margins.left), viewport.width * 0.25);
  const padR = Math.min(Math.max(0, margins.right), viewport.width * 0.25);
  const padT = Math.min(Math.max(0, margins.top), viewport.height * 0.25);
  const padB = Math.min(Math.max(0, margins.bottom), viewport.height * 0.25);
  return {
    dx: panAxisDelta(target.left, target.right, viewport.left + padL, viewport.right - padR),
    dy: panAxisDelta(target.top, target.bottom, viewport.top + padT, viewport.bottom - padB),
  };
}

/** True when an editor update stems from local typing/editing or keyboard caret navigation (not mouse clicks). */
export function shouldFollowEditorCaret(update: {
  readonly docChanged: boolean;
  readonly selectionSet: boolean;
  readonly transactions: readonly { isUserEvent(event: string): boolean }[];
}): boolean {
  if (update.docChanged) return true;
  if (!update.selectionSet) return false;
  return update.transactions.some((tr) => !tr.isUserEvent("select.pointer"));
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
