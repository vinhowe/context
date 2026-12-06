// References to entries ($shared/refs.ts), as they're shown: a chip with the entry's title now,
// struck through when it's crossed off, done or let go. Text with a reference to no entry (or a
// deleted one) shows as written. A click on a chip goes to the entry (rowclick.ts, goto.ts).
import { refsIn } from "$shared/refs";
import { titleOf, type Id, type Model } from "$shared/model";
import { localParentOf } from "./outlinepath";

/** How a reference shows its entry: its title now, and whether it's finished with. */
export interface RefLook {
  title: string;
  done: boolean;
  /** Its title is a name said, so drawn in sans (namefont.ts); else its first line, prose. */
  named: boolean;
}

/** A chip's classes, for how it looks. */
export const chipClass = (look: RefLook | undefined): string =>
  `ref-chip${look?.done ? " ref-done" : ""}${look?.named ? " ref-name" : ""}`;

export function refLook(m: Model, entry: string, context?: Id | null): RefLook | undefined {
  const e = m.get(entry);
  if (!e || e.deleted) return undefined;
  const base = titleOf(e) || "(empty)";
  const parent = localParentOf(m, e);
  const title = parent && parent.id !== context && base.length <= 40 ? `${titleOf(parent)} / ${base}` : base;
  return { title, done: e.crossed === true || e.state === "resolved", named: !!e.title || !!parent };
}

const escape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** Does the text refer to an entry (so it's drawn again when the log changes)? */
export const hasRefs = (text: string): boolean => text.includes("[[") && refsIn(text).length > 0;

/** The text with each reference to an entry as its chip (HTML, before markdown renders it). */
export function withRefs(m: Model, text: string, context?: Id | null): string {
  let out = "";
  let at = 0;
  for (const r of refsIn(text)) {
    const look = refLook(m, r.entry, context);
    const chip = `<span data-ref="${escape(r.entry)}" class="${chipClass(look)}">`;
    out += text.slice(at, r.from) + (look ? `${chip}${escape(look.title)}</span>` : text.slice(r.from, r.to));
    at = r.to;
  }
  return out + text.slice(at);
}
