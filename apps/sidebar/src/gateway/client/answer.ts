// What the thread hook (hook.ts) answers a prompt with. A session has no thread until a message
// starts with #name (found or made; prompt.ts reads it), and until then nothing is sent; after
// that, each message says you're in its thread (a switch to it, from device "claude-<machine>")
// and answers Claude if it was waiting on you (wait.ts), through the threads gateway on neutron.
// A thread is the conversation's, not only the session's: resumed (reopened, or carried on from
// the phone) it has a new session id, and keeps its thread (convo.ts); with none, it may take
// its folder's, or one chosen by number (unthreaded.ts). When the gateway
// can't be reached, the focus is kept here, as of when it was, and sent with the next message
// that gets through. Scripts (-p, the SDK) and what the app itself sends are left alone.
import { join } from "node:path";
import { call, DIR, isRecord, readConfig, readJson, writeJson, type Config } from "./common.ts";
import { block, heldFor, HOW, settle, type Convo, type Out } from "./convo.ts";
import { hold, isHeld, type Held } from "./held.ts";
import { fromTheApp, readGo, scripted, type GoAsk } from "./prompt.ts";
import { unthreaded } from "./unthreaded.ts";

const QUEUE = join(DIR, "queue.json");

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

async function goTo(c: Config, cv: Convo, ask: GoAsk): Promise<Out> {
  const session = cv.session;
  const under = ask.relative ? (heldFor(cv)?.thread ?? null) : null;
  if (ask.relative && !under) return block(`This session has no thread to start one inside yet. ${HOW}`);
  await flush(c);
  const at = new Date().toISOString();
  const r = await call(c, "/go", { path: ask.path, under, exact: ask.exact, at, session });
  if (!r) return block(`Couldn't reach the threads gateway (${c.url}); this session's thread is as it was.`);
  const went = wentTo(r);
  if (typeof went === "string") return block(went);
  settle(cv, { ...went.held, at });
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

async function stayIn(c: Config, cv: Convo, prompt: string): Promise<Out> {
  await flush(c);
  const held = heldFor(cv);
  if (!held) return unthreaded(c, cv, prompt);
  const at = new Date().toISOString();
  const r = await call(c, "/focus", { thread: held.thread, at, session: cv.session });
  if (!r) keep({ ...held, at });
  else if (r.gone === true) {
    hold(cv.ids, null);
    return block(`${held.title} isn't there any more (deleted), so nothing was sent. ${HOW}`);
  }
  settle(cv, { ...held, title: typeof r?.title === "string" ? r.title : held.title, at });
  return {};
}

const convoOf = (input: Record<string, unknown>, session: string, env: NodeJS.ProcessEnv): Convo => ({
  session,
  ids: [session, env.CLAUDE_CODE_HOST_SESSION_ID],
  transcript: input.transcript_path,
  cwd: typeof input.cwd === "string" ? input.cwd : undefined,
});

export async function answer(input: unknown, env: NodeJS.ProcessEnv): Promise<Out> {
  if (!isRecord(input) || typeof input.session_id !== "string" || typeof input.prompt !== "string") return {};
  if (scripted(env) || fromTheApp(input.prompt)) return {};
  const c = readConfig();
  if (!c) return block(`The thread hook isn't set up on this machine (${DIR}/config.json). Or: CLAUDE_THREAD=off.`);
  const ask = readGo(input.prompt);
  const cv = convoOf(input, input.session_id, env);
  try {
    return await (ask ? goTo(c, cv, ask) : stayIn(c, cv, input.prompt));
  } catch (e) {
    return block(`Thread hook: ${e instanceof Error ? e.message : String(e)}`);
  }
}
