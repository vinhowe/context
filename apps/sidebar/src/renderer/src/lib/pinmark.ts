// How a row says its entry is pinned (PinMark.svelte): pinned in the thread it's shown under (with
// none, at the top: overall), until when in words, and whether it's due.
import type { Id, Model } from "$shared/model";
import { isDue, pinOf } from "$shared/pins";
import { dayName } from "$shared/when";

export function pinnedHere(
  m: Model,
  entry: Id,
  context: Id | null,
  today: string,
): { due: boolean; title: string } | null {
  const p = pinOf(m, entry, context);
  if (!p) return null;
  const due = isDue(p, today);
  const until = p.until === null ? "always" : `${due ? "due" : "until"} ${dayName(p.until, today)}`;
  return { due, title: `Pinned ${context ? "here" : "overall"}, ${until}` };
}
