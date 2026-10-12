// Breaks (time for an app). One in an earlier log is an entry, and isn't filed in its app's
// thread: a break's own entry stands for time in the plan, and an app's thread full of entries that only say its name is
// noise (the thread is for what you write about the app). The model already keeps them out of
// thread logs (model.ts); this takes any that are filed out of their threads, as facts, so every
// device sees the same (once, as the app starts; nothing's rewritten, and u undoes it). One said
// as a fact of its own (shared/breaks.ts, breakkeys.ts) has no entry: its row has one standing in (today.ts).
import { isBreak } from "$shared/plan";
import type { Draft } from "$shared/model";
import { perform } from "./history";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";

export async function unfileBreaks(): Promise<void> {
  const m = store.model;
  const drafts: Draft[] = [];
  for (const e of m.entries.values()) {
    if (e.deleted || !e.filings.size || !isBreak(m, e.id)) continue;
    for (const thread of e.filings.keys()) drafts.push({ type: "unfile", data: { entry: e.id, thread } });
  }
  if (!drafts.length) return;
  await perform("breaks out of their apps' threads", drafts);
  flash(
    `${String(drafts.length)} break${drafts.length === 1 ? "" : "s"} taken out of their apps' threads ([[u]] to undo)`,
  );
}
