// How a conversation with no thread gets one without a name typed: the thread last used in its
// folder (or the nearest folder around it, short of home), or a number sent alone right after
// the list a held-back message showed. Both kept on this machine, a file each.
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DIR, isRecord, readJson, writeJson } from "./common.ts";
import { isHeld, type Held } from "./held.ts";

const FOLDERS = join(DIR, "folders");
const LISTS = join(DIR, "lists");
const SESSION = /^[\w-]{1,100}$/;

const folderFile = (cwd: string) =>
  join(FOLDERS, `${createHash("sha256").update(cwd).digest("hex").slice(0, 32)}.json`);

/** `held` is the thread last used in `cwd`. */
export function rememberFolder(cwd: string | undefined, held: Held): void {
  if (!cwd) return;
  mkdirSync(FOLDERS, { recursive: true, mode: 0o700 });
  writeJson(folderFile(cwd), { ...held, cwd });
}

export function forgetFolder(cwd: string): void {
  rmSync(folderFile(cwd), { force: true });
}

/** The thread last used in `cwd`, or in the nearest folder around it (home itself, and the root,
 *  only when it's that one: a session there could be about anything). */
export function folderThread(cwd: string | undefined): (Held & { cwd: string }) | undefined {
  const home = homedir();
  for (let at = cwd; at; at = dirname(at)) {
    if (at !== cwd && (at === home || at === dirname(at))) return undefined;
    const v = readJson(folderFile(at));
    if (isHeld(v) && isRecord(v) && v.cwd === at) return { ...v, cwd: at };
    if (at === dirname(at)) return undefined;
  }
  return undefined;
}

export interface Choice {
  thread: string;
  title: string;
  says?: string;
}

const isChoice = (v: unknown): v is Choice =>
  isRecord(v) && typeof v.thread === "string" && typeof v.title === "string";

/** The list shown to `session`, kept to choose from by number. */
export function offer(session: string, choices: Choice[]): string {
  if (SESSION.test(session)) {
    mkdirSync(LISTS, { recursive: true, mode: 0o700 });
    writeJson(join(LISTS, `${session}.json`), choices);
  }
  return choices.map((c, i) => `${String(i + 1)}  ${c.title}${c.says ? ` (${c.says})` : ""}`).join("\n");
}

/** The thread a prompt that's only a number chooses from the list `session` was shown; it's used up. */
export function chosen(session: string, prompt: string): Held | undefined {
  const n = /^\s*(\d{1,2})\s*$/.exec(prompt)?.[1];
  if (!n || !SESSION.test(session)) return undefined;
  const file = join(LISTS, `${session}.json`);
  const v = readJson(file);
  const pick = Array.isArray(v) ? (v as unknown[])[Number(n) - 1] : undefined;
  if (!isChoice(pick)) return undefined;
  rmSync(file, { force: true });
  return { thread: pick.thread, title: pick.title, at: new Date().toISOString() };
}

/** Choices as the gateway gives them. */
export const readChoices = (v: unknown): Choice[] => (Array.isArray(v) ? v.filter(isChoice) : []);
