// Undo the event-sourced way: never remove or rewrite facts; append the facts that reverse them.
//
// inverseOf(batch, model) computes, against the model as it is BEFORE the batch applies, the
// drafts that would put things back. Undo appends the inverse; redo appends the inverse of that
// (computed again at undo time). History is linear: a stack, not vim's undo tree.
//
// Navigation (focus / unfocus / track) is not undone, the way vim's undo leaves your cursor alone.
import { HABIT_UNDO } from "./habitundo";
import { WORK_UNDO } from "./work";
import { DUE_UNDO } from "./due";
import { REPORT_UNDO } from "./report";
import { CHALLENGE_UNDO } from "./challenge";
import { ORDER_UNDO } from "./threadorder";
import { BUFFER_UNDO } from "./buffers";
import { TODO_UNDO } from "./todos";
import { stanceOf } from "./feel";
import type { Draft, EventType, Id, Model } from "./model";
import type { DayItem } from "./plan";

interface Context {
  model: Model;
  /** Created in this same batch: everything else about it is covered by deleting it. */
  isNew: (id: Id) => boolean;
}

type DraftOf<K extends EventType> = Extract<Draft, { type: K }>;
/** The drafts that reverse one draft, or null when it can't be reversed. */
type Inverter<K extends EventType> = (d: DraftOf<K>, ctx: Context) => Draft[] | null;

const NAVIGATION = new Set<EventType>(["focus", "unfocus", "track", "task", "back", "leave", "drop", "wait", "look"]);
/** Tasks' facts: moving around (a pedal, the box, a focus), unless a batch is a row's Start or Stop
 *  (W14: `isUndoable(batch, { tasks: true })`). */
const TASKS = new Set<EventType>(["task", "back", "leave"]);
const nothing = (): Draft[] => [];

const INVERT: { [K in EventType]: Inverter<K> } = {
  create: ({ data }) => [{ type: "delete", data: { entry: data.entry } }],
  edit: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    return e ? [{ type: "edit", data: { entry: e.id, text: e.text } }] : null;
  },
  title: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    return e ? [{ type: "title", data: { entry: e.id, title: e.title ?? null } }] : null;
  },
  file: ({ data }, ctx) => {
    const { model, isNew } = ctx;
    if (isNew(data.entry) || isNew(data.thread)) return [];
    const e = model.get(data.entry);
    if (!e) return null;
    if (e.filings.has(data.thread)) return [];
    // (A stance said as it was filed, in earlier logs, is the entry's: put that back too.)
    return [
      { type: "unfile", data: { entry: e.id, thread: data.thread } },
      ...(data.stance ? stanceAsWas(e.id, ctx) : []),
    ];
  },
  unfile: ({ data }, { model }) => {
    const f = model.get(data.entry)?.filings.get(data.thread);
    if (!f) return []; // wasn't filed: nothing to put back
    return [{ type: "file", data: { entry: data.entry, thread: f.thread, ...(f.day ? { day: f.day } : {}) } }];
  },
  // A stance is the entry's (feel.ts), whichever fact said it.
  restance: ({ data }, ctx) => stanceAsWas(data.entry, ctx),
  open: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    // There's no fact for "back to a plain entry", so making a plain entry a thread can't be undone.
    if (!e || e.state === "none") return null;
    if (e.state === "resolved") return [{ type: "resolve", data: { entry: e.id, outcome: e.outcome ?? "done" } }];
    return [{ type: "open", data: { entry: e.id, ...(e.state === "closed" ? { on: false } : {}) } }];
  },
  resolve: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    if (e?.state === "open") return [{ type: "open", data: { entry: e.id } }];
    if (e?.state === "closed") return [{ type: "open", data: { entry: e.id, on: false } }];
    if (e?.state === "resolved" && e.outcome) return [{ type: "resolve", data: { entry: e.id, outcome: e.outcome } }];
    return null;
  },
  // A sitting's choices stand: there's no taking a choice back, only choosing again.
  compare: () => null,
  cross: ({ data }, { model }) => [
    { type: "cross", data: { entry: data.entry, on: model.get(data.entry)?.crossed === true } },
  ],
  delete: ({ data }, { model }) => {
    const e = model.get(data.entry);
    return e && !e.deleted ? [{ type: "restore", data: { entry: e.id } }] : [];
  },
  restore: ({ data }, { model }) =>
    model.get(data.entry)?.deleted ? [{ type: "delete", data: { entry: data.entry } }] : [],
  focus: nothing,
  unfocus: nothing,
  track: nothing,
  commit: ({ data }, { model, isNew }) => (isNew(data.entry) ? [] : choiceAsWas(model, data.entry, data.day)),
  decline: ({ data }, { model, isNew }) => (isNew(data.entry) ? [] : choiceAsWas(model, data.entry, data.day)),
  uncommit: ({ data }, { model }) =>
    model.plans.item(data.day, data.entry) ? choiceAsWas(model, data.entry, data.day) : [],
  // (A mark stands on its own, a day thread's line having no commit: daythreads.ts.)
  mark: ({ data }, { model }) => [
    { type: "mark", data: { ...data, outcome: model.plans.outcomeOn(data.day, data.entry) ?? null } },
  ],
  pin: ({ data }, { model, isNew }) =>
    isNew(data.entry) || (data.thread !== null && isNew(data.thread)) ? [] : pinAsWas(model, data.entry, data.thread),
  unpin: ({ data }, { model }) =>
    model.pins.get(data.thread, data.entry) ? pinAsWas(model, data.entry, data.thread) : [],
  // The tasks as they were from that moment (W14: undone when a row's Start or Stop said them;
  // otherwise they're moving around, and not undone). A name's entry goes with its create.
  task: ({ data }, { model }) => model.tasks.asNow(data.at ?? new Date().toISOString()),
  back: ({ data }, { model }) => model.tasks.asNow(data.at ?? new Date().toISOString()),
  leave: ({ data }, { model }) => model.tasks.asNow(data.at ?? new Date().toISOString()),
  name: nothing,
  drop: nothing,
  wait: nothing,
  look: nothing,
  feel: ({ data }, ctx) => stanceAsWas(data.entry, ctx),
  private: ({ data }, { model }) => [
    { type: "private", data: { thread: data.thread, on: model.privacy.has(data.thread) } },
  ],
  // (Canvas's, read by nothing now.)
  canvas: () => null,
  take: nothing,
  mute: nothing,
  ...HABIT_UNDO,
  ...WORK_UNDO,
  ...DUE_UNDO,
  ...REPORT_UNDO,
  ...CHALLENGE_UNDO,
  // (The phone's week aims: never written now.)
  intend: nothing,
  ...ORDER_UNDO,
  ...BUFFER_UNDO,
  ...TODO_UNDO,
  arrange: ({ data }, { model }) => [
    { type: "arrange", data: { day: data.day, order: [...(model.arrangement.orderOf(data.day) ?? [])] } },
  ],
  divide: ({ data }, { model }) => [
    {
      type: "divide",
      data: { from: data.from, ...(model.arrangement.saidFor(data.from) ?? model.arrangement.divisionOn(data.from)) },
    },
  ],
  // (The cards' record: never written now.)
  cohere: nothing,
  // (Time for an app: never written now.)
  break: nothing,
  unbreak: nothing,
  schedule: ({ data }, { model, isNew }) =>
    isNew(data.entry)
      ? []
      : [{ type: "schedule", data: { entry: data.entry, opens: model.plans.waiting.get(data.entry) ?? null } }],
};

