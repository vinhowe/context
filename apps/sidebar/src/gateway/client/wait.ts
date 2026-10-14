// What the thread hook says when Claude is waiting on you in a session's thread: it finished its
// turn with nothing left running (Stop), or it's stuck until you answer a permission or a question (Notification); and that
// it went on again after such an answer (PostToolUse, run only while a session here is stuck:
// setup.ts). Nothing for a session with no thread, and nothing kept when the gateway can't be
// reached (a wait said late is no use).
import { rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { call, DIR, isRecord, readConfig } from "./common.ts";
import { sessions } from "./answer.ts";

/** One file per session stuck on an answer: while there are any, PostToolUse runs the hook. */
export const STUCK = join(DIR, "stuck");

/** What leaves Claude stuck until you answer (the Notification hook's types). */
const ASKS = new Set(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog"]);

type For = "reply" | "answer" | null;

/** What this hook event says about Claude waiting in `session`, if anything. */
function said(input: Record<string, unknown>, session: string): For | undefined {
  const event = input.hook_event_name;
  // A turn that ends with background work in flight (agents, shells: the hook's `background_tasks`)
  // isn't Claude done: it wakes again by itself when they report, so it isn't waiting on you.
  if (event === "Stop")
    return Array.isArray(input.background_tasks) && input.background_tasks.length > 0 ? null : "reply";
  if (event === "Notification") return ASKS.has(String(input.notification_type)) ? "answer" : undefined;
  if (event === "PostToolUse") return existsSync(join(STUCK, session)) ? null : undefined;
  return undefined;
}

function markStuck(session: string, stuck: boolean): void {
  const file = join(STUCK, session);
  if (!stuck) return rmSync(file, { force: true });
  mkdirSync(STUCK, { recursive: true, mode: 0o700 });
  writeFileSync(file, "");
}

export async function waitHook(input: unknown): Promise<void> {
  if (!isRecord(input) || typeof input.session_id !== "string") return;
  const session = input.session_id;
  const why = said(input, session);
  const held = sessions()[session];
  if (why === undefined || !held) return;
  markStuck(session, why === "answer");
  const c = readConfig();
  if (c) await call(c, "/wait", { thread: held.thread, session, for: why, at: new Date().toISOString() });
}
