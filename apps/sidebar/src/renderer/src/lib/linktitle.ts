// Links written into an editor become [Title](url) once their page's title arrives (main fetches
// it, links.ts), as Obsidian's Auto Link Title does: pasted (⌘V) or dropped. The link goes in at
// once, as typed; the title replaces it only if it's still there, untouched, so nothing waits on
// the network and sending first just keeps the bare link. Pasted over selected text, a link wraps
// it instead: [that text](url).
import type { EditorView } from "@codemirror/view";
import { linkText } from "$shared/pagemeta";
import { linksIn } from "./links";

/** Where the bare link is now: of its copies not already a link's target, the nearest to where it
 *  was written (writing before it moves it along). -1: gone. */
function bareAt(doc: string, url: string, near: number): number {
  let best = -1;
  for (let i = doc.indexOf(url); i >= 0; i = doc.indexOf(url, i + 1)) {
    const target = doc.slice(Math.max(0, i - 2), i) === "](";
    if (!target && (best < 0 || Math.abs(i - near) < Math.abs(best - near))) best = i;
  }
  return best;
}

/** Once its title arrives, the link written at `from` becomes [Title](url), if it's still there. */
export function titleLater(view: EditorView, from: number, url: string): void {
  void window.sidebar.linkTitle(url).then((title) => {
    if (!title || !view.dom.isConnected) return;
    const at = bareAt(view.state.doc.toString(), url, from);
    if (at >= 0) view.dispatch({ changes: { from: at, to: at + url.length, insert: `[${linkText(title)}](${url})` } });
  });
}

/** ⌘V of a link: over selected text, it wraps it; else it goes in and its title follows. */
export function pasteLink(e: ClipboardEvent, view: EditorView): boolean {
  const [url, ...more] = linksIn("", e.clipboardData?.getData("text/plain") ?? "");
  if (!url || more.length) return false;
  e.preventDefault();
  const { from, to } = view.state.selection.main;
  if (from !== to) {
    const insert = `[${view.state.doc.sliceString(from, to)}](${url})`;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
    return true;
  }
  view.dispatch({ changes: { from, insert: url }, selection: { anchor: from + url.length } });
  titleLater(view, from, url);
  return true;
}
