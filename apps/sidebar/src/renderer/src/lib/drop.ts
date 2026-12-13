// A link dropped anywhere on the sidebar goes into the entry box, at the cursor if you're writing
// there (else at the end), and the box takes the keyboard. A drop into an editor is the editor's
// (it puts the text where it's dropped). Nothing dropped ever navigates the window away; main
// refuses that too.
import { sidebar } from "$lib/ipc";
import type { EditorView } from "@codemirror/view";
import { linksIn } from "@context/editor";
import { titleLater } from "./linktitle";
import { focusComposer, ui } from "./ui.svelte";
import { used } from "./usage";

/** Into the box at the cursor (a space before it if it would touch a word), left after it. */
function insertAtCursor(view: EditorView, text: string): void {
  const { doc, selection } = view.state;
  const at = selection.main.head;
  const before = at > 0 ? doc.sliceString(at - 1, at) : "";
  const insert = (before && !/\s/.test(before) ? " " : "") + text;
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
}

function onDrop(e: DragEvent): void {
  if (e.target instanceof Element && e.target.closest(".cm-editor")) return;
  e.preventDefault();
  const box = ui.composer;
  const links = e.dataTransfer
    ? linksIn(e.dataTransfer.getData("text/uri-list"), e.dataTransfer.getData("text/plain"))
    : [];
  if (!box || !links.length) return;
  used("write.drop-link", "drop");
  const writing = box.hasFocus;
  focusComposer();
  if (!writing) box.dispatch({ selection: { anchor: box.state.doc.length } });
  const at = box.state.selection.main.head;
  insertAtCursor(box, links.join(" "));
  for (const url of links) titleLater(box, at, url);
  sidebar.takeKeyboard();
}

export function watchDrops(target: EventTarget = window): () => void {
  const onDragOver = (e: Event) => {
    const de = e as DragEvent;
    de.preventDefault();
    if (de.dataTransfer) de.dataTransfer.dropEffect = "copy";
  };
  const onDropEvent = (e: Event) => onDrop(e as DragEvent);
  target.addEventListener("dragover", onDragOver);
  target.addEventListener("drop", onDropEvent);
  return () => {
    target.removeEventListener("dragover", onDragOver);
    target.removeEventListener("drop", onDropEvent);
  };
}
