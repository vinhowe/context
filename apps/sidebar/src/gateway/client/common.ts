// What the hook and its setup share, on the machine they run on: where they keep things
// (~/.claude/thread-hook), and how they talk to the gateway. Standalone: only Node's own modules,
// run as TypeScript by Node itself (22.6 or later), since it's installed by downloading it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DIR = process.env.CLAUDE_THREAD_DIR ?? join(homedir(), ".claude", "thread-hook");
export const CONFIG = join(DIR, "config.json");

export interface Config {
  url: string;
  token: string;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** Written whole or not at all (another session's hook may be reading it). */
export function writeJson(file: string, v: unknown): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${String(process.pid)}`;
  writeFileSync(tmp, JSON.stringify(v, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

export function readConfig(): Config | null {
  const v = readJson(CONFIG);
  return isRecord(v) && typeof v.url === "string" && typeof v.token === "string"
    ? { url: v.url, token: v.token }
    : null;
}

/** The gateway's answer; null when it can't be reached (offline, or slow). A refused token is
 *  an error: retrying won't help. */
export async function call(c: Config, path: string, body: unknown): Promise<Record<string, unknown> | null> {
  let res: Response;
  try {
    res = await fetch(`${c.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${c.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    return null;
  }
  if (res.status === 401) throw new Error("the gateway refused this machine's token (run the setup again)");
  if (res.status >= 500) return null;
  const v: unknown = await res.json();
  if (!isRecord(v)) throw new Error("the gateway answered with something else");
  return v;
}
