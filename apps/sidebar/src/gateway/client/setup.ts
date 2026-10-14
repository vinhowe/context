// Setting up the thread hook on this machine (install.sh runs it, with the gateway's address and
// THREAD_TOKEN): checks the token with the gateway, keeps it (config.json, this user only), and
// adds the hook to ~/.claude/settings.json, for every project (the old file kept beside it), on
// each event it runs on (hook.ts). Run again to change the token, or to add it on new events.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG, DIR, isRecord, writeJson } from "./common.ts";
import { STUCK } from "./wait.ts";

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

/** The hook's command for each event it runs on, and what it matches there. PostToolUse runs it
 *  only while a session here is stuck on an answer (wait.ts), and is otherwise a shell test. */
function entries(): Record<string, { matcher?: string; command: string }> {
  // Node by its full path: the desktop app's hooks don't get a login shell's PATH.
  const node = `"${process.execPath}" --experimental-strip-types --no-warnings "${join(DIR, "hook.ts")}"`;
  return {
    UserPromptSubmit: { command: node },
    Stop: { command: node },
    Notification: { matcher: "permission_prompt|elicitation_dialog|elicitation_url_dialog", command: node },
    PostToolUse: { command: `test -n "$(ls -A "${STUCK}" 2>/dev/null)" || exit 0; exec ${node}` },
  };
}

/** The hook on each event it isn't on yet; what was added. */
function addHook(): string {
  const v: unknown = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
  if (!isRecord(v)) throw new Error(`${SETTINGS} isn't a JSON object`);
  const hooks = isRecord(v.hooks) ? { ...v.hooks } : {};
  const added: string[] = [];
  for (const [event, { matcher, command }] of Object.entries(entries())) {
    const before = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    if (JSON.stringify(before).includes(MARK)) continue;
    hooks[event] = [...before, { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command, timeout: 10 }] }];
    added.push(event);
  }
  if (!added.length) return "already in";
  if (existsSync(SETTINGS)) copyFileSync(SETTINGS, `${SETTINGS}.before-thread-hook`);
  writeFileSync(SETTINGS, JSON.stringify({ ...v, hooks }, null, 2) + "\n");
  return `added on ${added.join(", ")}`;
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
