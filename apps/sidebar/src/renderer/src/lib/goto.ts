// gd: to where the selected entry lives, with it selected (and scrolled to) in that log. Inside an
// open fold, that's the thread it's shown under; at the top of Today (the plan, Also, Pins due),
// the thread it was first filed into (its "also in" chips name the rest); a loose entry lives in
// No thread, in the threads view. A filter's row lives in its filing's thread.
import { tick } from "svelte";
import type { Entry, Id, Model } from "$shared/model";
import { refsIn } from "$shared/refs";
import { otherParentsOf } from "./crossposts";
import { isGlance } from "./glance";
import { enterSection } from "./outline-commands";
import { isDaySection, isGroup, isRow, type GroupLine, type Row } from "./outline";
import { setOpen } from "./folding";
import { folds } from "./sections.svelte";
import { outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";
import { switchTo, leave, view } from "./view.svelte";

/** The thread an entry was first filed into, of those still in view. */
function firstThread(e: Entry): Id | undefined {
  return [...e.filings.values()]
    .filter((f) => store.model.entries.has(f.thread) && !store.model.get(f.thread)?.deleted)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0]?.thread;
}

/** Jump into a cross-post GroupLine's parent thread (1 parent: straight there on its first entry;
 *  2+: open the parent picker). */
export async function enterGroup(group: GroupLine): Promise<void> {
  if (group.private && !group.expanded) {
    setOpen(group.key, true);
    return;
  }
  const parents = group.parents.map((p) => store.model.get(p.id)).filter((e): e is Entry => !!e && e.deleted !== true);
  if (parents.length === 1 && parents[0]) {
    await into(parents[0].id, group.firstEntry);
  } else if (parents.length > 1) {
    ui.overlay = {
      kind: "switcher",
      purpose: "parent",
      entry: group.firstEntry,
      parents: parents.map((t) => t.id),
      back: "root",
    };
  }
}

/** ⌘.: zoom/focus into the selected bullet (leaf or parent), cross-post group, or glance heading
 *  as the new parent view. _ / ⌘, zooms back out. */
export async function zoomSelected(): Promise<void> {
  const line = outline.selLine;
  if (line && "heading" in line && isDaySection(line.heading)) {
    enterSection(line.heading);
    return;
  }
  if (isGroup(line)) return enterGroup(line);
  const r = outline.selRow;
  if (r) switchTo(r.entry.id);
}

const isShownInPlace = (r: Row, thread: Id | undefined): boolean =>
  !!thread && (thread === view.current?.id || (view.atGlance && isGlance(r.section)));

export async function goToSelected(): Promise<void> {
  const line = outline.selLine;
  if (isGroup(line)) return enterGroup(line);
  const r = outline.selRow;
  if (!r) return;
  const thread = r.context ?? firstThread(r.entry);
  if (isShownInPlace(r, thread)) switchTo(r.entry.id);
  else if (thread) await into(thread, r.entry.id);
  else if (r.thread) flash("A thread of its own, in no other: [[⌘.]] zooms in");
  else await toNoThread(r.entry.id);
}

/** A reference to it, followed (refchips.ts): in the thread you're in, selected there; else where
 *  it lives, as gd goes. */
export async function goToEntry(entry: Id): Promise<void> {
  const e = store.model.get(entry);
  if (!e || e.deleted) {
    flash("That entry's gone", "warn");
    return;
  }
  const here = view.current?.id;
  if (here && (e.filings.has(here) || e.id === here)) {
    selectEntry(entry);
    focusRoot();
    return;
  }
  const thread = firstThread(e);
  if (thread) await into(thread, entry);
  else if (e.members.size) switchTo(entry);
  else await toNoThread(entry);
}

export async function into(thread: Id, entry: Id): Promise<void> {
  switchTo(thread);
  const e = store.model.get(entry);
  if (e && !e.filings.has(thread) && store.model.backlinks.of(thread).includes(entry)) {
    folds.set("links", false);
    if (outline.shut.some((k) => k.startsWith("section:links/"))) {
      outline.shut = outline.shut.filter((k) => !k.startsWith("section:links/"));
    }
  }
  await tick();
  selectEntry(entry);
  focusRoot();
}

/** A loose entry: its row in No thread, in the threads view (with Today's filter on, it's the
 *  filter's row at Today, with no thread). */
