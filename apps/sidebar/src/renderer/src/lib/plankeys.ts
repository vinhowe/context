// The day's keys, on the selected row, for the day on screen (in a thread: today): c commits it
// to that day, x marks it done (or not), dd in the day's sections takes it off the plan, says not
// that day or skips it, and > puts it off from today until a day. c and > open the command line
// on a line to edit (:commit, :defer), so the keys teach the commands. The facts each one
// appends are in planning.ts. Time for an app (a break, the phone's) is never done, planned or
// put off: it opens the app while it lasts; off the plan, it's gone, as on the phone.
import { aimText } from "$shared/aim";
import type { Id } from "$shared/model";
import { carriedBefore, type Carried } from "$shared/carry";
import { isChallenge } from "$shared/challenge";
import { commitLine, dayName, parseCommit, parseDefer } from "$shared/when";
import { unfileSelected } from "./changes";
import { isDaySection, isPinSection, type DaySection } from "./outline";
import { unpinCommand } from "./pinkeys";
import * as plan from "./planning";
import { movePlan } from "./planmove";
import { unbreak } from "./breakkeys";
import { crossesHere, toggleCross } from "./crosskeys";
import { notOn, onPlan, planOf } from "./plantext";
import { startLeft } from "./runkeys";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";
import { offWeek } from "./weekkeys";

/** What c, x and > act on: the selected row's entry (in an empty thread, the thread). */
const selectedEntry = (): Id | undefined => outline.selected?.id ?? view.current?.id;

/** The day the keys are about: the one on screen at Today; in a thread, today. */
const keyDay = (): string => (view.current ? view.today : view.date);

const OVER = "That day's over: [[x]] logs what you did";

/** Time for an app (the phone's: it opens the app while it lasts), which these keys leave alone,
 *  saying why. */
function isBreak(entry: Id, day: string): boolean {
  if (!store.model.plans.item(day, entry)?.app) return false;
  flash("That's time for an app: nothing to do or plan ([[dd]] takes it off)", "warn");
  return true;
}

const carriedOf = (entry: Id): Carried | undefined => view.day.carried.find((c) => c.entry === entry);

/** The selected row, if it's a line carried over to Today's Plan (carry.ts). */
function carriedRow(): Carried | undefined {
  const r = outline.selRow;
  return r?.depth === 0 && r.section === "plan" && !view.current ? carriedOf(r.entry.id) : undefined;
}

/** c: the command line on `commit` and what's committed now that day (a line carried over keeps
 *  nothing from its own day), so editing the line edits them; on a row worked on today, on `left`, what's left of it
 *  (runkeys.ts). Not on a day gone by. */
export function startCommit(): void {
  const entry = selectedEntry();
  const day = keyDay();
  if (!entry || !committing(entry, day)) return;
  const item = store.model.plans.item(day, entry);
  const from = item?.choice === "in" ? { ...item, day } : undefined;
  const aim = from ? aimText(store.model, entry, from.day) : "";
  const line = commitLine({ limit: from?.limit, at: from?.at, part: from?.part, aim });
  ui.overlay = { kind: "command", text: `commit ${line}`, entry };
}

/** Whether c commits it: not time for an app, not a day gone by; on a row worked on today, c says
 *  what's left of it instead (and that's opened). */
function committing(entry: Id, day: string): boolean {
  if (isBreak(entry, day) || (day === view.today && startLeft(entry))) return false;
  if (day < view.today) flash(OVER, "warn");
  return day >= view.today;
}

/** J and K: the selected row of the day's plan down or up (planmove.ts). Only the Plan's rows, on
 *  today or a later day. */
export async function movePlanSelected(by: 1 | -1): Promise<void> {
  const r = outline.selRow;
  const day = keyDay();
  if (view.current || r?.depth !== 0 || r.section !== "plan") {
    flash("[[J]] and [[K]] move a row of the day's plan", "warn");
    return;
  }
  if (carriedRow()) {
    flash("Carried over: [[c]] puts it on the day to move it", "warn");
    return;
  }
  if (day < view.today) {
    flash(OVER, "warn");
    return;
  }
  const said = await keepSelected(() => movePlan(r.entry.id, by, day, Date.now()));
  if (said) flash(`${said}, u to undo`);
}

/** >: the command line on `defer `, to say until when (and why). */
export function startDefer(): void {
  const entry = selectedEntry();
  if (entry && !isBreak(entry, view.today)) ui.overlay = { kind: "command", text: "defer ", entry };
}

/** :commit and :defer act on what c or > opened them for; typed, on the thread on screen, or at
 *  Today on the selected row. */
const commandTarget = (opened?: Id): Id | undefined => opened ?? view.current?.id ?? outline.selected?.id;

/** :commit [limit] [time] [aim]: on that day's plan with exactly these details. */
export async function commitCommand(arg: string, opened?: Id): Promise<void> {
  const args = parseCommit(arg);
  const entry = commandTarget(opened);
  const day = keyDay();
  if ("error" in args) flash(args.error, "warn");
  else if (!entry) flash("Nothing to commit", "warn");
  else if (isBreak(entry, day)) return;
  else if (day < view.today) flash(OVER, "warn");
  else {
    await keepSelected(() => plan.commit(entry, args, day));
    flash(`${onPlan(day, view.today, args)}, u to undo`);
  }
}