/** What puts an entry's stance back as it is now. */
function stanceAsWas(entry: Id, { model, isNew }: { model: Model; isNew: (id: Id) => boolean }): Draft[] {
  const e = model.get(entry);
  return isNew(entry) || !e ? [] : [{ type: "feel", data: { entry, stance: stanceOf(e) ?? null } }];
}

/** What puts a pin back as it is now (not pinned: unpin). */
function pinAsWas(model: Model, entry: Id, thread: Id | null): Draft[] {
  const p = model.pins.get(thread, entry);
  return [p ? { type: "pin", data: { entry, thread, until: p.until } } : { type: "unpin", data: { entry, thread } }];
}

/** What puts an entry's choice for a day back as it is now (no choice: uncommit). */
function choiceAsWas(model: Model, entry: Id, day: string): Draft[] {
  const item = model.plans.item(day, entry);
  if (!item) return [{ type: "uncommit", data: { entry, day } }];
  const back: Draft[] = [
    item.choice === "out"
      ? { type: "decline", data: { entry, day } }
      : { type: "commit", data: commitAsWas(item, day) },
  ];
  if (item.outcome) back.push({ type: "mark", data: { entry, day, outcome: item.outcome } });
  return back;
}

/** A commit with everything the item says. */
function commitAsWas(item: DayItem, day: string): Extract<Draft, { type: "commit" }>["data"] {
  const { entry, limit, at, aim, part, app, with: alongside, habit } = item;
  return {
    entry,
    day,
    ...(limit === undefined ? {} : { limit }),
    ...(at ? { at } : {}),
    ...(aim ? { aim } : {}),
    ...(part ? { part } : {}),
    ...(app ? { app } : {}),
    ...(alongside ? { with: alongside } : {}),
    ...(habit ? { habit } : {}),
  };
}

/** null: some part of the batch can't be reversed, so the batch as a whole isn't undoable. */
export function inverseOf(batch: Draft[], model: Model): Draft[] | null {
  const created = new Set(batch.flatMap((d) => (d.type === "create" ? [d.data.entry] : [])));
  const ctx: Context = { model, isNew: (id) => created.has(id) };
  const groups: Draft[][] = [];
  for (const d of batch) {
    const invert = INVERT[d.type] as (d: Draft, ctx: Context) => Draft[] | null;
    const back = invert(d, ctx);
    if (!back) return null;
    groups.push(back);
  }
  // Undo in reverse order, each draft's own reversal kept in its order (re-file, then re-read).
  return groups.reverse().flat();
}

/** Does this batch change anything undo cares about (i.e. more than navigation)? `tasks`: its tasks'
 *  facts count (a row started or stopped, W14). */
export function isUndoable(batch: Draft[], { tasks = false }: { tasks?: boolean } = {}): boolean {
  return batch.some((d) => !NAVIGATION.has(d.type) || (tasks && TASKS.has(d.type)));
}
