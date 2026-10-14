// What you type after :due (due.ts, docs/due.md): the day it's due ("fri", "oct 20", "3d"), then if
// you like how long before it you'd start ("5d", "1w"; three days unless said); "none": not due any
// more. After :lead, the lead alone ("5d").
import { parseDay } from "./when";

export type DueArgs = { day: string; lead?: number } | { day: null };

/** "5d", "1w": whole days. */
export function leadOf(word: string): number | undefined {
  const m = /^(\d+)([dw])$/i.exec(word);
  if (!m) return undefined;
  return Number(m[1]) * (m[2]?.toLowerCase() === "w" ? 7 : 1);
}

export function parseDue(arg: string, today: string): DueArgs | { error: string } {
  const words = arg.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1 && words[0]?.toLowerCase() === "none") return { day: null };
  const parsed = parseDay(words, today);
  if (!parsed) return { error: "Due when? fri, oct 20, 3d, then how long before you'd start (5d), or none" };
  const rest = words.slice(parsed.used);
  if (rest.length === 0) return { day: parsed.day };
  const lead = rest.length === 1 ? leadOf(rest[0] ?? "") : undefined;
  if (lead === undefined) return { error: "How long before you'd start? 5d, 1w" };
  return { day: parsed.day, lead };
}
