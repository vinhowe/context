/**
 * Tracks per-thread read watermarks (`lastVisitedAt`). Dispatches `thread.visit` to T3 servers
 * that support it while persisting a localStorage fallback for `t3@0.1.13` servers where
 * `shell.lastVisitedAt` is omitted.
 */
import { IsoDateTime, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { SvelteMap } from "svelte/reactivity";

import { threadNavKey } from "./sidebarSections";
import { dispatch, newCommandId } from "./t3";

const VISITED_STORAGE_KEY = "context:agents:visited:v1";
const VISIT_THROTTLE_MS = 10_000;
const MAX_STORED_ENTRIES = 500;

function readStringMap(storageKey: string): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStringMap(storageKey: string, map: ReadonlyMap<string, string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    const entries = [...map.entries()].slice(-MAX_STORED_ENTRIES);
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage quota or restricted iframe — keep in-memory state.
  }
}

const localVisited = new SvelteMap<string, string>(Object.entries(readStringMap(VISITED_STORAGE_KEY)));

/** Throttle metadata per thread key so streaming ticks do not spam `thread.visit` commands. */
const lastServerDispatch = new SvelteMap<string, { readonly atMs: number; readonly watermark: string }>();

/** Reactive local fallback `lastVisitedAt` for servers that omit `shell.lastVisitedAt`. */
export function localVisitedAt(environmentId: EnvironmentId, threadId: ThreadId): string | undefined {
  return localVisited.get(threadNavKey(environmentId, threadId));
}

/**
 * Records that the user viewed `(environmentId, threadId)` up to `visitedAt`.
 * Advances the local fallback watermark immediately and dispatches `thread.visit` to the server
 * (throttled while streaming, immediate on open or completion).
 */
export function recordThreadVisit(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly visitedAt: string;
  readonly serverSupportsVisits: boolean;
  readonly immediate?: boolean | undefined;
}): void {
  const key = threadNavKey(input.environmentId, input.threadId);
  const nextMs = Date.parse(input.visitedAt);
  if (Number.isNaN(nextMs)) return;

  const prev = localVisited.get(key);
  const prevMs = prev ? Date.parse(prev) : NaN;
  if (Number.isNaN(prevMs) || nextMs > prevMs) {
    localVisited.set(key, input.visitedAt);
    writeStringMap(VISITED_STORAGE_KEY, localVisited);
  }

  if (!input.serverSupportsVisits) return;

  const nowMs = Date.now();
  const prevDispatch = lastServerDispatch.get(key);
  const prevDispatchMs = prevDispatch ? Date.parse(prevDispatch.watermark) : NaN;
  if (!Number.isNaN(prevDispatchMs) && prevDispatchMs >= nextMs) return;
  if (!input.immediate && prevDispatch && nowMs - prevDispatch.atMs < VISIT_THROTTLE_MS) return;

  lastServerDispatch.set(key, { atMs: nowMs, watermark: input.visitedAt });
  void dispatch(input.environmentId, {
    type: "thread.visit",
    commandId: newCommandId(),
    threadId: input.threadId,
    visitedAt: IsoDateTime.make(input.visitedAt),
  }).catch(() => undefined);
}

/**
 * Seeds baseline local visit timestamps on first sight of threads from servers that omit
 * `lastVisitedAt` (such as `t3@0.1.13`): idle threads baseline at `completedAt ?? updatedAt`
 * (staying quiet), while already-working threads baseline at `workingStartedAt ?? updatedAt`
 * so their upcoming completion registers as Done (unread).
 */
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

function nowIso(): string {
  return new Date(Date.now()).toISOString();
}

export function seedLocalVisitBaselines(
  threads: readonly {
    readonly environmentId: string;
    readonly threadId: string;
    readonly status?: string | undefined;
    readonly workingStartedAt?: string | null | undefined;
    readonly completedAt?: string | null | undefined;
    readonly updatedAt?: string | undefined;
    readonly lastVisitedAt?: string | null | undefined;
  }[],
): void {
  let dirty = false;
  for (const thread of threads) {
    if (thread.lastVisitedAt != null) continue;
    const key = threadNavKey(thread.environmentId as EnvironmentId, thread.threadId as ThreadId);
    if (localVisited.has(key)) continue;
    const isWorking = thread.status === "working" || thread.status === "preparing" || thread.status === "waiting";
    const baseline = isWorking
      ? (thread.workingStartedAt ?? thread.updatedAt ?? EPOCH_ISO)
      : (thread.completedAt ?? thread.updatedAt ?? nowIso());
    localVisited.set(key, baseline);
    dirty = true;
  }
  if (dirty) writeStringMap(VISITED_STORAGE_KEY, localVisited);
}
