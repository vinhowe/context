// What a pane shows while another has the keyboard (panes.svelte.ts): its name, its notes, and its
// rows, as words. Moving into it shows it whole, live.
import { bufferName, bufferOf, queueOf, type Span } from "$shared/buffers";
import { doneOn } from "$shared/daythreads";
import { bodyOf, titleOf, type Entry, type Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import type { Target } from "./panes.svelte";

interface PreviewRow {
  id: string;
  text: string;
  done: boolean;
}
export interface Preview {
  title: string;
  notes: string;
  rows: PreviewRow[];
}

const rowOf = (e: Entry, done = false): PreviewRow => ({ id: e.id, text: titleOf(e), done });
const live = (e: Entry | undefined): e is Entry => !!e && !e.deleted;

/** The day's, the week's or the month's thread of a day: its name, notes and lines (done that day). */
function spanOf(m: Model, span: Span, day: string): Preview {
  const buffer = bufferOf(m, span, day);
  const rows = queueOf(m, span, day).map((e) => rowOf(e, span === "day" && doneOn(m, e.id, day)));
  return { title: buffer?.text ?? bufferName(span, day), notes: buffer ? bodyOf(buffer) : "", rows };
}

export function previewOf(m: Model, target: Target, today: string, hidden: ReadonlySet<string>): Preview {
  if (!("thread" in target)) return spanOf(m, target.span, target.day ?? today);
  const t = m.get(target.thread);
  if (!live(t)) return { title: "Gone", notes: "", rows: [] };
  const rows = inThreadOrder(m, t.id, m.members(t.id)).filter((e) => !hidden.has(e.id) && !e.deleted);
  return {
    title: titleOf(t),
    notes: hidden.has(t.id) ? "" : bodyOf(t),
    rows: rows.map((e) => rowOf(e, e.crossed === true)),
  };
}
