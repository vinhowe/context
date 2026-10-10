// What happened, from the event log: each change (one batch of events from one device, made at
// once) read as the kind of thing it was. Navigation and plans leave facts here, but not which
// key made them: the usage counts say that. Counts and days only, never text.
import type { Ev } from "../shared/model";
import { dayOf } from "../shared/plan";

/** One change: the events a device appended at once. */
interface Batch {
  at: string;
  evs: Ev[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** In the one order (time, then device; a device's own in the order made). */
function batchesOf(evs: Ev[]): Batch[] {
  const sorted = [...evs].sort((a, b) => cmp(a.at, b.at) || cmp(a.device, b.device));
  const out: Batch[] = [];
  for (const e of sorted) {
    const last = out.at(-1);
    if (last?.at === e.at && last.evs[0]?.device === e.device) last.evs.push(e);
    else out.push({ at: e.at, evs: [e] });
  }
  return out;
}

const has = (b: Batch, type: string): boolean => b.evs.some((e) => e.type === type);
const only = (b: Batch, types: string[]): boolean => b.evs.every((e) => types.includes(e.type));
const first = <K extends Ev["type"]>(b: Batch, type: K): Extract<Ev, { type: K }> | undefined =>
  b.evs.find((e): e is Extract<Ev, { type: K }> => e.type === type);
const created = (b: Batch): Set<string> => new Set(b.evs.flatMap((e) => (e.type === "create" ? [e.data.entry] : [])));
const filesNew = (b: Batch) => b.evs.flatMap((e) => (e.type === "file" && created(b).has(e.data.entry) ? [e] : []));

/** What a change was, in plain words; the first that fits (order matters). */
const KINDS: [label: string, fits: (b: Batch) => boolean][] = [
  ["focus tracking switched", (b) => has(b, "track")],
  ["the away rule ended a visit", (b) => first(b, "unfocus")?.data.reason === "idle"],
  ["left a thread", (b) => only(b, ["unfocus"])],
  ["went to a thread", (b) => only(b, ["focus"])],
  ["captures", (b) => !!first(b, "create")?.data.attachments?.length],
  ["new threads inside another", (b) => has(b, "open") && has(b, "create") && filesNew(b).length > 0],
  ["new threads", (b) => has(b, "open") && has(b, "create")],
  ["done saying what happened (X)", (b) => has(b, "create") && has(b, "mark")],
  ["committed with an aim", (b) => has(b, "create") && has(b, "commit")],
  ["put off with a reason", (b) => has(b, "create") && has(b, "schedule")],
  ["entries written", (b) => has(b, "create")],
  ["done without a plan (x on Also or Threads)", (b) => has(b, "commit") && has(b, "mark")],
  ["committed (c)", (b) => has(b, "commit")],
  ["done (x)", (b) => first(b, "mark")?.data.outcome === "done"],
  ["skipped (dd on a carried row)", (b) => first(b, "mark")?.data.outcome === "skipped"],
  ["not done any more (x again or u)", (b) => has(b, "mark")],
  ["not that day (dd on a suggestion)", (b) => has(b, "decline")],
  ["put off (>)", (b) => !!first(b, "schedule")?.data.opens],
  ["off the plan (dd)", (b) => has(b, "uncommit")],
  ["pinned or renewed", (b) => has(b, "pin")],
  ["unpinned", (b) => has(b, "unpin")],
  ["moved (m)", (b) => has(b, "file") && has(b, "unfile")],
  ["filed into another thread", (b) => has(b, "file")],
  ["taken out of a thread", (b) => has(b, "unfile")],
  ["stance changed", (b) => has(b, "feel") || has(b, "restance")],
  ["deleted", (b) => has(b, "delete")],
  ["brought back (undo of a delete)", (b) => has(b, "restore")],
  ["opened as a pursuit", (b) => has(b, "open")],
  ["finished", (b) => first(b, "resolve")?.data.outcome === "done"],
  ["let go", (b) => has(b, "resolve")],
  ["edits", (b) => has(b, "edit")],
];

/** More about an entry written: where it went, and what came with it. */
const WRITTEN: [label: string, fits: (b: Batch) => boolean][] = [
  ["  in no thread", (b) => filesNew(b).length === 0],
  ["  into two threads or more", (b) => filesNew(b).length > 1],
  ["  with a stance", (b) => filesNew(b).some((e) => e.data.stance !== undefined)],
  ["  pinned as written (#pin)", (b) => has(b, "pin")],
];

export const KIND_ORDER: string[] = KINDS.flatMap(([label]) =>
  label === "entries written" ? [label, ...WRITTEN.map(([l]) => l)] : [label],
);

export interface Seen {
  n: number;
  last: string;
  days: Set<string>;
}

/** Each kind of change: how many, the last day, and on how many days. */
export function outcomesOf(evs: Ev[]): Map<string, Seen> {
  const out = new Map<string, Seen>();
  const add = (label: string, b: Batch) => {
    const day = dayOf(Date.parse(b.at));
    const t = out.get(label) ?? { n: 0, last: day, days: new Set<string>() };
    t.n++;
    t.last = day > t.last ? day : t.last;
    t.days.add(day);
    out.set(label, t);
  };
  for (const b of batchesOf(evs)) {
    const kind = KINDS.find(([, fits]) => fits(b))?.[0];
    if (!kind) continue;
    add(kind, b);
    if (kind === "entries written") for (const [label, fits] of WRITTEN) if (fits(b)) add(label, b);
  }
  return out;
}
