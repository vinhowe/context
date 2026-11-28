import { extractMathPlaceholders, restoreMathPlaceholders } from "@context/editor";
import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({ gfm: true, breaks: true });

/** DOMPurify's own allowed addresses, and the asset store's (pictures in text: imagerefs.ts). */
const URI = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|asset):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

/** A picture's reference (`asset:<name>`) as the app serves it (`asset://<name>`). */
const served = (text: string): string => text.replace(/\]\(asset:(?!\/\/)/g, "](asset://");

/** Texts already rendered, newest last: a long log shows only the rows in view, so the same
 *  entries are rendered again and again as you move about. */
const done = new Map<string, string>();
const KEPT = 3000;

export function renderMarkdown(text: string): string {
  let html = done.get(text);
  if (html === undefined) {
    const { text: withoutMath, tokens } = extractMathPlaceholders(served(text));
    const parsed = restoreMathPlaceholders(marked.parse(withoutMath, { async: false }), tokens);
    html = DOMPurify.isSupported ? DOMPurify.sanitize(parsed, { ALLOWED_URI_REGEXP: URI }) : parsed;
    if (done.size >= KEPT) done.delete(done.keys().next().value ?? "");
  } else done.delete(text);
  done.set(text, html);
  return html;
}
