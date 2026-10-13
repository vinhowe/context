// Plans, intent → facts: what c, x, dd, >, r and :left append (each one batch, so one undo). The
// rules for what Today then shows are in $shared/plan and $shared/working. What's done, off the
// plan or put off stops running, in the same batch.
import { aimDrafts } from "$shared/aim";
import { hhmm } from "$shared/daytime";
import { minuteOn } from "$shared/dayrows";
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { dayOf } from "$shared/plan";
import { ranOf } from "$shared/work";
import type { CommitArgs } from "$shared/when";
import { perform } from "./history";
import { store } from "./store.svelte";

/** The day it is now (days start at 4am). */
const today = (): string => dayOf(Date.now());

/** The minute it is on `day`, as facts say a time ("10:05"). */
const atNow = (day: string): string => hhmm(minuteOn(new Date().toISOString(), day));

/** Stopped now, if it's running (started that day, and not stopped since). */
function stopping(entry: Id, day: string): Draft[] {
  const last = ranOf(store.model, day, entry).at(-1);
  return last && last.to === undefined ? [{ type: "stop", data: { entry, day, at: atNow(day) } }] : [];
}

/** r: running from now, and what else is running (`stop`) stopped now: a switch (none: alongside). */
export function start(entry: Id, stop: readonly Id[], day = today()): Promise<string[]> {
  const at = atNow(day);
  const stops = stop.map((e): Draft => ({ type: "stop", data: { entry: e, day, at } }));
  return perform("start", [...stops, { type: "start", data: { entry, day, at } }]);
}

/** r on what's running: stopped now. */
export function stop(entry: Id, day = today()): Promise<string[]> {
  return perform("stop", stopping(entry, day));
}

/** :left: what's left of it, said now, in minutes (null: as planned again). */
export function left(entry: Id, minutes: number | null, day = today()): Promise<string[]> {
  return perform("left", [{ type: "estimate", data: { entry, day, left: minutes, at: atNow(day) } }]);
}

const commitDraft = (entry: Id, day: string, { limit, at, part }: CommitArgs = {}, aim?: Id): Draft => ({
  type: "commit",
  data: {
    entry,
    day,
    ...(limit ? { limit } : {}),
    ...(at ? { at } : {}),
    ...(aim ? { aim } : {}),
    ...(part ? { part } : {}),
    ...kept(entry, day, !at && !part),
  },
});

/** What c's line can't say, kept as it was: time for an app, a break's place in a task (the
 *  phone's, arrange.ts), and the row it's planned alongside (W10), unless it's given a time or a
 *  part of the day of its own (`together` false). */
function kept(entry: Id, day: string, together = true): { app?: string; into?: number; with?: Id } {
  const was = store.model.plans.item(day, entry);
  if (was?.choice !== "in") return {};
  const { app, into } = was;
  const lead = together ? was.with : undefined;
  return { ...(app ? { app } : {}), ...(into === undefined ? {} : { into }), ...(lead ? { with: lead } : {}) };
}

/** :with: each of `entries` planned alongside `lead` (null: on its own again), as it's planned
 *  otherwise, but for a time or a part of the day of its own (only the lead has those); `order`,
 *  the day's order with them beside their lead. One batch. */
export function alongside(
  entries: readonly Id[],
  lead: Id | null,
  day: string,
  order?: readonly Id[],
): Promise<string[]> {
  const drafts = entries.map((entry): Draft => {
    const { limit, aim, app, into } = store.model.plans.item(day, entry) ?? {};
    return {
      type: "commit",
      data: {
        entry,
        day,
        ...(limit ? { limit } : {}),
        ...(aim ? { aim } : {}),
        ...(app ? { app } : {}),
        ...(into === undefined ? {} : { into }),
        ...(lead ? { with: lead } : {}),
      },
    };
  });
  if (order) drafts.push({ type: "arrange", data: { day, order: [...order] } });
  return perform(lead ? "with" : "on its own", drafts);
}

/** r on a row planned alongside others: they all start now, together, and what else is running
 *  stops. */
