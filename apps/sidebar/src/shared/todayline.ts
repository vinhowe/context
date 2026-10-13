// What you type after :today: what to add to the day's plan, in words, then (if you like) how long,
// a time, a part of the day, and `with <row>` after them to plan it alongside one of the day's rows
// (W10). "Breakfast 30m", "Read 30m with blog". `with` counts only after a length or a time, so a
// name can have it in it ("Lunch with Ana 45m").
import { parseCommit, type CommitArgs } from "./when";

export interface TodayArgs extends Omit<CommitArgs, "aim"> {
  name: string;
  /** The row it's planned alongside, as typed. */
  with?: string;
}

/** A token that's a length, a time or a part of the day (with what it says), or not. */
function detailOf(tok: string): CommitArgs | { error: string } | undefined {
  const d = parseCommit(tok);
  return "error" in d || !d.aim ? d : undefined;
}

/** Where `with <row>` starts: the last "with" right after a detail, with words after it. */
function withAt(words: readonly string[]): number {
  for (let i = words.length - 2; i > 0; i--) {
    const before = detailOf(words[i - 1] ?? "");
    if (words[i]?.toLowerCase() === "with" && before && !("error" in before)) return i;
  }
  return -1;
}

export function parseToday(arg: string): TodayArgs | { error: string } {
  const all = arg.trim().split(/\s+/).filter(Boolean);
  const w = withAt(all);
  const words = w < 0 ? all : all.slice(0, w);
  const out: TodayArgs = { name: "" };
  let n = words.length;
  for (; n > 1; n--) {
    const d = detailOf(words[n - 1] ?? "");
    if (!d) break;
    if ("error" in d) return d;
    Object.assign(out, d);
  }
  out.name = words.slice(0, n).join(" ");
  if (!out.name || (n === 1 && detailOf(out.name))) return { error: "What to add: :today Breakfast 30m" };
  return w < 0 ? out : { ...out, with: all.slice(w + 1).join(" ") };
}
