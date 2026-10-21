// The threads a Claude Code session with none is offered, to choose by number: Recent, as the
// threads view has it (recency.ts, held.ts), less private threads; two of one name told apart as
// names.ts tells them. Titles and words only, as everything the gateway answers.
import { activityOf, recentOf } from "../renderer/src/lib/recency";
import { heldOf } from "../renderer/src/lib/held";
import { titleOf, type Id, type Model } from "../shared/model";
import { nameContext, nameKey, sharedNames } from "../shared/names";
import { dayOf } from "../shared/plan";

const MOST = 9;

export interface Offered {
  thread: Id;
  title: string;
  /** What tells it from another of its name, if one is offered too. */
  says?: string;
}

export function offered(m: Model, now: number): Offered[] {
  const today = dayOf(now);
  const activity = activityOf(m, today);
  const hidden = m.privacy.scope(m);
  const threads = m.threads().filter((t) => activity.has(t.id) && !hidden.has(t.id));
  const held = heldOf(m, today, [...activity.keys()]);
  const list = recentOf(threads, { activity, held }, now, MOST);
  const twice = sharedNames(list);
  return list.map((t) => {
    const title = titleOf(t);
    return twice.has(nameKey(title)) ? { thread: t.id, title, says: nameContext(m, t, now) } : { thread: t.id, title };
  });
}
