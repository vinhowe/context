// The time-block lens (trivial regime): a day's blocks live as a fenced ```json block in a
// per-day note; this parses that block to rows and serializes rows back, preserving everything
// else in the note byte-for-byte. This IS the lens `put` path — the surface's only write route.
// Blocks are probabilistic: each carries a distribution over activities as integer weights
// (normalized only for display), bucking the calendar's false certainty.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, dirname, relative } from "node:path";
import { config, todayStr } from "../config.js";
import { recordSelfWrite } from "../self-writes.js";
import { capture } from "../narrow.js";

export interface Block {
  id: string; // stable per day (its start time)
  start: string; // "HH:MM"
  end: string; // "HH:MM"
  dist: Record<string, number>; // activity -> integer weight (display normalizes)
  intention?: string; // optional [[wikilink]] warrant
}

const FENCE = /```json\s*\n([\s\S]*?)\n```/;

/** Today's time-block note (a note-class member: time-blocks/<date>.md). */
function notePath(): string {
  return join(config.vaultDir, "time-blocks", `${todayStr()}.md`);
}

function defaultDay(): Block[] {
  const blocks: Block[] = [];
  for (let h = 8; h < 20; h++) {
    const start = `${String(h).padStart(2, "0")}:00`;
    blocks.push({
      id: start,
      start,
      end: `${String(h + 1).padStart(2, "0")}:00`,
      // Start uncertain: mild uniform prior over a couple of plausible activities.
      dist: { "deep-work": 1, break: 1 },
    });
  }
  return blocks;
}

function render(blocks: Block[]): string {
  const date = todayStr();
  const body = JSON.stringify({ blocks }, null, 2);
  return [
    `# Time blocks — ${date}`,
    "",
    "Probabilistic plan for the day — a distribution over what you might be doing each hour.",
    "Edited through the time-block app; the data lives below.",
    "",
    "```json",
    body,
    "```",
    "",
  ].join("\n");
}

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export interface LensState {
  rows: Block[];
  /** Content hash of the whole note — the version a surface's `get` is based on. */
  sha: string;
  /** Vault-relative note path, so the surface can subscribe to note.changed events. */
  path: string;
  /** Set when a put was refused because the same row changed under the surface. */
  conflict?: boolean;
}

function parseBlocks(text: string): Block[] {
  const m = FENCE.exec(text);
  if (!m) return [];
  try {
    const { blocks } = JSON.parse(capture(m, 1)) as { blocks?: unknown }; // rows as written, by this lens or by hand
    return Array.isArray(blocks) ? (blocks as Block[]) : [];
  } catch {
    return [];
  }
}

/** Read the day's blocks + version, creating a default note if none exists. */
export async function readBlocks(): Promise<LensState> {
  const p = notePath();
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch {
    const blocks = defaultDay();
    await mkdir(dirname(p), { recursive: true });
    text = render(blocks);
    recordSelfWrite(relative(config.vaultDir, p), text);
    await writeFile(p, text, "utf8");
  }
  return { rows: parseBlocks(text), sha: sha256(text), path: relative(config.vaultDir, p) };
}

/** Replace one block (matched by id) and write, preserving the rest of the note exactly.
 *
 *  Optimistic concurrency, row-granular: `base` is what the surface's `get` saw. If the
 *  note moved since (hand edit, sync) but the TARGET row is unchanged, the put still
 *  applies — your edit to other rows and the click merge cleanly. If the same row moved,
 *  the put is refused (conflict) and current truth is returned: a hand edit always beats
 *  a machine write. No base = legacy last-writer path (phone-gate-style appends). */
export async function putBlock(
  row: Block,
  base?: { sha: string; row?: Block | null },
): Promise<LensState> {
  const p = notePath();
  const current = await readBlocks();

  if (base && base.sha !== current.sha) {
    const liveRow = current.rows.find((b) => b.id === row.id) ?? null;
    const sameAsSeen = JSON.stringify(liveRow) === JSON.stringify(base.row ?? null);
    if (!sameAsSeen) return { ...current, conflict: true };
  }

  const blocks = current.rows;
  const idx = blocks.findIndex((b) => b.id === row.id);
  if (idx >= 0) blocks[idx] = { ...blocks[idx], ...row };
  else blocks.push(row);

  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch {
    text = render(blocks);
  }
  const serialized = JSON.stringify({ blocks }, null, 2);
  const next = (FENCE.exec(text))
    ? text.replace(FENCE, "```json\n" + serialized + "\n```")
    : render(blocks);
  recordSelfWrite(relative(config.vaultDir, p), next);
  await writeFile(p, next, "utf8");
  return { rows: blocks, sha: sha256(next), path: relative(config.vaultDir, p) };
}
