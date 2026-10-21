// Which thread each Claude Code session is in, kept on this machine: a file per session
// (sessions/<id>.json), so two sessions' hooks running at once can't write over each other.
// (Earlier, one sessions.json held them all; it's still read.) Kept 60 days from last use.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DIR, isRecord, readJson, writeJson } from "./common.ts";

const SESSIONS = join(DIR, "sessions");
const OLD = join(DIR, "sessions.json");
const KEEP_MS = 60 * 24 * 3600_000;
const SESSION = /^[\w-]{1,100}$/;

export interface Held {
  thread: string;
  title: string;
  at: string;
}

export const isHeld = (v: unknown): v is Held =>
  isRecord(v) && typeof v.thread === "string" && typeof v.title === "string" && typeof v.at === "string";

/** The thread `session` is in, if it's in one. */
export function heldBy(session: string | undefined): Held | undefined {
  if (!session || !SESSION.test(session)) return undefined;
  const own = readJson(join(SESSIONS, `${session}.json`));
  if (isHeld(own)) return own;
  const old = readJson(OLD);
  const was = isRecord(old) ? old[session] : undefined;
  return isHeld(was) ? was : undefined;
}

/** Each of `sessions` (ids of one conversation) is in `held`'s thread, or (null) in none. */
export function hold(sessions: (string | undefined)[], held: Held | null): void {
  for (const s of sessions) {
    if (!s || !SESSION.test(s)) continue;
    const file = join(SESSIONS, `${s}.json`);
    if (held) {
      mkdirSync(SESSIONS, { recursive: true, mode: 0o700 });
      writeJson(file, held);
    } else rmSync(file, { force: true });
  }
  forgetOld();
}

/** Sessions not used in 60 days are forgotten. */
function forgetOld(): void {
  if (!existsSync(SESSIONS)) return;
  const now = Date.now();
  for (const f of readdirSync(SESSIONS)) {
    const file = join(SESSIONS, f);
    if (now - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true });
  }
}
