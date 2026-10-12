// Writing windows, from the sidebar's side (main/writing.ts has them, lib/writing/ is their page):
// gw opens the selected entry in one (or brings its window up); ⌘⇧↵ in the entry box makes an
// entry of what's written there, filed as it would be, and opens it in one. While an entry is in a
// window, its row says so and isn't edited here (edit.ts).
import * as act from "./actions";
import { compose } from "./compose.svelte";
import { setDoc } from "./editor";
import { outline } from "./selection.svelte";
import { flash, ui } from "./ui.svelte";

/** gw: the selected entry (a thread row: the thread's text) in a window of its own. */
export function writeSelected(): void {
  const r = outline.selRow;
  if (!r) {
    flash("Select an entry to write in a window ([[gw]])");
    return;
  }
  window.sidebar.openWriting(r.entry.id);
}

/** ⌘⇧↵ in the entry box: what's there becomes an entry now (where the box would file it, with its
 *  stance), and it opens in a window to go on writing. Empty, it makes an empty one (which goes if
 *  it's still empty when its window closes). */
export async function writeComposer(): Promise<void> {
  const editor = ui.composer;
  if (!editor) return;
  const text = editor.state.doc.toString();
  const id = await act.addEntry(text, [...compose.dests], { stance: compose.stance });
  setDoc(editor, "");
  compose.stance = null;
  compose.extra = [];
  window.sidebar.openWriting(id);
}
