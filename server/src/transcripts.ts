// `overlay transcripts.md`: an auto-maintained archive of every overlay request (bar,
// voice, email — anything user-initiated), newest session at the top. Each session is one
// `##` section bracketed by run-id markers, so a follow-up rewrites its own section in
// place instead of appending a duplicate. Machine-owned note: excluded from settle intake,
// registered as a self-write so the watcher never mistakes it for a hand edit.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunRecord } from "@note-agent/shared";
import { config } from "./config.js";
import { recordSelfWrite } from "./self-writes.js";

export const TRANSCRIPTS_NOTE = "overlay transcripts.md";
const HEADER = "# Overlay transcripts\n\nEvery overlay request, newest first. Maintained by the server.\n";

function stamp(iso: string): string {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour")}:${g("minute")}`;
}

const firstLine = (s: string, max = 80): string => {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > max ? l.slice(0, max - 1) + "…" : l;
};

/** Pure: render one session as a markdown section. */
export function renderSection(rec: RunRecord): string {
  const title = firstLine(rec.turns[0]?.text ?? "(empty)");
  const lines: string[] = [`## ${stamp(rec.createdAt)} — ${title}`, `<!-- run:${rec.id} -->`];
  for (const e of rec.events) {
    if (e.kind === "user_message" && e.text) lines.push("", `**You:** ${e.text.trim()}`);
    else if (e.kind === "agent_message" && e.text?.trim()) lines.push("", e.text.trim());
    else if (e.kind === "file_change" && e.paths?.length)
      lines.push("", `_edited ${e.paths.map((p) => `\`${p}\``).join(", ")}_`);
  }
  if (rec.status === "error" && rec.error) lines.push("", `_error: ${rec.error}_`);
  lines.push(`<!-- /run:${rec.id} -->`, "");
  return lines.join("\n");
}

/** Pure: insert a session at the top, or replace its existing section in place. */
export function upsert(content: string, rec: RunRecord): string {
  const section = renderSection(rec);
  const open = `<!-- run:${rec.id} -->`;
  const close = `<!-- /run:${rec.id} -->`;
  const start = content.indexOf(open);
  if (start !== -1) {
    const end = content.indexOf(close, start);
    if (end !== -1) {
      // Replace from the `## ` heading that precedes the marker through the close marker.
      const headingStart = content.lastIndexOf("\n## ", start);
      const from = headingStart === -1 ? start : headingStart + 1;
      return content.slice(0, from) + section + content.slice(end + close.length + 1);
    }
  }
  const body = content.startsWith(HEADER) ? content.slice(HEADER.length) : content.trimStart();
  return HEADER + "\n" + section + (body.trim() ? "\n" + body.replace(/^\n+/, "") : "");
}

let chain: Promise<void> = Promise.resolve();

/** Upsert a run's transcript, serialized (concurrent runs must not interleave writes). */
export function upsertTranscript(rec: RunRecord): Promise<void> {
  chain = chain
    .then(async () => {
      const abs = join(config.vaultDir, TRANSCRIPTS_NOTE);
      const current = await readFile(abs, "utf8").catch(() => "");
      const next = upsert(current, rec);
      recordSelfWrite(TRANSCRIPTS_NOTE, next);
      await writeFile(abs, next, "utf8");
    })
    .catch((e: unknown) => console.error("[transcripts] write failed:", e));
  return chain;
}