async function toNoThread(entry: Id): Promise<void> {
  view.pins = false;
  if (view.current || view.looking) leave();
  if (!outline.applied) view.over = "threads";
  await tick();
  const loose = (x: Row): boolean => x.context === null && (x.section === "unfiled" || x.section === null);
  const row = outline.rows.filter(isRow).find((x) => x.depth === 0 && x.entry.id === entry && loose(x));
  if (row) outline.selectedKey = row.key;
  if (!row || outline.found) flash(row ? "In no thread" : "In no thread: it shows above, in the day");
  focusRoot();
}

/** _: up to a thread this one is in: the one you were in last (where you came from), or the
 *  only one; several, none been in: pick. None: Today. */
export function goUp(): void {
  if (!view.inThread) {
    flash("Already at Today");
    return;
  }
  const parents = view.parents.filter((p) => !store.model.get(p.id)?.deleted);
  const came = view.stack.find((t) => parents.some((p) => p.id === t.id));
  const to = came ?? (parents.length === 1 ? parents[0] : undefined);
  if (to) switchTo(to.id);
  else if (!parents.length) leave();
  else ui.overlay = { kind: "switcher", purpose: "up", back: "root" };
}

/** Live, non-deleted entries referenced via `[[ID]]` in `entry.text`, in order, deduplicated. */
export function linkedTargetsOf(model: Model, entry: Entry, exclude: Id | null): Entry[] {
  const seen = new Set<Id>([entry.id]);
  if (exclude) seen.add(exclude);
  const out: Entry[] = [];
  for (const ref of refsIn(entry.text)) {
    if (seen.has(ref.entry)) continue;
    const target = model.get(ref.entry);
    if (!target || target.deleted === true) continue;
    seen.add(ref.entry);
    out.push(target);
  }
  return out;
}

/** Jump to a single target thread (selecting `entry`) or open the Switcher when there are 2+. */
async function jumpToTargets(entry: Id, targets: readonly Entry[], emptyNotice: string): Promise<void> {
  if (targets.length === 0) {
    flash(emptyNotice);
  } else if (targets.length === 1 && targets[0]) {
    await into(targets[0].id, entry);
  } else {
    ui.overlay = {
      kind: "switcher",
      purpose: "parent",
      entry,
      parents: targets.map((t) => t.id),
      back: "root",
    };
  }
}

/** gr: follow a `#tag` / `[[ref]]` on the selected row, landing on this entry in the target
 *  (opening Linked from when it isn't filed there). 1 ref: straight there. 2+: pick in Switcher. */
export async function goToRef(): Promise<void> {
  const r = outline.selRow;
  if (!r) return;
  const exclude = r.context ?? view.current?.id ?? null;
  const refs = linkedTargetsOf(store.model, r.entry, exclude);
  const hasSelfOnly = !refs.length && exclude !== null && refsIn(r.entry.text).some((x) => x.entry === exclude);
  await jumpToTargets(r.entry.id, refs, hasSelfOnly ? "No other links on this row" : "No links on this row");
}

function backlinkOrigin(entry: Entry): Entry[] {
  const origin = firstThread(entry);
  if (!origin || origin === view.current?.id) return [];
  const e = store.model.get(origin);
  return e && !e.deleted ? [e] : [];
}

/** Other threads `row` belongs to or links to (filed parents first, then inline links, or its
 *  origin thread when viewing a backlink in Linked from with no other non-buffer parent). */
function otherTargetsOf(r: Row): Entry[] {
  const filed = otherParentsOf(store.model, r.entry, r.context);
  const seen = new Set(filed.map((t) => t.id));
  const exclude = r.context ?? view.current?.id ?? null;
  const linked = linkedTargetsOf(store.model, r.entry, exclude).filter((t) => !seen.has(t.id));
  const targets = [...filed, ...linked];
  return targets.length || r.section !== "links" ? targets : backlinkOrigin(r.entry);
}

/** gf: switch to another thread the selected entry is filed in or links to, keeping it selected
 *  (opening Linked from for a backlink). 1 target: jump straight there. 2+: pick in Switcher. */
export async function goToOtherParent(): Promise<void> {
  const line = outline.selLine;
  if (isGroup(line)) return enterGroup(line);
  const r = outline.selRow;
  if (!r) return;
  await jumpToTargets(r.entry.id, otherTargetsOf(r), "Not filed or linked anywhere else");
}
