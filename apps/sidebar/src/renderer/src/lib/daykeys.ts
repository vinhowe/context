// The keys about days (docs/day-threads.md), on the selected row. In a day's thread, x is done that
// day (or not any more) and dd takes the line off the day; anywhere else x crosses off and dd takes
// it out of the thread it's shown under, as in any thread. c puts the row (or the thread on screen)
// on today's thread; > puts it off until a day, with the reason written into it (:defer). On a
// challenge, X answers it, against its prediction (AnswerLine). Each one batch, one undo.
import { isChallenge } from "$shared/challenge";
import { doneDrafts, doneOn, offDay, onDay } from "$shared/daythreads";
import { newId } from "$shared/ids";
import { titleOf, type Draft, type Id } from "$shared/model";
import { dayName, parseDefer } from "$shared/when";
import { unfileSelected } from "./changes";
import { toggleCross, crossesHere } from "./crosskeys";
import { perform } from "./history";
import { isPinSection } from "./outline";
import { unpinCommand } from "./pinkeys";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** What the keys act on: the selected row's entry (in an empty thread, the thread on screen). */
const selectedEntry = (): Id | undefined => outline.selected?.id ?? view.inThread?.id;

/** The day whose thread the selected row is shown in, if it's a day's thread. */
function rowDay(): string | undefined {
  const t = outline.selRow?.context ?? view.current?.id;
  return t ? store.model.buffers.dayOf(t) : undefined;
}

const dayWord = (day: string): string => (day === view.today ? "today" : dayName(day, view.today));

/** x: in a day's thread, done that day or not any more; elsewhere, crossed off (crosskeys.ts). */
export async function toggleDoneSelected(): Promise<void> {
  const entry = selectedEntry();
  const day = rowDay();
  if (!entry) return;
  if (!day) {
    if (crossesHere(entry)) await toggleCross(entry);
    else flash("[[x]] crosses off an entry in a thread, or a line of a day", "warn");
    return;
  }
  if (day > view.today) {
    flash("That day hasn't come yet", "warn");
    return;
  }
  const done = !doneOn(store.model, entry, day);
  await keepSelected(() => perform(done ? "done" : "not done", doneDrafts(store.model, entry, day, done)));
  flash(`${done ? "Done" : "Not done"} ${dayWord(day)}, u to undo`);
}

/** dd: in a day's thread, off that day (offDay); on a pin's own row, unpinned; anywhere else, out
 *  of the thread it's shown under. */
export async function removeSelected(): Promise<void> {
  const r = outline.selRow;
  const day = rowDay();
  if (r?.depth === 0 && isPinSection(r.section)) await unpinCommand();
  else if (!r || !day) await unfileSelected();
  else {
    await keepSelected(() => perform("off the day", offDay(store.model, r.entry.id, day)));
    flash(`Off ${dayWord(day)}, u to undo`);
  }
}

/** c: on today's thread (the thread you're in, in an empty one). */
export async function putOnToday(): Promise<void> {
  const entry = selectedEntry();
  if (!entry) return;
  const drafts = onDay(store.model, entry, view.today);
  if (!drafts.length) {
    flash("On today already");
    return;
  }
  await keepSelected(() => perform("on today", drafts));
  flash(`${titleOf(store.model.get(entry))}: on today, u to undo`);
}

/** >: the command line on `defer `, to say until when (and why). */
export function startDefer(): void {
  const entry = selectedEntry();
  if (entry) ui.overlay = { kind: "command", text: "defer ", entry };
}

/** :defer <day> [reason]: out of the way until then, with the reason written in it, and off today's
 *  thread if it's on it. */
export async function deferCommand(arg: string, opened?: Id): Promise<void> {
  const parsed = arg ? parseDefer(arg, view.today) : { error: "usage: :defer <day> [reason]" };
  const entry = opened ?? view.inThread?.id ?? outline.selected?.id;
  if ("error" in parsed) flash(parsed.error, "warn");
  else if (!entry) flash("Nothing to put off", "warn");
  else {
    const note = newId();
    const said: Draft[] = parsed.reason
      ? [
          { type: "create", data: { entry: note, text: parsed.reason } },
          { type: "file", data: { entry: note, thread: entry } },
        ]
      : [];
    const drafts: Draft[] = [
      ...said,
      ...offDay(store.model, entry, view.today),
      { type: "schedule", data: { entry, opens: parsed.opens } },
    ];
    await keepSelected(() => perform("defer", drafts));
    flash(`Until ${dayName(parsed.opens, view.today)}, u to undo`);
  }
}

/** X: on a challenge, its answer line under its row (AnswerLine). */
export function startDone(): void {
  const entry = selectedEntry();
  if (entry && isChallenge(store.model, entry)) ui.answering = entry;
  else flash("[[X]] answers a challenge: [[x]] is done", "warn");
}
