// A picture pasted (⌘V) or dropped into any editor, as Obsidian takes one: kept in the asset store
// by its content (main/assets.ts), and its reference written where it was put (imagerefs.ts), over
// what was selected. Shown there as the picture whenever the cursor's off its line (mdlive.ts),
// and in the entry's row (md.ts).
import { sidebar } from "$lib/ipc";
import type { EditorView } from "@codemirror/view";
import { imageRef } from "$shared/imagerefs";
import { flash } from "./ui.svelte";
import { used } from "./usage";

/** The pictures taken, by their type, and the name each is kept under. */
const EXT: Partial<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/jxl": "jxl",
  "image/heic": "heic",
  "image/tiff": "tiff",
};

const pictureIn = (dt: DataTransfer | null): File | undefined => [...(dt?.files ?? [])].find((f) => EXT[f.type]);

/** Keep it, then write its reference at `at` (if the editor's still there). */
async function put(view: EditorView, file: File, at: number, how: string): Promise<void> {
  const name = await sidebar.storeAsset(new Uint8Array(await file.arrayBuffer()), EXT[file.type] ?? "png");
  const [sha = "", ext = ""] = name?.split(".") ?? [];
  if (!name) {
    flash("Couldn't keep that picture (too big, or nowhere to keep it here)", { toast: true, tone: "warn" });
    return;
  }
  if (!view.dom.isConnected) return;
  used("write.picture", how);
  const ref = imageRef({ sha, ext });
  const pos = Math.min(at, view.state.doc.length);
  view.dispatch({ changes: { from: pos, insert: ref }, selection: { anchor: pos + ref.length } });
  view.focus();
}

/** ⌘V of a picture: in it goes, where the cursor is. */
export function pasteImage(e: ClipboardEvent, view: EditorView): boolean {
  const file = pictureIn(e.clipboardData);
  if (!file) return false;
  e.preventDefault();
  const { from, to } = view.state.selection.main;
  if (from !== to) view.dispatch({ changes: { from, to } });
  void put(view, file, from, "⌘V");
  return true;
}

/** A picture dropped on the editor: in it goes, where it was dropped. */
export function dropImage(e: DragEvent, view: EditorView): boolean {
  const file = pictureIn(e.dataTransfer);
  if (!file) return false;
  e.preventDefault();
  const at = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
  void put(view, file, at, "drop");
  return true;
}
