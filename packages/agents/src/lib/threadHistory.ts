/**
 * Pure pagination and scroll-position preservation helpers for bounded thread history snapshots.
 */
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";

/** Distance from the top of the transcript scroller at which older history auto-loads. */
export const TOP_LOAD_THRESHOLD_PX = 160;

export interface AutoLoadEarlierInput {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly hasError: boolean;
  readonly itemCount: number;
}

export interface ScrollAnchorSnapshot {
  readonly anchorId: string | null;
  readonly anchorOffsetTop: number | null;
  readonly scrollTop: number;
  readonly scrollHeight: number;
}

/** Whether the top-of-transcript history bar should be rendered. */
export function shouldShowHistoryControl(
  history: Pick<ThreadHistoryMeta, "hasMoreHistory" | "loading" | "error">,
): boolean {
  return history.hasMoreHistory || history.loading || history.error !== null;
}

/** Whether scrolling near the top should trigger an automatic older-page fetch. */
export function shouldAutoLoadEarlier(input: AutoLoadEarlierInput): boolean {
  if (!input.hasMoreHistory || input.loading || input.hasError || input.itemCount === 0) return false;
  if (input.scrollHeight <= input.clientHeight) return false;
  return input.scrollTop <= TOP_LOAD_THRESHOLD_PX;
}

/**
 * Computes the `scrollTop` that keeps the reader anchored after older rows prepend above.
 * Prefers the recorded anchor element's viewport offset delta; falls back to total height delta.
 */
export function computePreservedScrollTop(
  before: ScrollAnchorSnapshot,
  after: { readonly scrollHeight: number; readonly anchorOffsetTop: number | null },
): number {
  if (before.anchorOffsetTop !== null && after.anchorOffsetTop !== null) {
    return Math.max(0, before.scrollTop + (after.anchorOffsetTop - before.anchorOffsetTop));
  }
  const heightDelta = Math.max(0, after.scrollHeight - before.scrollHeight);
  return Math.max(0, before.scrollTop + heightDelta);
}

function anchorOffset(scroller: HTMLElement, anchorId: string | null): number | null {
  if (!anchorId) return null;
  const el = scroller.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(anchorId)}"]`);
  return el ? el.getBoundingClientRect().top - scroller.getBoundingClientRect().top : null;
}

/** Captures the current top-most item's position before older history rows prepend above it. */
export function captureScrollAnchor(scroller: HTMLElement, anchorId: string | null): ScrollAnchorSnapshot {
  return {
    anchorId,
    anchorOffsetTop: anchorOffset(scroller, anchorId),
    scrollTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
  };
}

/** Restores `scroller.scrollTop` so previously visible items stay in place after prepend. */
export function restoreScrollAnchor(scroller: HTMLElement, snapshot: ScrollAnchorSnapshot): void {
  scroller.scrollTop = computePreservedScrollTop(snapshot, {
    scrollHeight: scroller.scrollHeight,
    anchorOffsetTop: anchorOffset(scroller, snapshot.anchorId),
  });
}
