// Day, span, and cross-off commands (docs/day-threads.md): x (done in a day's thread, crossed off
// in any other thread), dd (off a day / unpin / unfile), c (put on today), :today <name>,
// wd/ww/wm (move between day/week/month), :defer <day> [reason], and X (answer a challenge).
import { isChallenge } from "$shared/challenge";
import { doneDrafts, doneOn, offDay, onDay } from "$shared/daythreads";
import { newId } from "$shared/ids";
import { titleOf, type Draft, type Id } from "$shared/model";
import { byName } from "$shared/names";
import { moveDrafts, type Span } from "$shared/spans";
import { dayName, parseDefer } from "$shared/when";
import { unfileSelected } from "./changes";
import { unpinCommand } from "./entry-commands";
import { perform } from "./history";
import { isPinSection, type Row } from "./outline";
import { plannable } from "./plannable";
import { keepSelected, outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { endRange } from "./threadof";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

const selectedEntry = (): Id | undefined => outline.selected?.id ?? view.inThread?.id;
const dayWord = (day: string): string => (day === view.today ? "today" : dayName(day, view.today));

function dayOfRow(r: Row | undefined): string | undefined {
  const t = r?.context ?? view.current?.id;
  return t ? store.model.buffers.dayOf(t) : undefined;
}

function targetIds(rows: readonly Row[]): Id[] {
  if (rows.length) return [...new Set(rows.map((r) => r.entry.id))];
  const one = selectedEntry();
  return one ? [one] : [];
}

function crossesHere(entry: Id): boolean {
  const e = store.model.get(entry);
  return !!view.current && entry !== view.current.id && !!e;
}

async function toggleCrossAll(entries: readonly Id[]): Promise<void> {
  const ids = [...new Set(entries)].filter(crossesHere);
  if (!ids.length) return;
  const on = ids.some((id) => store.model.get(id)?.crossed !== true);
  await keepSelected(() =>
    perform(
      on ? "cross off" : "not crossed off",
      ids.map((entry) => ({ type: "cross", data: { entry, on } })),
    ),
  );
  const label = ids.length === 1 ? `${titleOf(store.model.get(ids[0] ?? ""))}:` : String(ids.length);
  flash(`${label} ${on ? "crossed off" : "not crossed off any more"}`, { toast: true, undo: true });
}

/** x: in a day's thread, done that day (or not any more); elsewhere, crossed off. Atomic undo. */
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

function offRowDrafts(r: Row): Draft[] {
  const d = dayOfRow(r);
  if (d) return offDay(store.model, r.entry.id, d);
  return r.context ? [{ type: "unfile", data: { entry: r.entry.id, thread: r.context } }] : [];
}

/** dd: in a day's thread, off that day; on a pin's own row, unpinned; elsewhere, unfiled. */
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

/** :today <name>: file an existing plannable entry or create a new one onto today's thread. */
export async function todayCommand(arg: string): Promise<void> {
  const name = arg.trim();
  if (!name) {
    flash("usage: :today <what>", "warn");
    return;
  }
  const found = byName(store.model, name, plannable(view.today));
  if ("several" in found) {
    flash(`${String(found.several.length)} are called “${name}”`, "warn");
    return;
  }
  const known = "one" in found ? found.one.id : undefined;
  const entry = known ?? newId();
  const thread = view.inThread?.id;
  const made: Draft[] = known
    ? []
    : [
        { type: "create", data: { entry, text: name } },
        ...(thread ? [{ type: "file" as const, data: { entry, thread } }] : []),
      ];
  await perform("today", [...made, ...onDay(store.model, entry, view.today)]);
  selectEntry(entry);
  flash(`${name}: on today, u to undo`);
}

const SPAN_WORDS: Record<Span, string> = { day: "the day", week: "the week", month: "the month" };

/** wd / ww / wm: move the selected row (or VISUAL block) between day, week, and month buffers. */
export async function moveToSpan(to: Span, target?: readonly Row[]): Promise<void> {
  const rows = target ?? outline.selectedRoots;
  const first = rows[0] ?? outline.selRow;
  const day =
    (first?.context ? store.model.buffers.dayOf(first.context) : undefined) ?? (view.inThread ? view.today : view.date);
  if (day < view.today) {
    flash("That day's over", "warn");
    return;
  }
  endRange();
  const seen = new Set<Id>();
  const drafts: Draft[] = [];
  for (const r of rows) {
    if (seen.has(r.entry.id)) continue;
    seen.add(r.entry.id);
    const from = r.context ? store.model.buffers.keyOf(r.context)?.span : undefined;
    drafts.push(...moveDrafts(store.model, { entry: r.entry.id, to, from }, { day }));
  }
  if (!drafts.length) {
    flash(rows.length ? `Already on ${SPAN_WORDS[to]}` : "Nothing to move", "warn");
    return;
  }
  await keepSelected(() => perform(`to ${SPAN_WORDS[to]}`, drafts));
  flash(`To ${SPAN_WORDS[to]}, u to undo`);
}

/** :defer <day> [reason]: out of the way until then, with reason written in it, and off today. */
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

/** X: on a challenge, open its answer line under its row (AnswerLine). */
export function startDone(): void {
  const entry = selectedEntry();
  if (entry && isChallenge(store.model, entry)) ui.answering = entry;
  else flash("[[X]] answers a challenge: [[x]] is done", "warn");
}
