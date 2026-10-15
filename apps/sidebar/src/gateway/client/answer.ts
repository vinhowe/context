// What the thread hook (hook.ts) answers a prompt with. A session has no thread until a message
// starts with #name (found or made; prompt.ts reads it), and until then nothing is sent; after
// that, each message says you're in its thread (a switch to it, from device "claude-<machine>")
// and answers Claude if it was waiting on you (wait.ts), through the threads gateway on neutron. When the gateway can't be reached, the focus is kept
// here, as of when it was, and sent with the next message that gets through. Scripts (-p, the
// SDK) and what the app itself sends are left alone.
import { join } from "node:path";
import { call, DIR, isRecord, readConfig, readJson, writeJson, type Config } from "./common.ts";
import { fromTheApp, readGo, scripted, type GoAsk } from "./prompt.ts";

const SESSIONS = join(DIR, "sessions.json");
const QUEUE = join(DIR, "queue.json");
const KEEP_MS = 60 * 24 * 3600_000;
const HOW =
  'Start a message with #name (a thread, found or made), #"two words", #parent/name, or #/name (inside this session\'s thread).';

interface Held {
  thread: string;
  title: string;
  at: string;
}
interface Out {
  decision?: "block";
  reason?: string;
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: "UserPromptSubmit"; suppressOriginalPrompt: boolean };
}

const isHeld = (v: unknown): v is Held =>
  isRecord(v) && typeof v.thread === "string" && typeof v.title === "string" && typeof v.at === "string";

/** Each session's thread, as last gone to. */
export function sessions(): Record<string, Held> {
  const v = readJson(SESSIONS);
  return isRecord(v) ? Object.fromEntries(Object.entries(v).filter((kv): kv is [string, Held] => isHeld(kv[1]))) : {};
}

function hold(session: string, held: Held | null): void {
  const now = Date.now();
  const kept = Object.entries(sessions()).filter(([s, h]) => s !== session && now - Date.parse(h.at) < KEEP_MS);
  writeJson(SESSIONS, Object.fromEntries(held ? [...kept, [session, held]] : kept));
}

const block = (reason: string, quiet = false): Out => ({
  decision: "block",
  reason,
  ...(quiet ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } } : {}),
});

/** Focuses kept while the gateway was out of reach, sent in order; stops at the first that
 *  still can't go. */
async function flush(c: Config): Promise<void> {
  const v = readJson(QUEUE);
  const queue = Array.isArray(v) ? v.filter(isHeld) : [];
  while (queue.length) {
    const [next] = queue;
    if (!next || !(await call(c, "/focus", next))) break;
    queue.shift();
  }
  writeJson(QUEUE, queue);
}

function keep(held: Held): void {
  const v = readJson(QUEUE);
  writeJson(QUEUE, [...(Array.isArray(v) ? v.filter(isHeld) : []), held]);
}

async function goTo(c: Config, session: string, ask: GoAsk): Promise<Out> {
  const under = ask.relative ? (sessions()[session]?.thread ?? null) : null;
  if (ask.relative && !under) return block(`This session has no thread to start one inside yet. ${HOW}`);
  await flush(c);
  const at = new Date().toISOString();
  const r = await call(c, "/go", { path: ask.path, under, exact: ask.exact, at, session });
  if (!r) return block(`Couldn't reach the threads gateway (${c.url}); this session's thread is as it was.`);
  const went = wentTo(r);
  if (typeof went === "string") return block(went);
  hold(session, { ...went.held, at });
  return ask.rest ? { systemMessage: went.said } : block(`${went.said}. Nothing else was sent.`, true);
}

/** The gateway's answer to /go: where the session is now, or why it isn't anywhere new. */
function wentTo(r: Record<string, unknown>): { held: Omit<Held, "at">; said: string } | string {
  if (Array.isArray(r.ambiguous)) {
    const name = typeof r.name === "string" ? r.name : "";
    return `#${name} could be: ${r.ambiguous.join(", ")}. Type more of its name, or #"${name}" for one by that name.`;
  }
  if (typeof r.thread !== "string" || typeof r.title !== "string") return "The gateway answered oddly.";
  const made = Array.isArray(r.created) && r.created.length > 0;
  // (Others called the same, not taken: said, so a wrong one is a switch in the sidebar away.)
  const others = Array.isArray(r.others) ? r.others.filter((o) => typeof o === "string") : [];
  const also = others.length ? ` (also called that: ${others.join("; ")})` : "";
  return { held: { thread: r.thread, title: r.title }, said: `${made ? "A new thread" : "Now in"}: ${r.title}${also}` };
}

async function stayIn(c: Config, session: string): Promise<Out> {
  const held = sessions()[session];
  if (!held) return block(`This session isn't in a thread yet, so nothing was sent. ${HOW}`);
  await flush(c);
  const at = new Date().toISOString();
  const r = await call(c, "/focus", { thread: held.thread, at, session });
  if (!r) keep({ ...held, at });
  else if (r.gone === true) {
    hold(session, null);
    return block(`${held.title} isn't there any more (deleted), so nothing was sent. ${HOW}`);
  } else if (typeof r.title === "string") hold(session, { ...held, title: r.title, at });
  return {};
}

export async function answer(input: unknown, env: NodeJS.ProcessEnv): Promise<Out> {
  if (!isRecord(input) || typeof input.session_id !== "string" || typeof input.prompt !== "string") return {};
  if (scripted(env) || fromTheApp(input.prompt)) return {};
  const c = readConfig();
  if (!c) return block(`The thread hook isn't set up on this machine (${DIR}/config.json). Or: CLAUDE_THREAD=off.`);
  const ask = readGo(input.prompt);
  try {
    return await (ask ? goTo(c, input.session_id, ask) : stayIn(c, input.session_id));
  } catch (e) {
    return block(`Thread hook: ${e instanceof Error ? e.message : String(e)}`);
  }
}
