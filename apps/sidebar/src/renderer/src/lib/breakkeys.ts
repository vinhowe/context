// Time for an app, made here (:break) and taken off (dd): a break is a fact of its own
// (shared/breaks.ts), said with an id of its own, in its day's order like a plan's row. One that
// comes partway through a row is put right after it, with how far in. Its app is whatever you
// call it; the names earlier breaks used are offered as you type (CommandLine.svelte).
import { parseBreak } from "$shared/breakline";
import { newId } from "$shared/ids";
import { titleOf, type Draft, type Id, type Model } from "$shared/model";
import { planFor } from "$shared/plan";
import { dayInTime, inTime } from "./dayplan";
import { perform } from "./history";
import { outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The names breaks have called their apps, newest first, each once (case aside): the facts', and
 *  those of breaks in earlier logs. */
export function appNames(m: Model): string[] {
  const said = [...m.plans.breaks.all()].map((b) => ({ app: b.said.app, at: b.since }));
  for (const items of m.plans.days.values()) {
    for (const i of items.values()) if (i.app) said.push({ app: i.app, at: i.since });
  }
  const seen = new Set<string>();
  return said
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((s) => s.app)
    .filter((app) => !seen.has(app.toLowerCase()) && !!seen.add(app.toLowerCase()));
}

/** The plan's row selected, on the day the keys are about, if it's one a break can come into. */
function rowBefore(day: string): Id | undefined {
  const r = outline.selRow;
  if (r?.depth !== 0 || r.section !== "plan") return undefined;
  const item = store.model.plans.item(day, r.entry.id);
  return item && !item.app ? item.entry : undefined;
}

/** The day's order in time, with `id` put right after `after`. */
function orderWith(id: Id, after: Id, day: string): Id[] {
  const m = store.model;
  const order = inTime(planFor(m, day), dayInTime(m, day, Date.now())).map((i) => i.entry);
  const at = order.indexOf(after);
  return [...order.slice(0, at + 1), id, ...order.slice(at + 1)];
}

const minutesWord = (n: number): string => {
  const h = Math.floor(n / 60);
  const m = n % 60;
  return [h ? `${String(h)}h` : "", m ? `${String(m)}m` : ""].join("");
};

interface Made {
  drafts: Draft[];
  id: Id;
  said: string;
}

/** What :break's line says to write on `day`, or why it can't. */
function made(arg: string, day: string): Made | { error: string } {
  if (day < view.today) return { error: "That day's over: a break is time ahead" };
  const b = parseBreak(arg, appNames(store.model));
  if ("error" in b) return b;
  const after = b.into === undefined ? undefined : rowBefore(day);
  if (b.into !== undefined && !after) return { error: "Select the plan's row it comes partway into" };
  const id = newId();
  const drafts: Draft[] = [{ type: "break", data: { id, day, ...b } }];
  if (after) drafts.push({ type: "arrange", data: { day, order: orderWith(id, after, day) } });
  const where = after ? `, ${minutesWord(b.into ?? 0)} into ${titleOf(store.model.get(after))}` : "";
  return { drafts, id, said: `${minutesWord(b.minutes)} for ${b.app}${where}` };
}

/** :break 20m instagram [1h in] [why]: on the day on screen at Today (in a thread, today). */
export async function breakCommand(arg: string): Promise<void> {
  const m = made(arg, view.current ? view.today : view.date);
  if ("error" in m) {
    flash(m.error, "warn");
    return;
  }
  await perform("break", m.drafts);
  selectEntry(m.id);
  flash(`${m.said}, u to undo`);
}

/** dd on a break: taken off. */
export const unbreak = (id: Id): Promise<string[]> => perform("break off", [{ type: "unbreak", data: { id } }]);
