// Setting up the thread hook on this machine (install.sh runs it, with the gateway's address and
// THREAD_TOKEN): checks the token with the gateway, keeps it (config.json, this user only), and
// adds the hook to ~/.claude/settings.json, for every project (the old file kept beside it), on
// each event it runs on (hook.ts), and takes it off events it no longer runs on. Run again to change
// the token, or to bring the events up to date.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG, DIR, isRecord, writeJson } from "./common.ts";

const SETTINGS = join(homedir(), ".claude", "settings.json");
const MARK = "thread-hook/hook.ts";

/** The token is good if the gateway answers a request with nothing in it as a bad request,
 *  not as unauthorized. */
async function check(url: string, token: string): Promise<void> {
  const res = await fetch(`${url}/go`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) throw new Error("the gateway doesn't know that token");
  if (res.status !== 400) throw new Error(`the gateway answered ${String(res.status)}`);
}

/** The hook's command for each event it runs on, and what it matches there. */
function entries(): Record<string, { matcher?: string; command: string }> {
  // Node by its full path: the desktop app's hooks don't get a login shell's PATH.
  const node = `"${process.execPath}" --experimental-strip-types --no-warnings "${join(DIR, "hook.ts")}"`;
  return { UserPromptSubmit: { command: node } };
}

/** The events it once ran on and doesn't now (Claude waiting on you, dropped 2026-10-21). */
const DROPPED = ["Stop", "Notification", "PostToolUse"];

type Hooks = Record<string, unknown>;

const listed = (hooks: Hooks, event: string): unknown[] =>
  Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];

/** Off the events it no longer runs on: each of their entries that runs this hook goes (an event
 *  left with none goes too). The hooks as they are then, and the events it came off. */
function dropOld(hooks: Hooks): { hooks: Hooks; off: string[] } {
  const off = DROPPED.filter((e) => listed(hooks, e).some((h) => JSON.stringify(h).includes(MARK)));
  const left = Object.entries(hooks).flatMap(([event, v]): [string, unknown][] => {
    if (!off.includes(event)) return [[event, v]];
    const kept = listed(hooks, event).filter((h) => !JSON.stringify(h).includes(MARK));
    return kept.length ? [[event, kept]] : [];
  });
  return { hooks: Object.fromEntries(left), off };
}

/** On each event it runs on that it isn't on yet: the events it was added to. */
function addNew(hooks: Hooks): string[] {
  const added: string[] = [];
  for (const [event, { matcher, command }] of Object.entries(entries())) {
    const before = listed(hooks, event);
    if (JSON.stringify(before).includes(MARK)) continue;
    hooks[event] = [...before, { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command, timeout: 10 }] }];
    added.push(event);
  }
  return added;
}

/** The hook on each event it isn't on yet, and off those it no longer runs on; what changed. */
function addHook(): string {
  const v: unknown = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
  if (!isRecord(v)) throw new Error(`${SETTINGS} isn't a JSON object`);
  const all: Hooks = isRecord(v.hooks) ? { ...v.hooks } : {};
  const added = addNew(all);
  const { hooks, off } = dropOld(all);
  if (!added.length && !off.length) return "already in";
  if (existsSync(SETTINGS)) copyFileSync(SETTINGS, `${SETTINGS}.before-thread-hook`);
  writeFileSync(SETTINGS, JSON.stringify({ ...v, hooks }, null, 2) + "\n");
  const said = [added.length ? `added on ${added.join(", ")}` : "", off.length ? `taken off ${off.join(", ")}` : ""];
  return said.filter(Boolean).join("; ");
}

const [url] = process.argv.slice(2);
const token = process.env.THREAD_TOKEN?.trim();
if (!url || !token) {
  console.error("usage: THREAD_TOKEN=… node --experimental-strip-types setup.ts <gateway url>");
  process.exit(1);
}
await check(url, token);
writeJson(CONFIG, { url, token });
console.log(`Token kept in ${CONFIG}.`);
console.log(`The hook in ${SETTINGS}: ${addHook()}.`);
console.log("New Claude Code sessions ask for a thread: start a message with #name.");
