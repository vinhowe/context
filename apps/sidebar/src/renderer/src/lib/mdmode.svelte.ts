// How text is edited: live preview (markdown styled as an entry shows it, its markup hidden away
// from the cursor; mdlive.ts) or plain (the text as typed, no styling: code-like editing). `:plain`
// switches, in the : line or while editing, every editor at once. A way of seeing on this device,
// not a fact about anything, so it's kept here (localStorage), never in the log; the mode line
// says "plain" while it's on and you're writing.
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { Compartment, Prec, type Extension } from "@codemirror/state";
import { keymap, ViewPlugin, type EditorView } from "@codemirror/view";
import { indentItem, outdentItem } from "./listindent";
import { Vim } from "@replit/codemirror-vim";
import { livePreview } from "./mdlive";
import { highlight, theme } from "./mdstyle";
import { flash } from "./ui.svelte";
import { used } from "./usage";

const KEY = "sidebar.plain";

function load(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export const editing = $state({ plain: load() });

const mode = new Compartment();
const views: EditorView[] = [];

/** ↵ in a list carries it on (the next bullet or number), and ⇥ / ⇧⇥ move an item in and out
 *  (listindent.ts), as in Obsidian. */
const lists = Prec.high(
  keymap.of([
    { key: "Enter", run: insertNewlineContinueMarkup },
    { key: "Tab", run: indentItem },
    { key: "Shift-Tab", run: outdentItem },
  ]),
);

const live: Extension = [
  markdown({ base: markdownLanguage, completeHTMLTags: false, addKeymap: false }),
  syntaxHighlighting(highlight),
  livePreview,
  lists,
  theme,
];

const of = (plain: boolean): Extension => (plain ? [] : live);

/** Each editor that has a mode, so switching reaches the ones open now. */
const registered = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      views.push(view);
    }
    destroy(): void {
      views.splice(views.indexOf(this.view), 1);
    }
  },
);

/** :plain: plain editing on this device, or (again) live preview. */
export function togglePlain(): void {
  editing.plain = !editing.plain;
  try {
    localStorage.setItem(KEY, editing.plain ? "1" : "0");
  } catch {
    /* for this session only */
  }
  for (const v of views) v.dispatch({ effects: mode.reconfigure(of(editing.plain)) });
  flash(
    editing.plain
      ? "Plain editing: markdown as typed ([[:plain]] again for live preview)"
      : "Live preview: markup shows only on the line being edited",
  );
}

let exReady = false;

/** An editor's markdown, as the mode is now (and following it). */
export function markdownEditing(): Extension {
  if (!exReady) {
    exReady = true;
    Vim.defineEx("plain", "plain", () => {
      used("edit.plain", ":plain");
      togglePlain();
    });
  }
  return [mode.of(of(editing.plain)), registered];
}
