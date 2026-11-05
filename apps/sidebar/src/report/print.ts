// The usage report as text: never used (since it existed), rarely, most, by area, when there was
// a chance, and what's gone from the table; then what the event log shows happened. Plain words,
// columns by spacing.
import { AREA_ORDER } from "../shared/features";
import { dayStart } from "../shared/plan";
import type { Situation } from "./chances";
import { KIND_ORDER, type Seen } from "./outcomes";
import { RARE_PER_DAY, TOO_NEW_DAYS, type FeatureUse, type Summary } from "./summary";

const MOST = 10;

export const date = (day: string): string =>
  dayStart(day).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const num = (n: number): string => n.toLocaleString("en-US");
const days = (n: number): string => `${num(n)} day${n === 1 ? "" : "s"}`;
const row = (id: string, said: string, how: string): string => `    ${id.padEnd(24)} ${said.padEnd(30)} ${how}`;

/** Rows under their area's name, areas in the table's order. */
function byArea(fs: FeatureUse[], said: (f: FeatureUse) => string): string[] {
  return AREA_ORDER.flatMap((area) => {
    const mine = fs.filter((f) => f.area === area);
    return mine.length ? [`  ${area}`, ...mine.map((f) => row(f.f, said(f), f.how))] : [];
  });
}

const lastly = (f: FeatureUse): string => (f.last ? `, last ${date(f.last)}` : "");

function never(s: Summary): string[] {
  const unused = s.features.filter((f) => f.uses === 0);
  const old = unused.filter((f) => f.days >= TOO_NEW_DAYS);
  const young = unused.filter((f) => f.days < TOO_NEW_DAYS);
  return [
    `Never used, since they existed (${num(old.length)})`,
    ...byArea(old, (f) => `${days(f.days)}${f.since > (s.days[0] ?? "") ? `, since ${date(f.since)}` : ""}`),
    ...(young.length
      ? [`Too new to say (under ${String(TOO_NEW_DAYS)} days in use): ${young.map((f) => f.f).join(", ")}`]
      : []),
  ];
}

function rarely(s: Summary): string[] {
  const rare = s.features.filter((f) => f.uses > 0 && f.uses < f.days * RARE_PER_DAY);
  return rare.length
    ? ["Rarely used (under once in 10 days)", ...byArea(rare, (f) => `${num(f.uses)} in ${days(f.days)}${lastly(f)}`)]
    : [];
}

function most(s: Summary): string[] {
  const top = [...s.features]
    .filter((f) => f.uses > 0)
    .sort((a, b) => b.uses - a.uses)
    .slice(0, MOST);
  return top.length ? ["Most used", ...top.map((f) => row(f.f, `${num(f.uses)}${lastly(f)}`, f.how))] : [];
}

function areas(s: Summary): string[] {
  const head = `  ${"".padEnd(14)} ${"features".padStart(8)} ${"used".padStart(5)} ${"never".padStart(6)} ${"uses".padStart(8)}  by mouse`;
  const rows = AREA_ORDER.flatMap((area) => {
    const mine = s.features.filter((f) => f.area === area);
    if (!mine.length) return [];
    const uses = mine.reduce((t, f) => t + f.uses, 0);
    const mouse = mine.reduce((t, f) => t + f.mouse, 0);
    const used = mine.filter((f) => f.uses > 0).length;
    const cells = [mine.length, used, mine.length - used, uses].map(num);
    const share = uses ? `${String(Math.round((100 * mouse) / uses))}%` : "";
    return [`  ${area.padEnd(14)} ${cells.map((c, i) => c.padStart([8, 5, 6, 8][i] ?? 0)).join(" ")}  ${share}`];
  });
  return ["By area", head, ...rows];
}

function chances(s: Summary): string[] {
  return [
    "When there was a chance",
    ...s.situations.map(
      (x) =>
        `    ${x.label.padEnd(24)} had the chance on ${num(x.chanceDays)} of ${days(s.days.length)}, used on ${days(x.usedDays)}`,
    ),
  ];
}

function rest(s: Summary): string[] {
  return [
    ...(s.gone.length
      ? ["Not in the table any more", ...s.gone.map((g) => row(g.f, `${num(g.uses)}, last ${date(g.last)}`, ""))]
      : []),
    ...(s.notYet.length ? [`Not run here yet: ${s.notYet.join(", ")}`] : []),
    ...(s.skipped ? [`Unreadable lines skipped: ${num(s.skipped)}`] : []),
  ];
}

export function printUsage(s: Summary, host: string): string[] {
  const first = s.days[0];
  const last = s.days.at(-1);
  const span = first && last ? `${date(first)} to ${date(last)}, ${days(s.days.length)} in use` : "nothing counted yet";
  const left = s.driven.uses
    ? [`Left out: what an agent did over CDP on ${days(s.driven.days)} (${num(s.driven.uses)} uses); --all keeps it.`]
    : [];
  const parts = [never(s), rarely(s), most(s), areas(s), chances(s), rest(s)].filter((p) => p.length);
  return [`Sidebar usage on ${host}: ${span}`, ...left, ...parts.flatMap((p) => ["", ...p])];
}

const SITUATION_WORDS: [Situation, string][] = [
  ["plan", "a plan"],
  ["also", "Also"],
  ["yesterday", "from yesterday"],
  ["suggested", "suggested"],
  ["pins-due", "pins due"],
];

/** What the event log shows happened (every device), and what Today had to act on. */
export function printEvents(o: { events: number; outcomes: Map<string, Seen>; chances: Map<string, Set<Situation>> }) {
  const all = [...o.chances.keys()];
  const span = all.length ? `${date(all[0] ?? "")} to ${date(all.at(-1) ?? "")}` : "nothing yet";
  const seen = KIND_ORDER.flatMap((k) => {
    const t = o.outcomes.get(k);
    return t ? [`    ${k.padEnd(44)} ${num(t.n).padStart(5)} on ${days(t.days.size)}, last ${date(t.last)}`] : [];
  });
  const unseen = KIND_ORDER.filter((k) => !o.outcomes.has(k) && !k.startsWith(" "));
  const had = SITUATION_WORDS.map(([s, w]) => `${w} ${num([...o.chances.values()].filter((d) => d.has(s)).length)}`);
  return [
    `From the hub's event log (every device): ${span}, ${num(o.events)} events`,
    ...seen,
    ...(unseen.length ? [`  Never there: ${unseen.join(", ")}`] : []),
    `  Days Today had something to act on, of ${days(all.length)}: ${had.join(", ")}`,
  ];
}
