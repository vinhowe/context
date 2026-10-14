// Working on the plan from here (docs/working-on-the-plan.md): r starts the selected row of today's
// plan, a switch to its task, so what else was current stops (starts.ts: tasks are the only
// tracking, W11); on what's running, r stops it; R starts it alongside what's running. :left says what's left of a row worked on (c on one opens it). The
// facts are planning.ts's; the rules, $shared/working.ts. What's running shows in the strip under
// the header (RunningStrip.svelte), and on the phone's Lock Screen. r on a row planned alongside
// others starts them all, together (W10), and R starts them all alongside what's running. r on
// what's done today keeps it going: not done after all, and running again.
import { duration, type DayRow } from "$shared/daytime";
import { titleOf, type Draft, type Id } from "$shared/model";
import { parseCommit } from "$shared/when";
import { isRunning, leftOf, startable } from "$shared/working";
import { dayInTime, type DayInTime } from "./dayplan";
import { groupsOf } from "./alongside";
import { endRange } from "./threadof";
import { chosenRows } from "./withkeys";
import * as plan from "./planning";
import * as run from "./starts";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** The selected row's entry (in a thread: the thread). */
const selected = (): Id | undefined => outline.selected?.id ?? view.current?.id;

/** Why it can't run, if it can't: only something on today's plan to get done, with no time of its
 *  own. */
function cannotRun(entry: Id): string | undefined {
  const item = store.model.plans.item(view.today, entry);
  if (item?.choice !== "in") return "Only what's on today's plan runs: [[c]] plans it";
  if (item.app) return "That's time for an app, from the phone: nothing to do or plan";
  if (item.outcome === "done") return "That's done";
  if (item.at) return "That's at a time: it runs then";
  return undefined;
}

/** Today as it's laid out now, and the entry's row in it, if it can run (not a task in parts). */
function today(entry: Id): { t: DayInTime; row: DayRow } | undefined {
  const t = dayInTime(store.model, view.today, Date.now());
  const row = t.laid.order.find((r) => r.id === entry);
  if (row && startable(row, t.laid.order)) return { t, row };
  flash("It's in parts around a break, so it can't run", "warn");
  return undefined;
}

const leftWords = (n: number): string => (n > 0 ? `${duration(n)} left` : "nothing left");

/** r or R on a V run of the plan's rows: those that can run start together. */
async function runRun(ids: readonly Id[], alongside: boolean): Promise<void> {
  const t = dayInTime(store.model, view.today, Date.now());
  const rows = t.laid.order.filter((r) => ids.includes(r.id) && !cannotRun(r.id) && !isRunning(r, t.now));
  if (rows.length) await startGroup(t, rows, alongside);
  else flash("None of those can start: only today's rows to do, not at a time or running", "warn");
}

/** r, and R (alongside): started, switching from what else is running; on what's running, stopped.
 *  On a V run of the plan's rows, they all start together. */
export async function runSelected(alongside: boolean): Promise<void> {
  const run = view.current ? [] : chosenRows(view.today);
  endRange();
  if (run.length > 1) return runRun(run, alongside);
  const entry = selected();
  if (entry) await runOne(entry, alongside);
}

/** Done today (not time for an app): r keeps it going. */
function doneToday(entry: Id): boolean {
  const item = store.model.plans.item(view.today, entry);
  return item?.choice === "in" && item.outcome === "done" && !item.app;
}

async function runOne(entry: Id, alongside: boolean): Promise<void> {
  if (doneToday(entry)) return keepGoing(entry, alongside);
  const why = cannotRun(entry);
  if (why) {
    flash(why, "warn");
    return;
  }
  const at = today(entry);
  if (!at) return;
  if (isRunning(at.row, at.t.now)) await stopRunning(at, alongside);
  else await startRunning(at, alongside);
}

/** r on what's done today: not done after all, and running again (one undo). */
async function keepGoing(entry: Id, alongside: boolean): Promise<void> {
  const undone: Draft = { type: "mark", data: { entry, day: view.today, outcome: null } };
  await keepSelected(() => run.start([entry], alongside, [undone]));
  flash(`${titleOf(store.model.get(entry))}: going again${alongside ? ", alongside" : ""}, u to undo`);
}

async function stopRunning({ t, row }: { t: DayInTime; row: DayRow }, alongside: boolean): Promise<void> {
  if (alongside) {
    flash("It's running already: [[r]] stops it", "warn");
    return;
  }
  await keepSelected(() => run.stop(row.id));
  flash(`${row.title} stopped, ${leftWords(leftOf(row, t.credit))}, u to undo`);
}

/** The rows planned alongside `row` (W10), it among them, if it's in a group. */
const groupOf = (t: DayInTime, row: DayRow): DayRow[] | undefined =>
  [...groupsOf(t).values()].find((g) => g.some((r) => r.id === row.id));

/** r on a row planned alongside others: they all start, together, and what else is running stops;
 *  R: they all start alongside what's running. */
async function startGroup(t: DayInTime, group: readonly DayRow[], alongside: boolean): Promise<void> {
  const ids = new Set(group.map((r) => r.id));
  const others = alongside ? [] : t.laid.order.filter((r) => !ids.has(r.id) && isRunning(r, t.now));
  await keepSelected(() => run.start([...ids], alongside));
  const stopped = others.length ? `; ${others.map((r) => r.title).join(" and ")} stopped` : "";
  const titles = group.map((r) => r.title).join(" and ");
  flash(`${titles} started together${alongside ? ", alongside" : stopped}, u to undo`);
}

async function startRunning({ t, row }: { t: DayInTime; row: DayRow }, alongside: boolean): Promise<void> {
  const group = groupOf(t, row);
  if (group) return startGroup(t, group, alongside);
  const others = alongside ? [] : t.laid.order.filter((r) => r.id !== row.id && isRunning(r, t.now));
  await keepSelected(() => run.start([row.id], alongside));
  const stopped = others.length ? `; ${others.map((r) => r.title).join(" and ")} stopped` : "";
  flash(`${row.title} running${alongside ? " alongside" : ""}${stopped}, u to undo`);
}

/** c on a row worked on today (started, or what's left said): :left, with what's left now. */
export function startLeft(entry: Id): boolean {
  if (cannotRun(entry)) return false;
  const t = dayInTime(store.model, view.today, Date.now());
  const row = t.laid.order.find((r) => r.id === entry);
  if (!row || (!row.ran && !row.estimate)) return false;
  ui.overlay = { kind: "command", text: `left ${duration(leftOf(row, t.credit))}`, entry };
  return true;
}

/** What :left's words say: minutes, or (nothing) as planned again. */
function leftOfWords(arg: string): number | null | { error: string } {
  if (!arg.trim()) return null;
  const said = parseCommit(arg);
  return "error" in said ? said : (said.limit ?? 0);
}

/** :left [length]: what's left of it, said now; with nothing, as planned again. */
export async function leftCommand(arg: string, opened?: Id): Promise<void> {
  const entry = opened ?? selected();
  const why = entry ? cannotRun(entry) : "Nothing to say it of";
  const minutes = leftOfWords(arg);
  if (!entry || why) flash(why ?? "", "warn");
  else if (minutes !== null && typeof minutes === "object") flash(minutes.error, "warn");
  else {
    await keepSelected(() => plan.left(entry, minutes));
    flash(`${minutes === null ? "As planned again" : leftWords(minutes)}, u to undo`);
  }
}
