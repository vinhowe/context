// Which lines are to-dos (the user, 2026-11-08: "make it so that today isn't by default x-able …
// some of them can be made tickable. But by default plain"). A line on the day is plain until it's
// made a to-do (`todo`, C); only then does x tick it, and it counts toward the day's done. A habit
// is ticked every day as it was, and a line already marked that day stays as marked.
import type { EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import type { Standing } from "./livestore/standing";

/** Which lines are to-dos, as it stands (livestore/standing.ts). */
export class Todos {
  private readonly said: Standing<true>;

  constructor(said: Standing<true>) {
    this.said = said;
  }

  has(entry: Id): boolean {
    return this.said.get(entry) === true;
  }
}

/** What puts it back as a to-do or a plain line, as it is now. */
export const TODO_UNDO = {
  todo: ({ data }: { data: EventData["todo"] }, { model }: { model: Model }): Draft[] => [
    { type: "todo", data: { entry: data.entry, on: model.todos.has(data.entry) } },
  ],
};
