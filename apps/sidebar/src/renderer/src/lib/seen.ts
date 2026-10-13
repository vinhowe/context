// Seen attention (docs/the-model.md): a visit is the thread open in the sidebar while it has the
// keyboard, and no longer. Going into a thread with the keyboard here is a focus; giving the
// keyboard up (⇧Esc, right ⌘⌘ away, a click elsewhere) ends the visit this sidebar opened with an
// unfocus said as a yield, and if that was a look into another thread, the sidebar goes back to
// what's started (left at Today, it stays there); summoned onto a thread, it's a visit again.
// With focus tracking off nothing is seen. What's vouched for (a start, a pedal, Claude's message)
// is tasks' facts, untouched here.
import type { Id } from "$shared/model";
import * as act from "./actions";
import { store } from "./store.svelte";
import { toStarted } from "./taskfollow.svelte";
import { ui } from "./ui.svelte";
import { view } from "./view.svelte";

/** The visit this sidebar opened (the only one it ends: one from elsewhere is theirs). */
let mine: Id | null = null;

/** In `thread`, seen: a focus, if it isn't the visit already. */
export async function visit(thread: Id): Promise<void> {
  mine = thread;
  if (store.model.current?.id !== thread) await act.focusThread(thread);
}

/** The sidebar has the keyboard, or gave it up. */
export async function keyboard(has: boolean): Promise<void> {
  if (!store.model.tracking) return;
  const c = view.current;
  if (has) {
    if (c) await visit(c.id);
    return;
  }
  const was = mine;
  mine = null;
  if (was && store.model.current?.id === was) {
    await store.append([{ type: "unfocus", data: { thread: was, reason: "yield" } }]);
  }
  if (ui.editing) ui.editor?.commit(); // (an edit left open saves before the view moves)
  toStarted();
}