/** :defer <day> [reason]: out of the way until then, with the reason written in it. */
export async function deferCommand(arg: string, opened?: Id): Promise<void> {
  const parsed = arg ? parseDefer(arg, view.today) : { error: "usage: :defer <day> [reason]" };
  const entry = commandTarget(opened);
  if ("error" in parsed) flash(parsed.error, "warn");
  else if (!entry) flash("Nothing to put off", "warn");
  else {
    await keepSelected(() => plan.defer(entry, parsed.opens, parsed.reason));
    flash(`Until ${dayName(parsed.opens, view.today)}, u to undo`);
  }
}

/** x: done that day (a line carried over: on it that day, done), or not done any more. On
 *  a row that isn't planned (Also, Threads), that's logging what you did. */
export async function toggleDoneSelected(): Promise<void> {
  if (onAim()) return;
  const entry = selectedEntry();
  if (entry && crossesHere(entry)) return toggleCross(entry);
  const day = markDay();
  if (!entry || !day || isBreak(entry, day)) return;
  const res = await keepSelected(() => plan.toggleDone(entry, day));
  flash(`${res === "done" ? "Done" : "Not done"}${dayWord(day)}, u to undo`);
}

/** On one of the week's aims, which x leaves alone, saying why. */
function onAim(): boolean {
  const r = outline.selRow;
  if (view.current || r?.depth !== 0 || r.section !== "week") return false;
  flash("An aim is for the week, not done: [[c]] puts it on the day, [[dd]] takes it off the week", "warn");
  return true;
}

/** X: the command line on `done `, to say what happened. */
export function startDone(): void {
  const entry = selectedEntry();
  if (!entry || isBreak(entry, keyDay())) return;
  // (A challenge is answered under its row, against its prediction: AnswerLine.)
  if (isChallenge(store.model, entry) && !view.current) ui.answering = entry;
  else ui.overlay = { kind: "command", text: "done ", entry };
}

/** :done [what happened]: done that day, with the words written into it (planning.doneWith). */
export async function doneCommand(arg: string, opened?: Id): Promise<void> {
  const entry = commandTarget(opened);
  const day = markDay();
  if (!entry || !day || isBreak(entry, day)) return;
  await keepSelected(() => plan.doneWith(entry, arg, day));
  flash(`Done${dayWord(day)}, u to undo`);
}

/** The day x and :done mark: the day on screen. None, with a word why, for a day that hasn't
 *  come. */
function markDay(): string | undefined {
  const day = keyDay();
  if (day <= view.today) return day;
  flash("That day hasn't come yet: [[c]] plans it", "warn");
  return undefined;
}

const dayWord = (day: string): string => (day === view.today ? "" : ` (${dayName(day, view.today)})`);

/** dd in the day's sections, by section: off the plan, not that day; Also is time you spent, so
 *  there's nothing to take back. A line carried over is let go, and so is one that would be
 *  carried again once it's off (carry.ts). */
function offThePlan(entry: Id, day: string): Promise<void> {
  const { plans } = store.model;
  if (carriedRow()?.entry === entry || carriedBefore(store.model, entry, day)) {
    return settle(`Let go`, () => plan.notToday(entry, day));
  }
  // (A break from an earlier log is an entry, gone with it.)
  if (plans.breaks.get(entry)) return settle("Time for an app off", () => unbreak(entry));
  if (plans.item(day, entry)?.app) {
    return settle("Time for an app off, gone", () => plan.takeOff(entry, day, { gone: true }));
  }
  return settle(`Off ${planOf(day, view.today)}`, () => plan.takeOff(entry, day));
}

const SETTLE: Record<DaySection, (entry: Id, day: string) => Promise<void> | void> = {
  week: (entry) => offWeek(entry),
  plan: offThePlan,
  done: offThePlan,
  suggested: (entry, day) => settle(notOn(day, view.today), () => plan.notToday(entry, day)),
  starting: (entry, day) => settle(notOn(day, view.today), () => plan.notToday(entry, day)),
  also: () => {
    flash("Not on the plan: that's time you spent", "warn");
  },
};

/** dd: in the day's sections, by section (SETTLE); on a pin's own row (Pins due, the pins view),
 *  unpin; anywhere else, out of the thread it's shown under. */
export async function removeSelected(): Promise<void> {
  const r = outline.selRow;
  if (r?.depth === 0 && isPinSection(r.section)) await unpinCommand();
  else if (r?.depth !== 0 || !isDaySection(r.section)) await unfileSelected();
  else await SETTLE[r.section](r.entry.id, view.date);
}

/** A change to the selected row's place in the day, then a word about it. */
async function settle(done: string, change: () => Promise<unknown>): Promise<void> {
  await keepSelected(change);
  flash(`${done}, u to undo`);
}
