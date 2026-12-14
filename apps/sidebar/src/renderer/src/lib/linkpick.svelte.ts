// `[[` in an editor: a picker of entries found by what they say (entrysearch.ts), on the words
// typed after it. Picking writes a reference to the entry, its id alone (`[[ID]]`, $shared/refs.ts),
// in place of `[[` and the words; Esc, or the cursor leaving, closes it. ↑ ↓ or ⌃p ⌃n choose, ↵ or
// ⇥ take.
import type { EditorView } from "@codemirror/view";
import { refTo } from "$shared/refs";
import { searchEntries, type Found } from "./entrysearch";
import { listStep } from "@context/ui/keys";
import { store } from "./store.svelte";
import { track } from "./track";
import { used } from "./usage";
import { view } from "./view.svelte";

class LinkPick {
  /** Where it's typed (raw: an editor, compared as itself, never a proxy of it). */
  editor = $state.raw<EditorView | null>(null);
  /** Where `[[` and the words after it are, and the words. */
  at = $state<{ from: number; to: number; query: string } | null>(null);
  sel = $state(0);
  items = $derived.by((): Found[] => {
    track(store.rev);
    if (!this.at) return [];
    const here = view.current?.id;
    return searchEntries(store.model, this.at.query, {
      ...(here ? { here } : {}),
      hidden: view.hidden,
    });
  });
}

export const linkPick = new LinkPick();

/** `[[` and the words after it, before the cursor on its line (no `]` among them). */
function openAt(v: EditorView): { from: number; to: number; query: string } | null {
  const head = v.state.selection.main.head;
  const line = v.state.doc.lineAt(head);
  const before = line.text.slice(0, head - line.from);
  const m = /\[\[([^\]\n]*)$/.exec(before);
  return m ? { from: line.from + m.index, to: head, query: m[1] ?? "" } : null;
}

/** The cursor moved in `v`: open, follow or close the picker. */
export function watchLink(v: EditorView): void {
  const at = openAt(v);
  if (!at) {
    if (linkPick.editor === v) {
      linkPick.at = null;
      linkPick.editor = null;
    }
    return;
  }
  if (linkPick.editor !== v || linkPick.at?.query !== at.query) linkPick.sel = 0;
  linkPick.editor = v;
  linkPick.at = at;
}

/** Take the chosen one: `[[words` becomes a reference to it. */
export function takeLink(found: Found | undefined = linkPick.items[linkPick.sel]): boolean {
  const v = linkPick.editor;
  const at = linkPick.at;
  if (!v || !at || !found) return false;
  const text = refTo(found.entry.id);
  used("ref.insert", "[[");
  v.dispatch({ changes: { from: at.from, to: at.to, insert: text }, selection: { anchor: at.from + text.length } });
  linkPick.at = null;
  v.focus();
  return true;
}

/** Keys while it's open in `v`: choose, take, close. True if it took the key. */
export function linkKey(e: KeyboardEvent, v: EditorView): boolean {
  if (linkPick.editor !== v || !linkPick.at) return false;
  const step = listStep(e);
  const n = linkPick.items.length;
  if (step && n) {
    linkPick.sel = (linkPick.sel + step + n) % n;
    return true;
  }
  if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) return takeLink();
  if (e.key === "Escape") {
    linkPick.at = null;
    return true;
  }
  return false;
}
