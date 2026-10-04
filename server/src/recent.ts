// The recency window: the last N bar exchanges, rendered compactly into the router prompt so
// a fresh run knows what was just said and done — the "you told me five requests ago" fix.
// Git-log-shaped, ~2 lines per exchange: what I typed, what changed (derived from the run's
// own events, never from prose), and the agent's recap (its `wrap_up` line; runs from before
// that tool existed fall back to the first line of their last message). Pure: the engine
// supplies the runs.

import type { RunRecord } from "@note-agent/shared";
import { config } from "./config.js";

const RECENT_LIMIT = 10;

/** First non-empty line, bullets stripped, truncated. */
export function firstLine(s: string | null | undefined, max = 100): string {
  const l =
    (s ?? "")
      .split("\n")
      .map((x) => x.trim().replace(/^([-*•]|\d+\.)\s+/, ""))
      .find((x) => x.length > 0) ?? "";
  return l.length > max ? l.slice(0, max - 1) + "…" : l;
}

function stamp(iso: string, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour")}:${g("minute")}`;
}

/** What a run changed, one short line each, from its events (tools leave `info` events;
 *  edits arrive as `file_change`). Never inferred from the agent's prose. */
export function effectsOf(rec: RunRecord): string[] {
  const out: string[] = [];
  const edited: string[] = [];
  for (const e of rec.events) {
    if (e.kind === "file_change") {
      for (const p of e.paths ?? []) if (!edited.includes(p)) edited.push(p);
    } else if (e.kind === "notify" && e.text?.trim()) {
      out.push(`notified: ${firstLine(e.text, 60)}`);
    } else if (e.kind === "info" && e.text?.trim() && !e.text.startsWith("codex exited")) {
      out.push(firstLine(e.text, 80));
    }
  }
  if (edited.length) out.unshift(`edited ${edited.join(", ")}`);
  if (rec.pendingAction) {
    const a = rec.pendingAction;
    out.push(
      a.kind === "create_note"
        ? `proposed note ${a.path} (awaiting my confirm)`
        : a.kind === "move_note"
          ? `proposed move ${a.from} → ${a.to} (awaiting my confirm)`
          : `proposed spec ${a.path} (awaiting my confirm)`,
    );
  }
  return out;
}

/** The recap line: the agent's `wrap_up` summary, else the first line of its last message. */
export function recapOf(rec: RunRecord): string {
  if (rec.recap?.trim()) return firstLine(rec.recap, 120);
  const last = [...rec.events].reverse().find((e) => e.kind === "agent_message" && e.text?.trim());
  return firstLine(rec.summary ?? last?.text ?? "", 100);
}

/** Pure: one exchange, 1 + effects + recap lines. */
export function renderExchange(rec: RunRecord, timeZone = config.timezone): string {
  const [first, ...rest] = rec.turns;
  const flag = rec.status === "reverted" ? " (I reverted this)" : rec.status === "error" ? " (failed)" : "";
  const lines = [`${stamp(rec.createdAt, timeZone)}  ${firstLine(first?.text, 120) || "(empty)"}${flag}`];
  for (const t of rest) lines.push(`  + ${firstLine(t.text, 120)}`);
  for (const fx of effectsOf(rec)) lines.push(`  → ${fx}`);
  const recap = recapOf(rec);
  if (recap) lines.push(`  ↩ ${recap}`);
  return lines.join("\n");
}

/** Pick the window from a most-recent-first list: bar exchanges only, settled ones only,
 *  never the run being prompted. Rendered oldest first so it reads as a log. */
export function selectRecent(runs: RunRecord[], exclude?: string, limit = RECENT_LIMIT): RunRecord[] {
  return runs
    .filter((r) => r.initiator === "user" && r.id !== exclude && r.status !== "canceled" && r.status !== "running")
    .slice(0, limit)
    .reverse();
}

/** Pure: the full window as prompt text, or "" when there is nothing to show. */
export function renderRecent(
  runs: RunRecord[],
  exclude?: string,
  limit = RECENT_LIMIT,
  timeZone = config.timezone,
): string {
  return selectRecent(runs, exclude, limit)
    .map((r) => renderExchange(r, timeZone))
    .join("\n");
}
