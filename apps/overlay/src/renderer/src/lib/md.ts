import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ gfm: true, breaks: true });

/** Render agent markdown to sanitized HTML for {@html}. */
export function renderMarkdown(text: string): string {
  const html = marked.parse(text ?? "", { async: false });
  return DOMPurify.sanitize(html);
}

// Tailwind arbitrary variants to style the rendered markdown children — no plugin,
// no stylesheet, matches the compact transcript aesthetic.
export const proseClass =
  "[&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 " +
  "[&_li]:my-0.5 [&_strong]:font-semibold [&_em]:italic [&_a]:underline [&_a]:text-sky-300 " +
  "[&_code]:rounded [&_code]:bg-white/10 [&_code]:px-1 [&_code]:py-px [&_h1]:font-semibold [&_h2]:font-semibold " +
  "[&_h3]:font-semibold [&_h1]:mt-2 [&_h2]:mt-2 [&_h3]:mt-2 [&_blockquote]:border-l-2 [&_blockquote]:border-white/20 " +
  "[&_blockquote]:pl-2 [&_blockquote]:text-neutral-400 [&_pre]:my-1 [&_pre]:overflow-x-auto [&_hr]:my-2 [&_hr]:border-white/10 " +
  "[&_*:first-child]:mt-0 [&_*:last-child]:mb-0";
