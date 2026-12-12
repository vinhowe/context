// Pins on screen: Today's Pins due, the pins view's groups (g') and how a pin reads in words. What's
// pinned where, and what's due, is in $shared/pins; this is only where each one shows and what it
// says.
import { stanceOf, type Id, type Model, type Stance } from "$shared/model";
import { isDue, pinsAll, pinsDue, type Pin } from "$shared/pins";
import { dayName } from "$shared/when";
import type { PinGroup, Section, TopSection } from "./outline";
import type { Detail } from "./plantext";

/** Pins as a section's rows: each entry, as filed in the thread it's pinned in. */
function pinSection(m: Model, section: Section, pins: Pin[]): TopSection {
  const shown = pins.filter((p) => m.get(p.entry));
  return {
    section,
    entries: shown.flatMap((p) => m.get(p.entry) ?? []),
    threads: shown.map((p) => p.thread),
  };
}

/** A finished or let-go thread's pins don't ask. */
const finished = (m: Model, p: Pin): boolean => p.thread !== null && m.get(p.thread)?.state === "resolved";

const BY_STANCE: Record<Stance, PinGroup> = { 5: "stance5", 4: "stance4", 3: "stance3", 2: "stance2", 1: "stance1" };
const STANCE_GROUPS: PinGroup[] = ["stance5", "stance4", "stance3", "stance2", "stance1", "nostance"];

/** The group for a pin that isn't due: overall, or its stance as filed in its thread, or none. */
function groupOf(m: Model, p: Pin): PinGroup {
  if (p.thread === null) return "overall";
  const e = m.get(p.entry);
  const s = e && stanceOf(e);
  return s ? BY_STANCE[s] : "nostance";
}

/** The pins view: the due ones (longest due first), then the overall ones, then the rest by
 *  stance in their thread, 5 to 1, then no stance, and last the pins of finished threads; newest
 *  first within each. Read together, the stances say how you stand toward what you've held up. */
export function pinGroups(m: Model, today: string): TopSection[] {
  const all = pinsAll(m);
  const held = all.filter((p) => !finished(m, p) && !isDue(p, today));
  return [
    pinSection(m, "due", pinsDue(m, today)),
    pinSection(
      m,
      "overall",
      held.filter((p) => p.thread === null),
    ),
    ...STANCE_GROUPS.map((g) =>
      pinSection(
        m,
        g,
        held.filter((p) => groupOf(m, p) === g),
      ),
    ),
    pinSection(
      m,
      "finished",
      all.filter((p) => finished(m, p)),
    ),
  ];
}

/** The pinned strip at the top of a thread (or, at Today, `thread` null: the overall pins): its
 *  pins, due ones first (longest due first), then newest first. */
export function stripPins(m: Model, thread: Id | null, today: string, hidden: ReadonlySet<Id>): Pin[] {
  const here = pinsAll(m).filter((p) => p.thread === thread && !hidden.has(p.entry));
  const due = here.filter((p) => isDue(p, today)).sort((a, b) => ((a.until ?? "") < (b.until ?? "") ? -1 : 1));
  return [...due, ...here.filter((p) => !isDue(p, today))];
}

/** The pins view's header: "7 pins, 2 due" (nothing pinned: nothing to say). */
export function pinCount(groups: TopSection[]): string {
  const n = groups.reduce((sum, g) => sum + g.entries.length, 0);
  const due = groups.find((g) => g.section === "due")?.entries.length ?? 0;
  if (!n) return "";
  return `${String(n)} pin${n === 1 ? "" : "s"}${due ? `, ${String(due)} due` : ""}`;
}

/** A pin's term, at the right of its row: due (amber while it asks), until a day, or always. */
export function termOf(m: Model, p: Pin, today: string): Detail {
  if (p.until === null) return { text: "always" };
  const day = dayName(p.until, today);
  return isDue(p, today) ? { text: `due ${day}`, warn: !finished(m, p) } : { text: `until ${day}` };
}

/** :pin's flash: "Pinned until Oct 11", "Pin renewed until Oct 11", "Pinned, always", each with
 *  ", u to undo" like every other change. */
export function pinnedWords(until: string | null, renewing: boolean, today: string): string {
  const day = until === null ? "" : dayName(until, today);
  const what = until === null ? "Pinned, always" : renewing ? `Pin renewed until ${day}` : `Pinned until ${day}`;
  return `${what}, u to undo`;
}

/** The # picker's offer: "Pin here for 1w", "Pin here until Fri", "Pin here, always"; with no
 *  thread to write into, "Pin overall …". */
export function pinOffer(term: string, until: string | null, today: string, overall = false): string {
  const where = overall ? "Pin overall" : "Pin here";
  if (until === null) return `${where}, always`;
  return /^\d+[dw]$/.test(term) ? `${where} for ${term}` : `${where} until ${dayName(until, today)}`;
}
