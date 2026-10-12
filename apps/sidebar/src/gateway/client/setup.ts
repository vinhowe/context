// Setting up the thread hook on this machine (install.sh runs it, with the gateway's address and
// THREAD_TOKEN): checks the token with the gateway, keeps it (config.json, this user only), and
// adds the hook to ~/.claude/settings.json, for every project (the old file kept beside it).
// Run again to change the token; the hook is added once.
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

function addHook(): string {
  const v: unknown = existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
  if (!isRecord(v)) throw new Error(`${SETTINGS} isn't a JSON object`);
  if (JSON.stringify(v.hooks ?? {}).includes(MARK)) return "already in";
  const hooks = isRecord(v.hooks) ? v.hooks : {};
  const before = Array.isArray(hooks.UserPromptSubmit) ? (hooks.UserPromptSubmit as unknown[]) : [];
  // Node by its full path: the desktop app's hooks don't get a login shell's PATH.
  const command = `"${process.execPath}" --experimental-strip-types --no-warnings "${join(DIR, "hook.ts")}"`;
  const entry = { hooks: [{ type: "command", command, timeout: 10 }] };
  if (existsSync(SETTINGS)) copyFileSync(SETTINGS, `${SETTINGS}.before-thread-hook`);
  const next = { ...v, hooks: { ...hooks, UserPromptSubmit: [...before, entry] } };
  writeFileSync(SETTINGS, JSON.stringify(next, null, 2) + "\n");
  return "added";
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
