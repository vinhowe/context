// Entry metadata & status commands: pins (P, :pin, :unpin, gp, enterPin), deadlines (:due, :lead, L),
// challenge predictions (:predict), and reopening threads (:open).
import { tick } from "svelte";
import { DEFAULT_LEAD, dueOf } from "$shared/due";
import { leadOf, parseDue } from "$shared/dueline";
import type { EventData } from "$shared/events";
import { isThread, titleOf, type Id } from "$shared/model";
import { pinOf } from "$shared/pins";
import { addDays } from "$shared/plan";
import { dayName, parseTerm, termLine } from "$shared/when";
import * as act from "./actions";
import { perform } from "./history";
import { isRow, type Row } from "./outline";
import * as pinning from "./pinning";
import { pinnedWords } from "./pinview";
import { keepSelected, outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";
import { used } from "./usage";
import { leave, switchTo, view } from "./view.svelte";

interface PinTarget {
  entry: Id;
  thread: Id | null;
}

type OpenedPin = { entry?: Id; thread?: Id | null } | undefined;

const selectedPin = (): PinTarget | undefined =>
  outline.selRow ? { entry: outline.selRow.entry.id, thread: outline.selRow.context } : undefined;

const pinTargetOf = (opened: OpenedPin): PinTarget | undefined =>
  opened?.entry && opened.thread !== undefined ? { entry: opened.entry, thread: opened.thread } : selectedPin();

/** P: open the command line on `pin` with the current or default term. */
export function startPin(): void {
  const t = selectedPin();
  if (!t) return;
  const p = pinOf(store.model, t.entry, t.thread);
  ui.overlay = { kind: "command", text: `pin ${termLine(p?.until, view.today)}`, ...t };
}

/** :pin [term]: pin, renew, or change the term in the current thread or overall. */
export async function pinCommand(arg: string, opened?: OpenedPin): Promise<void> {
  const term = parseTerm(arg, view.today);
  const t = pinTargetOf(opened);
  if ("error" in term) flash(term.error, "warn");
  else if (t) {
    const renewing = !!pinOf(store.model, t.entry, t.thread);
    await keepSelected(() => pinning.pin(t.entry, t.thread, term.until));
    flash(pinnedWords(term.until, renewing, view.today));
  }
}

/** :pin [term] while editing an entry in place: save text and pin in one atomic undo. */
export function pinEditing(term: string, text: string): boolean {
  const editing = ui.editing;
  const row = editing?.kind === "entry" ? outline.rows.filter(isRow).find((r) => r.key === editing.key) : undefined;
  const parsed = parseTerm(term, view.today);
  if ("error" in parsed) flash(parsed.error, "warn");
  else if (row) {
    const { entry, context: thread } = row;
    const renewing = !!pinOf(store.model, entry.id, thread);
    ui.editing = null;
    focusRoot();
    used("pin.pin", ":pin");
    const saved = text === entry.text ? null : text;
    void keepSelected(() => pinning.editAndPin(entry.id, thread, saved, parsed.until)).then(() => {
      flash(pinnedWords(parsed.until, renewing, view.today));
    });
    return true;
  }
  return false;
}

/** :unpin, and dd on a pin's own row. */
export async function unpinCommand(opened?: OpenedPin): Promise<void> {
  const t = pinTargetOf(opened);
  if (!t) return;
  if (!pinOf(store.model, t.entry, t.thread)) flash(t.thread ? "Not pinned here" : "Not pinned overall", "warn");
  else {
    await keepSelected(() => pinning.unpin(t.entry, t.thread));
    flash("Unpinned", { toast: true, undo: true });
  }
}

/** gp, or a click in the pinned strip: cycle through pinned entries in the log. */
export function jumpToPin(entry?: Id): void {
  const pins = view.strip.map((p) => p.entry);
  const at = pins.indexOf(outline.selRow?.entry.id ?? "");
  const target = entry ?? pins[(at + 1) % pins.length];
  if (!target) flash("Nothing pinned here", "warn");
  else if (!outline.rows.some((r) => isRow(r) && r.depth === 0 && r.entry.id === target)) {
    flash(outline.applied ? "Hidden by the filter, / to change it" : "Not in view here", "warn");
  } else {
    selectEntry(target);
    focusRoot();
  }
}

/** ↵ on a pin's row in the pins view: open its thread (or Today for overall non-thread pins). */
export function enterPin(r: Row | undefined): boolean {
  if (!view.pins || r?.depth !== 0) return false;
  if (r.context) {
    const thread = r.context;
    void (async () => {
      switchTo(thread);
      await tick();
      selectEntry(r.entry.id);
    })();
  } else if (!r.thread) {
    void (async () => {
      view.pins = false;
      if (view.current || view.looking) leave();
      await tick();
      selectEntry(r.entry.id);
    })();
  } else {
    return false;
  }
  return true;
}

const dueTarget = (opened?: Id): Id | undefined => opened ?? view.current?.id ?? outline.selected?.id;

function dueSaying(entry: Id): string {
  const m = store.model;
  const d = dueOf(m, entry);
  if (!d) return "not due any more";
  const start = m.plans.waiting.get(entry) ?? addDays(d.day, -(d.lead ?? DEFAULT_LEAD));
  const from = start <= view.today ? "time to start" : `starting ${dayName(start, view.today)}`;
  return `due ${dayName(d.day, view.today)}, ${from}`;
}

async function applyDue(entry: Id, data: EventData["due"]): Promise<void> {
  await keepSelected(() => perform("due", [{ type: "due", data }]));
  flash(`${titleOf(store.model.get(entry))}: ${dueSaying(entry)}, u to undo`);
}

export async function dueCommand(arg: string, opened?: Id): Promise<void> {
  const due = parseDue(arg, view.today);
  if ("error" in due) {
    flash(due.error, "warn");
    return;
  }
  const entry = dueTarget(opened);
  if (!entry) {
    flash("Nothing to say it of: a row, or the thread you're in", "warn");
    return;
  }
  const before = store.model.dues.get(entry)?.lead;
  const lead = "lead" in due ? due.lead : due.day === null ? undefined : before;
  await applyDue(entry, { entry, day: due.day, ...(lead === undefined ? {} : { lead }) });
}

export async function leadCommand(arg: string, opened?: Id): Promise<void> {
  const lead = leadOf(arg.trim());
  if (lead === undefined) {
    flash("How long before it's due would you start? 5d, 1w", "warn");
    return;
  }
  const entry = dueTarget(opened);
  const d = entry ? dueOf(store.model, entry) : undefined;
  if (!entry || !d) {
    flash("Only something due has a lead: :due fri says when", "warn");
    return;
  }
  await applyDue(entry, { entry, day: d.day, lead });
}

/** L: open `:lead` prefilled with the current lead time. */
export function startLead(): void {
  const id = dueTarget();
  const lead = id ? dueOf(store.model, id)?.lead : undefined;
  if (id) ui.overlay = { kind: "command", text: `lead ${String(lead ?? DEFAULT_LEAD)}d`, entry: id };
}

/** :predict on the selected row (or the thread on screen): set or clear a challenge prediction. */
export async function predictCommand(words: string, opened?: Id): Promise<void> {
  const entry = opened ?? outline.selected?.id ?? view.current?.id;
  if (!entry) {
    flash("Nothing to predict about", "warn");
    return;
  }
  const said = words.trim();
  await perform("predict", [{ type: "predict", data: { entry, words: said } }]);
  const title = titleOf(store.model.get(entry));
  flash(said ? `${title}: a challenge, u to undo` : `${title}: no prediction, u to undo`);
}

/** :open: reopen the selected thread row or the current thread. */
export async function openCommand(): Promise<void> {
  const r = outline.selected;
  const t = r && isThread(r) ? r : view.current;
  if (!t) return;
  await act.reopen(t.id);
  flash(`${titleOf(t)} is open`);
}
