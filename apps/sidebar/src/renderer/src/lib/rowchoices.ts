// # in a row being written (newrow.ts): its choices, as the entry box keeps its draft's (more
// threads, a stance, a pin, on today), shown under it as chips and applied as it's kept.
import type { Id } from "$shared/model";
import * as act from "./actions";
import type { MentionItem } from "./mention.svelte";
import { ui, type NewRow, type RowChoices } from "./ui.svelte";

/** The row being written, if one is. */
const writing = (): NewRow | undefined => (ui.editing?.kind === "new" ? ui.editing : undefined);

/** What # has said for it so far. */
export const chosen = (): RowChoices | undefined => writing()?.choices;

/** The thread it goes in by where it's written, if that's made (# doesn't offer it). */
export function rowThread(): Id | undefined {
  const into = writing()?.into;
  return into && "thread" in into ? into.thread : undefined;
}

/** Picked in a row being written: one of its choices. */
export async function onRow(item: MentionItem): Promise<void> {
  const row = writing();
  if (!row) return;
  row.choices ??= { extra: [], stance: null, pin: null, today: false };
  const c = row.choices;
  if (item.kind === "stance") c.stance = item.current ? null : item.value;
  else if (item.kind === "pin") c.pin = item.term;
  else if (item.kind === "today") c.today = !item.on;
  else if (item.kind === "create")
    c.extra = [...c.extra, await (item.parent ? act.newChild(item.name, item.parent.id) : act.newThread(item.name))];
  else
    c.extra = c.extra.includes(item.entry.id)
      ? c.extra.filter((id) => id !== item.entry.id)
      : [...c.extra, item.entry.id];
}
