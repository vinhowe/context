// A commitment's aim: an ordinary entry, filed in what's committed, saying what done means that
// day. The words typed after c's details decide which entry it is (see aimDrafts); editing the
// entry in place changes the aim the same way.
import type { Draft, Id, Model } from "./model";

/** A day's aim, in words ("" without one). */
export function aimText(m: Model, entry: Id, day: string): string {
  const aim = m.get(m.plans.item(day, entry)?.aim);
  return aim && !aim.deleted ? aim.text.trim() : "";
}

/** An aim this entry has had on any day, with exactly these words. */
function sameWords(m: Model, entry: Id, words: string): Id | undefined {
  for (const items of m.plans.days.values()) {
    const aim = m.get(items.get(entry)?.aim);
    if (aim && !aim.deleted && aim.text.trim() === words) return aim.id;
  }
  return undefined;
}

/** Days whose commitment points at this aim. */
const daysWith = (m: Model, aim: Id): number =>
  [...m.plans.days.values()].filter((items) => [...items.values()].some((i) => i.aim === aim)).length;

/** A commitment being made, and the aim's words typed for it. */
interface AimFor {
  entry: Id;
  day: string;
  words: string;
}

interface AimDrafts {
  aim?: Id;
  drafts: Draft[];
}

/** Committing with these aim words: the aim to point at, and what to append first.
 *  - No words: no aim (an entry that was one stays where it is, as a note).
 *  - Words this entry's aim has had before: that same entry (carried to a new day, it's still
 *    one aim).
 *  - Other words: the day's aim, edited, if no other day shares it; else a new entry. */
export function aimDrafts(m: Model, { entry, day, words }: AimFor, newId: () => Id): AimDrafts {
  const text = words.trim();
  if (!text) return { drafts: [] };
  const same = sameWords(m, entry, text);
  if (same) return { aim: same, drafts: [] };
  const current = m.get(m.plans.item(day, entry)?.aim);
  if (current && !current.deleted && daysWith(m, current.id) === 1)
    return { aim: current.id, drafts: [{ type: "edit", data: { entry: current.id, text } }] };
  const aim = newId();
  const drafts: Draft[] = [
    { type: "create", data: { entry: aim, text } },
    { type: "file", data: { entry: aim, thread: entry } },
  ];
  return { aim, drafts };
}
