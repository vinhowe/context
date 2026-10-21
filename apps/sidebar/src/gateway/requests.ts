// What the hook sends, checked: anything from the internet starts as unknown.
import type { Id } from "../shared/model";
import type { Ask } from "./go";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const MAX_NAME = 200;
const MAX_DEPTH = 6;
const ID = /^[0-9A-Z]{26}$/;
const WEEK_MS = 7 * 24 * 3600_000;
const SKEW_MS = 60_000;

const isName = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= MAX_NAME;
const isId = (v: unknown): v is Id => typeof v === "string" && ID.test(v);

export function readGo(v: unknown): (Ask & { at?: unknown }) | null {
  if (!isRecord(v) || !Array.isArray(v.path)) return null;
  const path = (v.path as unknown[]).filter(isName).map((n) => n.trim());
  if (!path.length || path.length !== v.path.length || path.length > MAX_DEPTH) return null;
  const under = v.under ?? null;
  if (under !== null && !isId(under)) return null;
  return { path, under, exact: v.exact === true, make: v.make !== false, at: v.at };
}

export function readFocus(v: unknown): { thread: Id; at?: unknown } | null {
  return isRecord(v) && isId(v.thread) ? { thread: v.thread, at: v.at } : null;
}

/** When the hook says it happened (a focus kept while the gateway couldn't be reached is sent
 *  later, as of when it was): believed within the last week, else now. */
export function whenSaid(at: unknown, now = Date.now()): number {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t > now - WEEK_MS && t < now + SKEW_MS ? Math.min(t, now) : now;
}

const isSession = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,100}$/.test(v);

/** A Claude Code session's id, if the hook said one. */
export const readSession = (v: unknown): string | undefined =>
  isRecord(v) && isSession(v.session) ? v.session : undefined;

/** Claude waiting on you in a session (its Stop or Notification hook), or not any more. */
export function readWait(
  v: unknown,
): { thread: Id; session: string; for: "reply" | "answer" | null; at?: unknown } | null {
  if (!isRecord(v) || !isId(v.thread) || !isSession(v.session)) return null;
  const why = v.for === "reply" || v.for === "answer" ? v.for : v.for === null ? null : undefined;
  return why === undefined ? null : { thread: v.thread, session: v.session, for: why, at: v.at };
}
