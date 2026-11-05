// The usage report's reckoning, from a device's counts: for each feature, how often and when it
// was used, out of how many days in use since it existed there (from the starts' catalogs, so a
// feature added last week isn't "never used" for the months before it). "Never" is said only
// after a week of use; "rarely" is under once in ten days. Counts an agent made are left out
// unless asked for.
import { FEATURES, infoOf, type Feature } from "../shared/features";
import { dayOf } from "../shared/plan";
import type { Line, Row } from "../shared/usage";
import type { Situation } from "./chances";
import type { Usage } from "./source";

export const TOO_NEW_DAYS = 7;
export const RARE_PER_DAY = 0.1;

export interface FeatureUse {
  f: Feature;
  area: string;
  how: string;
  uses: number;
  /** Of those, by mouse. */
  mouse: number;
  last?: string;
  /** The day it first ran here. */
  since: string;
  /** Days in use since then. */
  days: number;
}

/** A feature on a kind of row that's only there sometimes (dd on a carried row). */
interface SituationDef {
  label: string;
  f: Feature;
  row: Row;
  chance: Situation;
}

const SITUATIONS: SituationDef[] = [
  { label: "dd on a row from yesterday", f: "row.remove", row: "yesterday", chance: "yesterday" },
  { label: "dd on a suggestion", f: "row.remove", row: "suggested", chance: "suggested" },
  { label: "dd on the plan", f: "row.remove", row: "plan", chance: "plan" },
  { label: "x on an Also row", f: "plan.done", row: "also", chance: "also" },
  { label: "P on a pin that's due", f: "pin.pin", row: "pins-due", chance: "pins-due" },
  { label: "dd on a pin that's due", f: "row.remove", row: "pins-due", chance: "pins-due" },
];

interface SituationUse {
  label: string;
  uses: number;
  usedDays: number;
  chanceDays: number;
}

export interface Summary {
  devices: string[];
  days: string[];
  driven: { uses: number; days: number };
  features: FeatureUse[];
  /** In the table, but never in a build that ran here. */
  notYet: Feature[];
  situations: SituationUse[];
  gone: { f: string; uses: number; last: string }[];
  skipped: number;
}

const dayOfMinute = (m: string): string => dayOf(Date.parse(`${m}Z`));
const sum = (lines: { n: number }[]): number => lines.reduce((t, l) => t + l.n, 0);
const lastDay = (lines: { m: string }[]): string | undefined =>
  lines.reduce<string | undefined>((t, l) => (t === undefined || l.m > t ? l.m : t), undefined);
const firstDay = (lines: { m: string }[]): string | undefined =>
  lines.reduce<string | undefined>((t, l) => (t === undefined || l.m < t ? l.m : t), undefined);

/** The first day each feature was in a build that started here. */
function firstRan(u: Usage): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of [...u.starts].sort((a, b) => (a.m < b.m ? -1 : 1))) {
    for (const f of u.catalogs.get(s.start) ?? []) if (!out.has(f)) out.set(f, dayOfMinute(s.m));
  }
  return out;
}

function featureUse(f: Feature, lines: Line[], since: string, days: string[]): FeatureUse {
  const mine = lines.filter((l) => l.f === f);
  const last = lastDay(mine);
  return {
    f,
    area: infoOf(f)?.area ?? "",
    how: infoOf(f)?.how ?? "",
    uses: sum(mine),
    mouse: sum(mine.filter((l) => l.via === "click" || l.via === "dblclick")),
    ...(last ? { last: dayOfMinute(last) } : {}),
    since,
    days: days.filter((d) => d >= since).length,
  };
}

function situationUse(s: SituationDef, lines: Line[], days: string[], chances: Map<string, Set<Situation>>) {
  const mine = lines.filter((l) => l.f === s.f && l.row === s.row);
  return {
    label: s.label,
    uses: sum(mine),
    usedDays: new Set(mine.map((l) => dayOfMinute(l.m))).size,
    chanceDays: days.filter((d) => chances.get(d)?.has(s.chance)).length,
  };
}

function goneOf(u: Usage): Summary["gone"] {
  const ids = [...new Set(u.gone.map((g) => g.f))];
  return ids.map((f) => {
    const mine = u.gone.filter((g) => g.f === f);
    return { f, uses: sum(mine), last: dayOfMinute(lastDay(mine) ?? "") };
  });
}

export function summarize(u: Usage, chances: Map<string, Set<Situation>>, all = false): Summary {
  const lines = all ? u.lines : u.lines.filter((l) => l.by !== "cdp");
  const driven = all ? [] : u.lines.filter((l) => l.by === "cdp");
  const days = [...new Set(lines.map((l) => dayOfMinute(l.m)))].sort();
  const ran = firstRan(u);
  /** When it first ran here; without a start that says (its month's catalog pruned), its first use. */
  const since = (f: Feature): string | undefined => {
    const used = firstDay(lines.filter((l) => l.f === f));
    return ran.get(f) ?? (used && dayOfMinute(used));
  };
  return {
    devices: [...new Set(u.lines.map((l) => l.d))],
    days,
    driven: { uses: sum(driven), days: new Set(driven.map((l) => dayOfMinute(l.m))).size },
    features: FEATURES.flatMap((f) => {
      const s = since(f);
      return s ? [featureUse(f, lines, s, days)] : [];
    }),
    notYet: FEATURES.filter((f) => !since(f)),
    situations: SITUATIONS.map((s) => situationUse(s, lines, days, chances)),
    gone: goneOf(u),
    skipped: u.skipped,
  };
}
