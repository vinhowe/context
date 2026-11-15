// b: the notes of the thread on screen (edit.ts editBody). At Today with no thread made yet for the
// day (or its week, its month: docs/day-threads.md), b makes it first, so its notes can be written
// as any thread's are.
import { tick } from "svelte";
import { bufferFor } from "$shared/buffers";
import { editBody } from "./edit";
import { perform } from "./history";
import { store } from "./store.svelte";
import { view } from "./view.svelte";

export async function editNotes(): Promise<void> {
  if (!view.current && !view.id && !view.over) {
    const { drafts } = bufferFor(store.model, view.span, view.date);
    await perform("notes", drafts);
    await tick();
  }
  editBody();
}
