// At glance (glance.ts): the section you're in (the selected line's; the day's before any), ↵ on
// its heading into that thread on its own, and the thread you're writing in or moving rows of.
import { bufferOf, type Span } from "$shared/buffers";
import type { Id } from "$shared/model";
import { spotOf } from "./glance";
import { isDaySection, type DaySection } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { goInto, view } from "./view.svelte";

/** The section the selection is in (the day's, with none). */
export function sectionHere(): DaySection {
  const s = outline.selLine?.section ?? null;
  return isDaySection(s) ? s : "today";
}

/** At glance, which thread you're in: its span and day (none anywhere else). */
export const glanceSpot = (): { span: Span; day: string } | undefined =>
  view.atGlance ? spotOf(sectionHere(), view.date) : undefined;

/** The thread on screen, or at glance the thread of the section you're in, if it's made. */
export function threadHere(): Id | undefined {
  const spot = glanceSpot();
  return spot ? bufferOf(store.model, spot.span, spot.day)?.id : view.current?.id;
}

/** ↵ on glance's heading: that thread on its own, as any thread (not made yet: by its name, and
 *  the first thing written makes it). */
export async function enterSection(s: DaySection): Promise<void> {
  const { span, day } = spotOf(s, view.date);
  const made = bufferOf(store.model, span, day);
  if (made) {
    await goInto(made.id);
    return;
  }
  view.glance = false;
  view.span = span;
  view.looking = day === view.today ? null : day;
}
