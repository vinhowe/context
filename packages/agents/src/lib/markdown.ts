import DOMPurify from "dompurify";
import { Marked } from "marked";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Web and mail links, and relative ones; any other scheme (`javascript:`, `data:`) stays text. */
const linkable = (href: string) => !/^\s*[a-z][a-z0-9+.-]*:/i.test(href) || /^\s*(https?|mailto):/i.test(href);

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link: ({ href, text }) =>
      linkable(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${text}</a>` : text,
  },
});

// A second layer, as the sidebar has (md.ts). DOMPurify drops target="_blank" unless kept.
const KEEP = { ADD_ATTR: ["target"] };

/**
 * Agent markdown to HTML. Raw HTML in the source is shown as text, never rendered, and the result
 * is sanitized: a `javascript:` link from an agent must never run, least of all in the desktop app.
 */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false });
  // Outside a browser (the tests) there's no DOM to sanitize with; the renderer above still holds.
  return DOMPurify.isSupported ? DOMPurify.sanitize(html, KEEP) : html;
}
