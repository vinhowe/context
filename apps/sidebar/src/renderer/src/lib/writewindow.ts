// Writing windows, from the sidebar's side (main/writing.ts has them, lib/writing/ is their page):
// gw opens the selected entry in one (or brings its window up); ⌘⇧↵ in the entry box makes an
// entry of what's written there, filed as it would be, and opens it in one. While an entry is in a
// window, its row says so and isn't edited here (edit.ts).
import { sidebar } from "$lib/ipc";
import { sendBox } from "./compose.svelte";
import { outline } from "./selection.svelte";
import { flash, ui } from "./ui.svelte";

/** gw: the selected entry (a thread row: the thread's text) in a window of its own. */
export function writeSelected(): void {
  const r = outline.selRow;
  if (!r) {
    flash("Select an entry to write in a window ([[gw]])");
    return;
  }
  sidebar.openWriting(r.entry.id);
}

/** ⌘⇧↵ in the entry box: what's there becomes an entry now, as ⌘↵ would send it (filed, felt and
 *  pinned as the box says: compose.svelte.ts), and it opens in a window to go on writing. Empty, it
 *  makes an empty one (which goes if it's still empty when its window closes). */
export async function writeComposer(): Promise<void> {
  const editor = ui.composer;
  if (!editor) return;
  const { id } = await sendBox(editor.state.doc.toString());
  sidebar.openWriting(id);
}
