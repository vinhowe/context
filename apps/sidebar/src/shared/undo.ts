// Undo the event-sourced way: never remove or rewrite facts; append the facts that reverse them.
//
// inverseOf(batch, model) computes, against the model as it is BEFORE the batch applies, the
// drafts that would put things back. Undo appends the inverse; redo appends the inverse of that
// (computed again at undo time). History is linear: a stack, not vim's undo tree.
//
// Navigation (focus / unfocus / track) is not undone, the way vim's undo leaves your cursor alone.
import { stanceOverall } from "./feel";
import { stanceIn, type Draft, type EventType, type Id, type Model } from "./model";

interface Context {
  model: Model;
  /** Created in this same batch: everything else about it is covered by deleting it. */
  isNew: (id: Id) => boolean;
}

type DraftOf<K extends EventType> = Extract<Draft, { type: K }>;
/** The drafts that reverse one draft, or null when it can't be reversed. */
type Inverter<K extends EventType> = (d: DraftOf<K>, ctx: Context) => Draft[] | null;

const NAVIGATION = new Set<EventType>(["focus", "unfocus", "track", "task", "back", "drop"]);
const nothing = (): Draft[] => [];

const INVERT: { [K in EventType]: Inverter<K> } = {
  create: ({ data }) => [{ type: "delete", data: { entry: data.entry } }],
  edit: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    return e ? [{ type: "edit", data: { entry: e.id, text: e.text } }] : null;
  },
  file: ({ data }, { model, isNew }) => {
    if (isNew(data.entry) || isNew(data.thread)) return [];
    const e = model.get(data.entry);
    if (!e) return null;
    return e.filings.has(data.thread) ? [] : [{ type: "unfile", data: { entry: e.id, thread: data.thread } }];
  },
  unfile: ({ data }, { model }) => {
    const f = model.get(data.entry)?.filings.get(data.thread);
    if (!f) return []; // wasn't filed: nothing to put back
    const back: Draft[] = [
      { type: "file", data: { entry: data.entry, thread: f.thread, ...(f.felt ? { stance: f.felt } : {}) } },
    ];
    if (f.read !== undefined)
      back.push({ type: "restance", data: { entry: data.entry, thread: f.thread, stance: f.read } });
    return back;
  },
  restance: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    if (!e?.filings.has(data.thread)) return [];
    return [{ type: "restance", data: { entry: e.id, thread: data.thread, stance: stanceIn(e, data.thread) ?? null } }];
  },
  open: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    // There's no fact for "back to not a pursuit", so opening a plain entry can't be undone.
    if (!e || e.state === "none") return null;
    return e.state === "resolved" ? [{ type: "resolve", data: { entry: e.id, outcome: e.outcome ?? "done" } }] : [];
  },
  resolve: ({ data }, { model, isNew }) => {
    if (isNew(data.entry)) return [];
    const e = model.get(data.entry);
    if (e?.state === "open") return [{ type: "open", data: { entry: e.id } }];
    if (e?.state === "resolved" && e.outcome) return [{ type: "resolve", data: { entry: e.id, outcome: e.outcome } }];
    return null;
  },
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
  mark: ({ data }, { model }) => {
    const item = model.plans.item(data.day, data.entry);
    return item ? [{ type: "mark", data: { ...data, outcome: item.outcome ?? null } }] : [];
  },
  pin: ({ data }, { model, isNew }) =>
    isNew(data.entry) || (data.thread !== null && isNew(data.thread)) ? [] : pinAsWas(model, data.entry, data.thread),
  unpin: ({ data }, { model }) =>
    model.pins.get(data.thread, data.entry) ? pinAsWas(model, data.entry, data.thread) : [],
  // The pedals are where you are, not changes (navigation); a name's entry goes with its create.
  task: nothing,
  back: nothing,
  name: nothing,
  drop: nothing,
  feel: ({ data }, { model, isNew }) => {
    const e = model.get(data.entry);
    return isNew(data.entry) || !e ? [] : [{ type: "feel", data: { entry: e.id, stance: stanceOverall(e) ?? null } }];
  },
  private: ({ data }, { model }) => [
    { type: "private", data: { thread: data.thread, on: model.privacy.has(data.thread) } },
  ],
  schedule: ({ data }, { model, isNew }) =>
    isNew(data.entry)
      ? []
      : [{ type: "schedule", data: { entry: data.entry, opens: model.plans.waiting.get(data.entry) ?? null } }],
};

/** What puts a pin back as it is now (not pinned: unpin). */
function pinAsWas(model: Model, entry: Id, thread: Id | null): Draft[] {
  const p = model.pins.get(thread, entry);
  return [p ? { type: "pin", data: { entry, thread, until: p.until } } : { type: "unpin", data: { entry, thread } }];
}

/** What puts an entry's choice for a day back as it is now (no choice: uncommit). */
function choiceAsWas(model: Model, entry: Id, day: string): Draft[] {
  const item = model.plans.item(day, entry);
  if (!item) return [{ type: "uncommit", data: { entry, day } }];
  const { limit, at, aim, outcome } = item;
  const back: Draft[] = [
    item.choice === "out"
      ? { type: "decline", data: { entry, day } }
      : {
          type: "commit",
          data: {
            entry,
            day,
            ...(limit === undefined ? {} : { limit }),
            ...(at ? { at } : {}),
            ...(aim ? { aim } : {}),
          },
        },
  ];
  if (outcome) back.push({ type: "mark", data: { entry, day, outcome } });
  return back;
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

/** Does this batch change anything undo cares about (i.e. more than navigation)? */
export function isUndoable(batch: Draft[]): boolean {
  return batch.some((d) => !NAVIGATION.has(d.type));
}
