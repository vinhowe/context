// The day's keys, on the selected row: c commits it to today, x marks it done (or not), dd in
// Today's day sections takes it off the plan, says not today or drops it, and > puts it off
// until a day. c and > open the command line on a line to edit (:commit, :defer), so the keys
// teach the commands. The facts each one appends are in planning.ts.
import type { Id } from "$shared/model";
import type { Carried } from "$shared/plan";
import { commitLine, dayName, parseCommit, parseDefer } from "$shared/when";
import { unfileSelected } from "./changes";
import { isDaySection } from "./outline";
import * as plan from "./planning";
import { commitWords } from "./plantext";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** What c, x and > act on: the selected row's entry (in an empty thread, the thread). */
const selectedEntry = (): Id | undefined => outline.selected?.id ?? view.current?.id;

const carriedOf = (entry: Id): Carried | undefined => view.day.carried.find((c) => c.entry === entry);

/** The selected row, if it's one of Today's carried-over commitments. */
function carriedRow(): Carried | undefined {
  const r = outline.selRow;
  return r?.depth === 0 && r.section === "carried" ? carriedOf(r.entry.id) : undefined;
}

/** c: the command line on `commit` and what's committed now (today's, else what's carried over),
 *  so editing the line edits them. */
export function startCommit(): void {
  const entry = selectedEntry();
  if (!entry) return;
  const item = store.model.plans.item(view.today, entry);
  const now = item?.choice === "in" ? item : carriedOf(entry);
  ui.overlay = { kind: "command", text: `commit ${commitLine(now ?? {})}`, entry };
}

/** >: the command line on `defer `, to say until when (and why). */
export function startDefer(): void {
  const entry = selectedEntry();
  if (entry) ui.overlay = { kind: "command", text: "defer ", entry };
}

/** :commit and :defer act on what c or > opened them for; typed, on the thread on screen, or at
 *  Today on the selected row. */
const commandTarget = (opened?: Id): Id | undefined => opened ?? view.current?.id ?? outline.selected?.id;

/** :commit [limit] [time]: on today's plan with exactly these details. */
export async function commitCommand(arg: string, opened?: Id): Promise<void> {
  const args = parseCommit(arg);
  const entry = commandTarget(opened);
  if ("error" in args) flash(args.error, "warn");
  else if (!entry) flash("Nothing to commit", "warn");
  else {
    await keepSelected(() => plan.commit(entry, args, view.today));
    const words = commitWords(args);
    flash(`On today's plan${words ? `, ${words}` : ""}, u to undo`);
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

/** x: done today (a row carried over: done on the day it was for), or not done any more. */
export async function toggleDoneSelected(): Promise<void> {
  const entry = selectedEntry();
  if (!entry) return;
  const day = carriedRow()?.day;
  const res = await keepSelected(() => plan.toggleDone(entry, day ?? view.today));
  const when = day ? ` (${dayName(day, view.today)})` : "";
  flash(`${res === "done" ? "Done" : "Not done"}${when}, u to undo`);
}

/** dd: in Today's day sections, off the plan, not today, or dropped (by section); anywhere else,
 *  out of the thread it's shown under. */
export async function removeSelected(): Promise<void> {
  const r = outline.selRow;
  const carried = carriedRow();
  if (r?.depth !== 0 || !isDaySection(r.section)) await unfileSelected();
  else if (r.section === "plan") await settle("Off today's plan", () => plan.takeOff(r.entry.id, view.today));
  else if (r.section === "suggested") await settle("Not today", () => plan.notToday(r.entry.id));
  else if (carried) await settle("Dropped", () => plan.drop(carried.entry, carried.day));
}

/** A change to the selected row's place in the day, then a word about it. */
async function settle(done: string, change: () => Promise<unknown>): Promise<void> {
  await keepSelected(change);
  flash(`${done}, u to undo`);
}
