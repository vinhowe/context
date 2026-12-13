// How text is edited: live preview (markdown styled as an entry shows it, its markup hidden away
// from the cursor; @context/editor) or plain (the text as typed, no styling: code-like editing).
// `:plain` switches, in the : line or while editing, every editor at once. A way of seeing on this
// device, not a fact about anything, so it's kept here (localStorage), never in the log; the mode
// line says "plain" while it's on and you're writing.
import { sidebar } from "$lib/ipc";
import { createMarkdownExtensions, markdownFormatKeymap } from "@context/editor";
import { Compartment, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { Vim } from "@replit/codemirror-vim";
import { renderMarkdown } from "./md";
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

function resolveImageUrl(address: string): string | undefined {
  if (/^asset:[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(address)) return `asset://${address.slice("asset:".length)}`;
  return /^https?:\/\//.test(address) ? address : undefined;
}

const live: Extension = createMarkdownExtensions({
  renderHtml: renderMarkdown,
  resolveImageUrl,
  fetchLinkIcon: (url) => sidebar.linkIcon(url),
  math: true,
});

const of = (plain: boolean): Extension => (plain ? [markdownFormatKeymap] : live);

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