export function startAll(entries: readonly Id[], stop: readonly Id[], day = today()): Promise<string[]> {
  const at = atNow(day);
  const stops = stop.map((e): Draft => ({ type: "stop", data: { entry: e, day, at } }));
  return perform("start together", [
    ...stops,
    ...entries.map((e): Draft => ({ type: "start", data: { entry: e, day, at } })),
  ]);
}

/** Chosen before the day it was put off until: it's not waiting any more. */
function stopWaiting(entry: Id, day: string): Draft[] {
  const opens = store.model.plans.waiting.get(entry);
  return opens && opens > day ? [{ type: "schedule", data: { entry, opens: null } }] : [];
}

/** c: on the day's plan with exactly these details (c's line starts from the current ones, so
 *  clearing it clears them). The aim's words become an entry in it (aimDrafts says which). */
export function commit(entry: Id, args: CommitArgs, day = today()): Promise<string[]> {
  const { aim, drafts } = aimDrafts(store.model, { entry, day, words: args.aim ?? "" }, () => newId());
  return perform("commit", [...drafts, commitDraft(entry, day, args, aim), ...stopWaiting(entry, day)]);
}

/** On the day's plan if it isn't yet, so it can be marked: marking something not planned is
 *  logging what you did. */
const onThePlan = (entry: Id, day: string): Draft[] =>
  store.model.plans.item(day, entry)?.choice === "in" ? [] : [commitDraft(entry, day), ...stopWaiting(entry, day)];

/** x: done that day, or not done any more. */
export async function toggleDone(entry: Id, day = today()): Promise<"done" | "not done"> {
  const item = store.model.plans.item(day, entry);
  if (item?.choice === "in" && item.outcome === "done") {
    await perform("not done", [{ type: "mark", data: { entry, day, outcome: null } }]);
    return "not done";
  }
  await perform("done", [
    ...onThePlan(entry, day),
    ...stopping(entry, day),
    { type: "mark", data: { entry, day, outcome: "done" } },
  ]);
  return "done";
}

/** X / :done: done that day (never a toggle), with what happened written into it as an entry,
 *  so it's the day's "wrote" line and part of the thread like anything else written there. */
export function doneWith(entry: Id, words: string, day = today()): Promise<string[]> {
  const text = words.trim();
  const note = newId();
  const written: Draft[] = text
    ? [
        { type: "create", data: { entry: note, text } },
        { type: "file", data: { entry: note, thread: entry } },
      ]
    : [];
  return perform("done", [
    ...written,
    ...onThePlan(entry, day),
    ...stopping(entry, day),
    { type: "mark", data: { entry, day, outcome: "done" } },
  ]);
}

/** dd on a day's plan: off it. Time for an app (`gone`) is gone, as on the phone: it was only ever
 *  asked for. */
export function takeOff(entry: Id, day = today(), { gone = false } = {}): Promise<string[]> {
  const drafts: Draft[] = [{ type: "uncommit", data: { entry, day } }, ...stopping(entry, day)];
  if (gone) drafts.push({ type: "delete", data: { entry } });
  return perform("off the plan", drafts);
}

/** dd on a suggestion: not that day (it's suggested again the next; > puts it off further). */
export function notToday(entry: Id, day = today()): Promise<string[]> {
  return perform("not today", [{ type: "decline", data: { entry, day } }]);
}

/** dd on something carried over: settled, as skipped, on the day it was for. */
export function skip(entry: Id, day: string): Promise<string[]> {
  return perform("skip", [{ type: "mark", data: { entry, day, outcome: "skipped" } }]);
}

/** >: out of the way until `opens`, off today's plan if it's on it, with the reason (if any)
 *  written in it as an entry. */
export function defer(entry: Id, opens: string, reason = ""): Promise<string[]> {
  const day = today();
  const drafts: Draft[] = [];
  if (reason) {
    const note = newId();
    drafts.push({ type: "create", data: { entry: note, text: reason } });
    drafts.push({ type: "file", data: { entry: note, thread: entry } });
  }
  if (store.model.plans.item(day, entry))
    drafts.push({ type: "uncommit", data: { entry, day } }, ...stopping(entry, day));
  drafts.push({ type: "schedule", data: { entry, opens } });
  return perform("defer", drafts);
}
