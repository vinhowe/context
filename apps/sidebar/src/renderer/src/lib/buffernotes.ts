// b: the notes of the thread on screen (edit.ts editBody). At glance, the notes of the section
// you're in: into its thread first (glancekeys.ts). A day's (or week's, month's) thread not made yet
// (docs/day-threads.md) is made first, so its notes can be written as any thread's are.
import { tick } from "svelte";
import { bufferFor } from "$shared/buffers";
import { editBody } from "./edit";
import { enterSection, sectionHere } from "./glancekeys";
import { perform } from "./history";
import { store } from "./store.svelte";
import { view } from "./view.svelte";

export async function editNotes(): Promise<void> {
  if (view.atGlance) await enterSection(sectionHere());
  if (!view.current && !view.id && !view.over) {
    const { drafts } = bufferFor(store.model, view.span, view.date);
    await perform("notes", drafts);
    await tick();
  }
  editBody();
}
