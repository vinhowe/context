// A thread's notes as they're shown (ThreadNotes.svelte, docs/outline.md): each link to an entry
// drawn as that entry's title now (whatever the words written in the link), struck through when
// it's crossed off, done or let go; a click follows it (goto.ts goToEntry).
import { linksIn } from "$shared/entrylinks";
import { titleOf, type Model } from "$shared/model";
import { renderMarkdown } from "./md";

const escape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** One link, as drawn. */
function drawn(m: Model, entry: string, words: string): string {
  const e = m.get(entry);
  if (!e || e.deleted) return `<span class="text-muted-foreground line-through">${escape(words)}</span>`;
  const done = e.crossed === true || e.state === "resolved";
  const tone = done ? "text-muted-foreground line-through" : "text-foreground";
  return `<a href="#" data-entry="${escape(entry)}" class="rounded-sm bg-muted px-1 no-underline ${tone}">${escape(titleOf(e))}</a>`;
}

/** The notes as HTML, their links drawn live. */
export function notesHtml(m: Model, text: string): string {
  let out = "";
  let at = 0;
  for (const l of linksIn(text)) {
    out += text.slice(at, l.from) + drawn(m, l.entry, l.words);
    at = l.to;
  }
  return renderMarkdown(out + text.slice(at));
}
