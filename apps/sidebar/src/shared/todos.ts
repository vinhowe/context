// Which lines are to-dos (the user, 2026-11-08: "make it so that today isn't by default x-able …
// some of them can be made tickable. But by default plain"). A line on the day is plain until it's
// made a to-do (`todo`, C); only then does x tick it, and it counts toward the day's done. A habit
// is ticked every day as it was, and a line already marked that day stays as marked.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";

export class Todos {
  private readonly todos = new Set<Id>();

  todo({ data }: Envelope<"todo">): void {
    if (data.on) this.todos.add(data.entry);
    else this.todos.delete(data.entry);
  }

  has(entry: Id): boolean {
    return this.todos.has(entry);
  }
}

/** Does x tick it on that day: a to-do, a habit, or marked that day already. */
export function isTickable(m: Model, entry: Id, day: string): boolean {
  return m.todos.has(entry) || !!m.get(entry)?.habit || !!m.plans.item(day, entry)?.outcome;
}

/** The model's applier. */
export const TODO_APPLY = {
  todo: (m: Model, ev: Envelope<"todo">): void => {
    m.todos.todo(ev);
  },
};

/** What puts it back as a to-do or a plain line, as it is now. */
export const TODO_UNDO = {
  todo: ({ data }: { data: EventData["todo"] }, { model }: { model: Model }): Draft[] => [
    { type: "todo", data: { entry: data.entry, on: model.todos.has(data.entry) } },
  ],
};
