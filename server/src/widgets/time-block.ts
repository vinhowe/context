// The time-block lens (trivial regime): a day's blocks live as a fenced ```json block in a
// per-day note; this parses that block to rows and serializes rows back, preserving everything
// else in the note byte-for-byte. This IS the lens `put` path — the surface's only write route.
// Blocks are probabilistic: each carries a distribution over activities as integer weights
// (normalized only for display), bucking the calendar's false certainty.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { config, todayStr } from "../config.js";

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

const DEFAULT_ACTIVITIES = ["deep-work", "meetings", "email", "break", "errands"];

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

/** Read the day's blocks, creating a default note if none exists. */
export async function readBlocks(): Promise<Block[]> {
  const p = notePath();
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch {
    const blocks = defaultDay();
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, render(blocks), "utf8");
    return blocks;
  }
  const m = text.match(FENCE);
  if (!m) return [];
  try {
    const data = JSON.parse(m[1]!);
    return Array.isArray(data.blocks) ? (data.blocks as Block[]) : [];
  } catch {
    return [];
  }
}

/** Replace one block (matched by id) and write, preserving the rest of the note exactly.
 *  Returns the full updated block list. */
export async function putBlock(row: Block): Promise<Block[]> {
  const p = notePath();
  const blocks = await readBlocks();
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
  const next = text.match(FENCE)
    ? text.replace(FENCE, "```json\n" + serialized + "\n```")
    : render(blocks);
  await writeFile(p, next, "utf8");
  return blocks;
}
