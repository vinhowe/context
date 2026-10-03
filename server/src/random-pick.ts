// Executed-regime randomness. An LLM "picking randomly" is not random — it has strong
// sequence biases — and an assignment nobody can audit isn't an experiment. Like
// compute_wake, this is a Gate citizen: runs never roll their own dice, they call the
// `random_pick` tool, which draws here (crypto.randomInt, uniform) and appends every draw
// to a JSONL ledger so any assignment can be traced back to its dice roll.

import { randomInt } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.js";

export interface Draw {
  pick: string;
  index: number;
  candidates: string[];
}

/** Uniform draw from a candidate list. Throws on fewer than 2 usable candidates. */
export function randomPick(candidates: unknown): Draw {
  const list = Array.isArray(candidates)
    ? candidates.map((c) => String(c).trim()).filter(Boolean)
    : [];
  if (list.length < 2) throw new Error("need at least 2 candidates to draw from");
  const index = randomInt(list.length);
  const pick = list[index];
  if (pick === undefined) throw new Error("draw out of range"); // never: randomInt(n) is in [0, n)
  return { pick, index, candidates: list };
}

/** Append a draw to the audit ledger (.data/draws.jsonl). Best-effort: a logging failure
 *  must not turn a valid draw into a tool error. */
export async function logDraw(runId: string, reason: string, draw: Draw): Promise<void> {
  try {
    await mkdir(config.dataDir, { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), runId, reason, ...draw });
    await appendFile(join(config.dataDir, "draws.jsonl"), line + "\n", "utf8");
  } catch (e) {
    console.error("[random-pick] draw log failed:", e);
  }
}
