// References to entries ($shared/refs.ts), as they're shown: a chip with the entry's title now,
// struck through when it's crossed off, done or let go. Text with a reference to no entry (or a
// deleted one) shows as written. A click on a chip goes to the entry (rowclick.ts, goto.ts).
import { refsIn } from "$shared/refs";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { compactTrailLabel, formatQualifiedTitle, qualifiedParts } from "./outlinepath";

/** How a reference shows its entry: its full title, structured ancestor trail + leaf, and status. */
export interface RefLook {
  /** Full unelided path (`a / b / leaf`) for tooltips and accessibility. */
  title: string;
  /** Ancestor segment labels (empty for top-level or private-masked entries). */
  trail: readonly string[];
  /** Leaf display label (actual target entry name). */
  leaf: string;
  done: boolean;
  /** Its title is a name said, so drawn in sans (namefont.ts); else its first line, prose. */
  named: boolean;
  /** True when the target is masked behind its generic `Thread N` label. */
  private?: boolean;
}

/** A chip's classes, for how it looks. */
export const chipClass = (look: RefLook | undefined): string =>
  `ref-chip${look && look.trail.length > 0 ? " path-elide" : ""}${look?.done ? " ref-done" : ""}${look?.named ? " ref-name" : ""}${look?.private ? " ref-private" : ""}`;

/** Explicit empty privacy mask for call sites that intentionally render unmasked titles (e.g.
 *  exact-name matches or active inline peeks). Requiring `hidden` on ref/title helpers lets
 *  TypeScript reject call sites that accidentally omit the privacy mask. */
export const UNMASKED: ReadonlySet<Id> = new Set();

export function refLook(
  m: Model,
  entry: string,
  context: Id | null | undefined,
  hidden: ReadonlySet<Id>,
): RefLook | undefined {
  const e = m.get(entry);
  if (!e || e.deleted) return undefined;
  if (hidden.has(e.id)) {
    const label = m.privacy.genericLabel(m, e.id);
    return {
      title: label,
      trail: [],
      leaf: label,
      done: false,
      named: true,
      private: true,
    };
  }
  const parts = qualifiedParts(m, e, context);
  const { trail, leaf } = parts;
  const title = formatQualifiedTitle(parts);
  return {
    title,
    trail,
    leaf,
    done: e.crossed === true || e.state === "resolved",
    named: !!e.title || trail.length > 0,
  };
}

const escape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** Does the text refer to an entry (so it's drawn again when the log changes)? */
export const hasRefs = (text: string): boolean => text.includes("[[") && refsIn(text).length > 0;

/** Populate a chip element's children (plain text when top-level; collapsed trail + leaf-protected span when nested). */
export function populateRefChipDom(el: HTMLElement, look: RefLook): void {
  const trailText = compactTrailLabel(look.trail);
  if (!trailText) {
    el.textContent = look.leaf;
    return;
  }
  el.title = look.title;
  const trailEl = document.createElement("span");
  trailEl.className = "path-trail";
  const trailTextEl = document.createElement("span");
  trailTextEl.className = "path-trail-text";
  trailTextEl.textContent = trailText;
  const sepEl = document.createElement("span");
  sepEl.className = "path-sep";
  sepEl.setAttribute("aria-hidden", "true");
  sepEl.textContent = " / ";
  trailEl.append(trailTextEl, sepEl);
  const leafEl = document.createElement("span");
  leafEl.className = "path-leaf";
  leafEl.textContent = look.leaf;
  el.append(trailEl, leafEl);
}

/** The text with each reference to an entry as its chip (HTML, before markdown renders it). */
export function withRefs(m: Model, text: string, context: Id | null | undefined, hidden: ReadonlySet<Id>): string {
  let out = "";
  let at = 0;
  for (const r of refsIn(text)) {
    const look = refLook(m, r.entry, context, hidden);
    if (!look) {
      out += text.slice(at, r.to);
    } else {
      const trailText = compactTrailLabel(look.trail);
      if (!trailText) {
        out += `${text.slice(at, r.from)}<span data-ref="${escape(r.entry)}" class="${chipClass(look)}">${escape(look.leaf)}</span>`;
      } else {
        const trailHtml = `<span class="path-trail"><span class="path-trail-text">${escape(trailText)}</span><span class="path-sep" aria-hidden="true"> / </span></span>`;
        const leafHtml = `<span class="path-leaf">${escape(look.leaf)}</span>`;
        out += `${text.slice(at, r.from)}<span data-ref="${escape(r.entry)}" class="${chipClass(look)}" title="${escape(look.title)}">${trailHtml}${leafHtml}</span>`;
      }
    }
    at = r.to;
  }
  return out + text.slice(at);
}

/** Plain-text title with any `[[ID]]` entry references resolved to their current titles (cycle-safe). */
export function plainTitleOf(m: Model, entry: Entry | undefined, hidden: ReadonlySet<Id>, seen?: Set<Id>): string {
  if (entry && hidden.has(entry.id)) return m.privacy.genericLabel(m, entry.id);
  const raw = titleOf(entry);
  if (!entry || !hasRefs(raw)) return raw;
  const visited = seen ?? new Set<Id>([entry.id]);
  let out = "";
  let at = 0;
  for (const r of refsIn(raw)) {
    const target = !visited.has(r.entry) ? m.get(r.entry) : undefined;
    let replacement: string | null = null;
    if (target && !target.deleted) {
      visited.add(target.id);
      replacement = hidden.has(target.id)
        ? m.privacy.genericLabel(m, target.id)
        : plainTitleOf(m, target, hidden, visited);
    }
    out += raw.slice(at, r.from) + (replacement ?? raw.slice(r.from, r.to));
    at = r.to;
  }
  return out + raw.slice(at);
}
