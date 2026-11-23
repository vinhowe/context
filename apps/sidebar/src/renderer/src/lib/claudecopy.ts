// The copy Claude wrote, drawn in Comic Relief (app.css font-claude) so it can be told apart and
// reviewed: the user asked, 2026-11-23. Wrap a string where it's written; whatever draws it asks.
const written = new Set<string>();

/** This copy is Claude's: returns it, remembered as such. */
export function claude(text: string): string {
  written.add(text);
  return text;
}

/** The class for copy that may be Claude's: font-claude if it is. */
export const claudeFont = (text: string | undefined): string => (text && written.has(text) ? "font-claude" : "");
