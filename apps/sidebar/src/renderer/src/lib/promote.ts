// Lazy promotion (docs/outline.md): a line of a thread's notes stays text until it's asked to do
// what only an entry can. In the notes' editor, `:commit`, `:due`, `:pin` (and the other commands
// about an entry) on a line make it one, the first time: an entry of its words, filed in the
// thread, and the line a link to it, where it was (a list's marker kept; ticked, it's crossed
// off). Then the command runs on that entry, as on its row. A line that's a link already is that
// entry. The notes are saved with the link there and then, and the editor stays open.
import type { EditorView } from "@codemirror/view";
import { newId } from "$shared/ids";
import { lineEntry, linkTo } from "$shared/entrylinks";
import { withBody, type Draft, type Entry, type Id } from "$shared/model";
import { runCommand } from "./commands";
import { perform } from "./history";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";

/** The line under the cursor, as an entry: the one it links, or a new one made of it. */
async function lineAsEntry(v: EditorView, thread: Entry): Promise<Id | null> {
  const line = v.state.doc.lineAt(v.state.selection.main.head);
  const asked = lineEntry(line.text);
  if (!asked) return null;
  if ("linked" in asked) return asked.linked;
  const entry = newId();
  const text = asked.prefix + linkTo(entry, asked.words);
  v.dispatch({ changes: { from: line.from, to: line.to, insert: text } });
  const notes = v.state.doc.toString();
  const drafts: Draft[] = [
    { type: "create", data: { entry, text: asked.words } },
    { type: "file", data: { entry, thread: thread.id } },
  ];
  if (asked.ticked) drafts.push({ type: "cross", data: { entry, on: true } });
  const now = store.model.get(thread.id) ?? thread;
  drafts.push({ type: "edit", data: { entry: thread.id, text: withBody(now, notes) } });
  await perform("line as entry", drafts);
  return entry;
}

/** `:name arg` typed in a thread's notes: run on the line under the cursor, as an entry. */
export async function onLine(command: string, v: EditorView, thread: Entry): Promise<void> {
  const entry = await lineAsEntry(v, thread);
  if (!entry) {
    flash("Nothing on this line to make an entry of", "warn");
    return;
  }
  await runCommand(command, { entry, thread: thread.id });
}
