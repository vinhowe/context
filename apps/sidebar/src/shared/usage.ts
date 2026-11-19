// Usage: which features (features.ts) get used, counted per minute on each device, and never
// synced (the report reads each device's files). A count says a feature was used n times in a
// minute, how (a key, an alias, a shortcut, a click), where (the view, the kind of row), and
// whether an agent was driving. Never text, ids, titles, queries, arguments or paths: every field
// is a name from a closed set or one short word, checked here on the way in, wherever a count
// comes from (the window, main, a file).
import { isFeature, type Feature } from "./features";

const VIEWS = ["today", "past", "future", "thread", "pins", "threads", "log"] as const;
/** The selected row: one of glance's sections (and older ones: yesterday, plan, starting, done,
 *  also, suggested), a pin's row (the pins view), or anywhere else a thread or an entry. */
const ROWS = [
  "yesterday",
  "month",
  "week",
  "today",
  "next",
  "after",
  "plan",
  "starting",
  "done",
  "also",
  "suggested",
  "pins-due",
  "pinned",
  "thread",
  "entry",
] as const;
export type View = (typeof VIEWS)[number];
export type Row = (typeof ROWS)[number];

export interface Use {
  f: Feature;
  via?: string;
  in?: View;
  row?: Row;
  /** An agent was driving the window (scripts/cdp.ts). */
  by?: "cdp";
}

/** Uses in one minute (UTC, "2026-10-05T14:03"), alike in every other field. */
export interface Count extends Use {
  m: string;
  n: number;
}

/** A count as written, with the device it was made on. */
export interface Line extends Count {
  d: string;
}

/** Written when the app starts: the build's catalog (a hash of its features). */
export interface Start {
  m: string;
  d: string;
  start: string;
}

/** The features a build has, under its hash: written once a month per build. */
export interface Catalog {
  catalog: string;
  features: string[];
}

/** How a feature was reached: a key ("j", "<C-d>"), an alias (":letgo"), a shortcut ("⌥Space"),
 *  a click, or one short word. Never a phrase. */
const VIA = /^(?:\S|<[A-Za-z0-9-]{1,12}>|:?[A-Za-z]{1,12}|[⌘⌥⇧⌃]{1,4}[A-Za-z0-9↵⇥]{1,6})$/u;
const MINUTE = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
const MAX_N = 1_000_000;

export const cleanVia = (via: unknown): string | undefined =>
  typeof via === "string" && VIA.test(via) ? via : undefined;

/** A `:` command that isn't one: its name only if it's one short word (letters, at most 12). */
export const commandWord = (name: string): string | undefined =>
  /^[A-Za-z]{1,12}$/.test(name) ? `:${name}` : undefined;

const oneOf = <T extends string>(set: readonly T[], x: unknown): T | undefined => set.find((s) => s === x);

export const minuteOf = (t: number): string => new Date(t).toISOString().slice(0, 16);

interface Raw {
  f?: unknown;
  m?: unknown;
  n?: unknown;
  via?: unknown;
  in?: unknown;
  row?: unknown;
  by?: unknown;
}

const isCountOf = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= MAX_N;

/** The optional fields, each kept only if it's exactly what it should be. */
function details(o: Raw): Omit<Use, "f"> {
  const via = cleanVia(o.via);
  const where = oneOf(VIEWS, o.in);
  const row = oneOf(ROWS, o.row);
  return {
    ...(via ? { via } : {}),
    ...(where ? { in: where } : {}),
    ...(row ? { row } : {}),
    ...(o.by === "cdp" ? { by: "cdp" as const } : {}),
  };
}

/** A count from outside (the window, a file), checked: anything not exactly what it should be is
 *  left out, and without a feature, a minute and a number, there's no count. */
export function readCount(raw: unknown): Count | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const o: Raw = raw;
  const { f, m, n } = o;
  if (!isFeature(f) || typeof m !== "string" || !MINUTE.test(m) || !isCountOf(n)) return undefined;
  return { m, f, ...details(o), n };
}

const keyOf = (c: Count): string => JSON.stringify([c.m, c.f, c.via, c.in, c.row, c.by]);

/** Counts in memory until drained: adding is a check and a map increment. */
export class Tally {
  private counts = new Map<string, Count>();

  add(use: Use, now: number): void {
    const c = readCount({ ...use, m: minuteOf(now), n: 1 });
    if (!c) return;
    const key = keyOf(c);
    const had = this.counts.get(key);
    if (had) had.n += 1;
    else this.counts.set(key, c);
  }

  /** Add counts made elsewhere (checked again). */
  take(counts: unknown): void {
    if (!Array.isArray(counts)) return;
    for (const raw of counts as unknown[]) {
      const c = readCount(raw);
      if (!c) continue;
      const had = this.counts.get(keyOf(c));
      if (had) had.n = Math.min(MAX_N, had.n + c.n);
      else this.counts.set(keyOf(c), c);
    }
  }

  drain(): Count[] {
    const out = [...this.counts.values()];
    this.counts.clear();
    return out;
  }
}
