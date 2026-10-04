import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ gfm: true, breaks: true });

/** Texts already rendered, newest last: a long log shows only the rows in view, so the same
 *  entries are rendered again and again as you move about. */
const done = new Map<string, string>();
const KEPT = 3000;

export function renderMarkdown(text: string): string {
  let html = done.get(text);
  if (html === undefined) {
    html = DOMPurify.sanitize(marked.parse(text, { async: false }));
    if (done.size >= KEPT) done.delete(done.keys().next().value ?? "");
  } else done.delete(text);
  done.set(text, html);
  return html;
}
