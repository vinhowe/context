/**
 * Pure queue-ordering and inline-edit helpers matching T3's `queued-run.reorder`
 * (`beforeRunId: RunId | null`) and `queued-run.edit` semantics.
 */
import type { RunId } from "@t3tools/contracts";

export interface ReorderInstruction {
  readonly runId: RunId;
  readonly beforeRunId: RunId | null;
}

export interface QueuedEditResolution {
  readonly kind: "empty" | "unchanged" | "changed";
  readonly text: string;
}

/**
 * Compute the `queued-run.reorder` target for moving the entry at `fromIndex` to `toIndex`.
 * Matches T3's server algorithm: remove `moving`, then insert before `beforeRunId` (or at the end when `null`).
 */
export function computeReorderTarget(
  items: readonly { readonly runId: RunId }[],
  fromIndex: number,
  toIndex: number,
): ReorderInstruction | null {
  if (fromIndex < 0 || fromIndex >= items.length) return null;
  if (toIndex < 0 || toIndex >= items.length || toIndex === fromIndex) return null;
  const moving = items[fromIndex];
  if (!moving) return null;
  const withoutMoving = items.filter((_, idx) => idx !== fromIndex);
  return { runId: moving.runId, beforeRunId: withoutMoving[toIndex]?.runId ?? null };
}

/** Compute the reorder instruction for shifting `runId` one slot earlier (`-1`) or later (`+1`). */
export function computeMoveDelta(
  items: readonly { readonly runId: RunId }[],
  runId: RunId,
  delta: -1 | 1,
): ReorderInstruction | null {
  const fromIndex = items.findIndex((item) => item.runId === runId);
  if (fromIndex < 0) return null;
  return computeReorderTarget(items, fromIndex, fromIndex + delta);
}

/** Whether the queued row at `index` can move earlier (`up`) or later (`down`). */
export function canMoveQueued(count: number, index: number, direction: "up" | "down"): boolean {
  if (count <= 1) return false;
  return direction === "up" ? index > 0 : index >= 0 && index < count - 1;
}

/** Mirror T3's server-side `queued-run.reorder` array transformation. */
export function applyReorder<T extends { readonly runId: RunId }>(
  items: readonly T[],
  runId: RunId,
  beforeRunId: RunId | null,
): T[] {
  const moving = items.find((item) => item.runId === runId);
  if (!moving) return [...items];
  const withoutMoving = items.filter((item) => item.runId !== runId);
  const beforeIndex =
    beforeRunId === null ? withoutMoving.length : withoutMoving.findIndex((item) => item.runId === beforeRunId);
  if (beforeIndex < 0) return [...items];
  return [...withoutMoving.slice(0, beforeIndex), moving, ...withoutMoving.slice(beforeIndex)];
}

/** Validate and classify an inline queued-message edit before dispatching `queued-run.edit`. */
export function resolveQueuedEditText(draft: string, original: string): QueuedEditResolution {
  const trimmed = draft.trim();
  if (trimmed.length === 0) return { kind: "empty", text: "" };
  if (trimmed === original.trim()) return { kind: "unchanged", text: trimmed };
  return { kind: "changed", text: trimmed };
}
