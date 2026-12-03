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
import { toggleCrossAll, crossesHere } from "./crosskeys";
import { perform } from "./history";
import { isPinSection, type Row } from "./outline";
import { unpinCommand } from "./pinkeys";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** What the keys act on: the selected row's entry (in an empty thread, the thread on screen). */
const selectedEntry = (): Id | undefined => outline.selected?.id ?? view.inThread?.id;

/** The day whose thread a row is shown in, if it's a day's thread. */
function dayOfRow(r: Row | undefined): string | undefined {
  const t = r?.context ?? view.current?.id;
  return t ? store.model.buffers.dayOf(t) : undefined;
}

const dayWord = (day: string): string => (day === view.today ? "today" : dayName(day, view.today));

function targetIds(rows: readonly Row[]): Id[] {
  if (rows.length) return [...new Set(rows.map((r) => r.entry.id))];
  const one = selectedEntry();
  return one ? [one] : [];
}

function offRowDrafts(r: Row): Draft[] {
  const d = dayOfRow(r);
  if (d) return offDay(store.model, r.entry.id, d);
  return r.context ? [{ type: "unfile", data: { entry: r.entry.id, thread: r.context } }] : [];
}

/** x: in a day's thread, done that day (or not any more); elsewhere, crossed off (crosskeys.ts).
 *  Works on 1 row or a VISUAL block in one atomic undo. */
export async function toggleDoneSelected(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const ids = targetIds(rows);
  if (!ids.length) return;
  const day = dayOfRow(rows[0]);
  if (!day) {
    if (ids.some(crossesHere)) await toggleCrossAll(ids);
    else flash("[[x]] crosses off an entry in a thread, or a line of a day", "warn");
    return;
  }
  if (day > view.today) {
    flash("That day hasn't come yet", "warn");
    return;
  }
  const done = ids.some((id) => !doneOn(store.model, id, day));
  const drafts: Draft[] = ids.flatMap((id) => doneDrafts(store.model, id, day, done));
  await keepSelected(() => perform(done ? "done" : "not done", drafts));
  flash(`${done ? "Done" : "Not done"} ${dayWord(day)}, u to undo`);
}

/** dd: in a day's thread, off that day (offDay); on a pin's own row, unpinned; anywhere else, out
 *  of the thread it's shown under. Works on 1 row or a VISUAL block in one atomic undo. */
export async function removeSelected(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0];
  if (rows.length === 1 && first?.depth === 0 && isPinSection(first.section)) {
    await unpinCommand();
    return;
  }
  const day = dayOfRow(first);
  if (!rows.length || !day) {
    await unfileSelected(rows);
    return;
  }
  const drafts = rows.flatMap(offRowDrafts);
  if (!drafts.length) return;
  await keepSelected(() => perform("off the day", drafts));
  flash(`Off ${dayWord(day)}`, { toast: true, undo: true });
}

/** c: on today's thread (the thread you're in, in an empty one). Works on 1 row or a VISUAL block. */
export async function putOnToday(target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const ids = targetIds(rows);
  if (!ids.length) return;
  const drafts: Draft[] = ids.flatMap((id) => onDay(store.model, id, view.today));
  if (!drafts.length) {
    flash("On today already");
    return;
  }
  await keepSelected(() => perform("on today", drafts));
  const who = ids.length === 1 ? titleOf(store.model.get(ids[0] ?? "")) : `${String(ids.length)} entries`;
  flash(`${who}: on today, u to undo`);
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
