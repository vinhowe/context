// Cohering: what the day's coherence cards say (docs/cohere.md). A morning's deck deals coherence
// entries as cards; each one kept is cohered for that day, a fact of its own (`cohere`, events.ts),
// not on the day's plan and never marked. Per entry and day, the latest stands; `off` takes it back.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

export class Coheres {
  /** Per day, the entries cohered then, in the order first cohered. */
  private readonly byDay = new Map<string, Set<Id>>();

  /** Is it cohered that day? */
  has(day: string, entry: Id): boolean {
    return this.byDay.get(day)?.has(entry) ?? false;
  }

  /** Those cohered that day, in the order first cohered (in view or not). */
  on(day: string): Id[] {
    return [...(this.byDay.get(day) ?? [])];
  }

  cohere({ data }: Envelope<"cohere">): void {
    const day = this.byDay.get(data.day) ?? new Set<Id>();
    if (data.off) day.delete(data.entry);
    else day.add(data.entry);
    this.byDay.set(data.day, day);
  }
}

/** The model's applier (only for entries it knows). */
export const COHERE_APPLY: { cohere: (m: Model, ev: Envelope<"cohere">) => void } = {
  cohere: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.coheres.cohere(ev);
  },
};

/** The entries cohered that day that are still in view, in the order first cohered. */
export function coheredOn(m: Model, day: string): Id[] {
  return m.coheres.on(day).filter((id) => {
    const e = m.get(id);
    return e !== undefined && !e.deleted;
  });
}

/** The entry's text as the card shows it: plain words, its markdown marks and pictures taken out,
 *  a link as its words, [[ID]] left as typed. As the phone sets them. */
export function plainWords(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/(?<!\[)\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_](?=\S)|(?<=\S)[*_](?=[\s).,;:!?]|$)/gm, "$1")
    .trim();
}
