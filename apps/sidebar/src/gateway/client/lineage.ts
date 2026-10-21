// What a session's transcript says about the conversation it continues. Claude Code gives a
// resumed conversation (reopened, or carried on from the phone) a new session id, and its
// transcript starts with the history under the ids it had before; so a session the hook has never
// seen can still be one that chose a thread, as one of those, or by a #name that went through.
import { readFileSync } from "node:fs";
import { isRecord } from "./common.ts";
import { readGo, type GoAsk } from "./prompt.ts";

interface Line {
  sessionId?: unknown;
  type?: unknown;
  isMeta?: unknown;
  message?: { content?: unknown };
}

function lines(transcript: unknown): Line[] {
  if (typeof transcript !== "string") return [];
  let text: string;
  try {
    text = readFileSync(transcript, "utf8");
  } catch {
    return [];
  }
  const out: Line[] = [];
  for (const l of text.split("\n")) {
    try {
      const v: unknown = JSON.parse(l);
      if (isRecord(v)) out.push(v);
    } catch {
      // (a line being written, or not JSON)
    }
  }
  return out;
}

/** What you typed, as a user line holds it (not a tool's result, nor what the app put in). */
function typed(l: Line): string | null {
  if (l.type !== "user" || l.isMeta === true) return null;
  const c = l.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return null;
  const texts = c.filter((p): p is { type: "text"; text: string } => isRecord(p) && p.type === "text");
  return texts.length === c.length && texts.length ? texts.map((p) => p.text).join("") : null;
}

export interface Lineage {
  /** The ids the conversation had before this one, latest first. */
  before: string[];
  /** The last #name that went through (prompts held back aren't in a transcript), unless it was
   *  #/name: that one's place depended on where the session was. */
  lastGo: GoAsk | null;
}

export function lineage(transcript: unknown, session: string): Lineage {
  const before: string[] = [];
  let lastGo: GoAsk | null = null;
  for (const l of lines(transcript)) {
    const id = l.sessionId;
    if (typeof id === "string" && id !== session && !before.includes(id)) before.unshift(id);
    const t = typed(l);
    const ask = t === null ? null : readGo(t);
    if (ask && !ask.relative) lastGo = ask;
  }
  return { before, lastGo };
}
