// What a pane shows while another has the keyboard (panes.svelte.ts): its name, its notes, and its
// rows, as words. Moving into it shows it whole, live.
import { bufferOf } from "$shared/buffers";
import { bodyOf, titleOf, type Entry, type Model } from "$shared/model";
import { planFor } from "$shared/plan";
import { inThreadOrder } from "$shared/threadorder";
import type { Target } from "./panes.svelte";
import { dayTitle } from "./plantext";
import { SECTION_NAMES } from "./sectionnames";
import { logOf } from "./today";

interface PreviewRow {
  id: string;
  text: string;
  done: boolean;
}
export interface Preview {
  title: string;
  /** What it's about (the day, for a part of one). */
  under?: string;
  notes: string;
  rows: PreviewRow[];
}

const rowOf = (e: Entry, done = false): PreviewRow => ({ id: e.id, text: titleOf(e), done });
const live = (e: Entry | undefined): e is Entry => !!e && !e.deleted;

/** A part of a day: its Plan (done or not), its week's or month's buffer, or its log. */
function partOf(m: Model, part: Exclude<Target, { thread: string }>["part"], day: string, today: string): Preview {
  const under = dayTitle(day, today);
  if (part === "log") return { title: SECTION_NAMES.log, under, notes: "", rows: logOf(m, day).map((e) => rowOf(e)) };
  const buffer = bufferOf(m, part, day);
  const notes = buffer ? bodyOf(buffer) : "";
  if (part === "day") {
    const rows = planFor(m, day).flatMap((i) => {
      const e = m.get(i.entry);
      return live(e) ? [rowOf(e, i.outcome === "done")] : [];
    });
    return { title: under, notes, rows };
  }
  const rows = buffer ? inThreadOrder(m, buffer.id, m.members(buffer.id)).map((e) => rowOf(e)) : [];
  return { title: SECTION_NAMES[part], under, notes, rows };
}

export function previewOf(m: Model, target: Target, today: string, hidden: ReadonlySet<string>): Preview {
  if (!("thread" in target)) return partOf(m, target.part, target.day ?? today, today);
  const t = m.get(target.thread);
  if (!live(t)) return { title: "Gone", notes: "", rows: [] };
  const rows = inThreadOrder(m, t.id, m.members(t.id)).filter((e) => !hidden.has(e.id) && !e.deleted);
  return {
    title: titleOf(t),
    notes: hidden.has(t.id) ? "" : bodyOf(t),
    rows: rows.map((e) => rowOf(e, e.crossed === true)),
  };
}
