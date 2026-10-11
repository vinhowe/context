// Undoing habits' facts (habits.ts), against the model as it was before them: what held from that
// day, said again; a day reviewed, not after all (or again).
import type { Draft, EventData, Id, Model } from "./model";

interface Ctx {
  model: Model;
  isNew: (id: Id) => boolean;
}

/** What puts back whether it stood from that day, and until when. */
function standingAsWas(model: Model, entry: Id, from: string): Draft {
  const s = model.habits.standingOn(entry, from);
  return s && s !== "withdrawn"
    ? { type: "stand", data: { entry, from, until: s.until } }
    : { type: "withdraw", data: { entry, from } };
}

export const HABIT_UNDO = {
  habit: ({ data }: { data: EventData["habit"] }, { model, isNew }: Ctx): Draft[] =>
    isNew(data.entry)
      ? []
      : [{ type: "habit", data: { ...data, per: model.habits.perOn(data.entry, data.from) ?? null } }],
  stand: ({ data }: { data: EventData["stand"] }, { model, isNew }: Ctx): Draft[] =>
    isNew(data.entry) ? [] : [standingAsWas(model, data.entry, data.from)],
  withdraw: ({ data }: { data: EventData["withdraw"] }, { model, isNew }: Ctx): Draft[] =>
    isNew(data.entry) ? [] : [standingAsWas(model, data.entry, data.from)],
  close: ({ data }: { data: EventData["close"] }, { model }: Ctx): Draft[] => [
    { type: "close", data: { day: data.day, on: model.habits.isClosed(data.day) } },
  ],
};
