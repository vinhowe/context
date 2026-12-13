// What main tells the window (right ⌘ twice, the ⌥Tab cycle, giving the keyboard back, window status,
// captures), and the DOM focus main relies on. Connected once, when the app mounts.
import { sidebar } from "$lib/ipc";
import { openedAt, poppedOut } from "./popout";
import { tick } from "svelte";
import { titleOf } from "$shared/model";
import * as act from "./actions";
import { keepEdit, leftOver } from "./drafts";
import type { CyclePhase, SummonTarget } from "$shared/ipc";
import type { Attachment, Id } from "$shared/model";
import { captured } from "./changes";
import { watchReminders } from "./remind";
import { hiddenByFilter, selectEntry } from "./selection.svelte";
import { openSwitcher } from "./pickers";
import { store } from "./store.svelte";
import { flash, focusComposer, focusRoot, ui } from "./ui.svelte";
import { startUsage } from "./tally";
import { flushUsage, used } from "./usage";
import { leave, switchTo, view } from "./view.svelte";
import { warmUp } from "./warm";
import { watchDrops } from "./drop";

/** The entry box, in insert mode, wherever you are (at Today, an entry in no thread): quick
 *  capture. */
function summonComposer(): void {
  if (ui.editing) ui.editor?.commit(); // an in-place edit saves before you move to the box
  focusComposer();
}

/** Right ⌘ twice: the sidebar takes the keyboard, where you left it: an edit still open, else the
 *  outline (o writes). */
function summonOutline(): void {
  if (ui.editing) ui.editor?.focus();
  else focusRoot();
}

/** A challenge's notification, clicked: Today, at its row, its answer line open. */
async function answerAt(entry: Id): Promise<void> {
  if (view.current) leave();
  await tick();
  selectEntry(entry);
  ui.answering = entry;
}

async function onSummon(t: SummonTarget): Promise<void> {
  await tick();
  if (t.kind === "composer") summonComposer();
  else if (t.kind === "outline") summonOutline();
  else await answerAt(t.entry);
  // The frame after the next has been drawn: what you see (for main's timing log).
  requestAnimationFrame(() => requestAnimationFrame(() => sidebar.summonDrawn()));
}

// ⌥Tab: main walks the stack while ⌥ is held, and releasing it commits.
function cycleStart(delta: number): void {
  const { stack } = view;
  if (!stack.length) return;
  // Start on the first thread in the stack that isn't the one on screen.
  const first = Math.max(
    0,
    stack.findIndex((t) => t.id !== view.current?.id),
  );
  ui.overlay = { kind: "cycle", index: delta > 0 ? first : stack.length - 1 };
}

function cycleStep(delta: number): void {
  const o = ui.overlay;
  const n = view.stack.length;
  if (o?.kind === "cycle" && n) ui.overlay = { kind: "cycle", index: (o.index + delta + n) % n };
}

function cycleCommit(): void {
  const o = ui.overlay;
  if (o?.kind !== "cycle") return;
  const target = view.stack[o.index];
  ui.overlay = null;
  used("cycle.switch");
  if (target) switchTo(target.id);
}

function onCycle(c: CyclePhase): void {
  if (c.phase === "start") cycleStart(c.delta);
  else if (c.phase === "step") cycleStep(c.delta);
  else if (c.phase === "commit") cycleCommit();
  else if (ui.overlay?.kind === "cycle") {
    used("cycle.cancel");
    ui.overlay = null;
  }
}

/** Leaving (⇧Esc, right ⌘ twice, :q): coming back should land in normal mode. Popups close, an open
 *  inline editor saves and closes, and the composer keeps its draft but gives up focus. */
function onYielding(): void {
  if (ui.overlay && ui.overlay.kind !== "cycle") ui.overlay = null;
  if (ui.editing) ui.editor?.commit();
  focusRoot();
  flushUsage();
}

/** The DOM knows when we really have the keyboard (including a click on the panel, which
 *  Electron's focus events miss), so it's the one source of truth, here and in main. */
function watchFocus(): () => void {
  const setFocus = (f: boolean) => {
    ui.windowFocused = f;
    sidebar.reportFocus(f);
  };
  const onFocus = () => setFocus(true);
  const onBlur = () => setFocus(false);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  sidebar.reportFocus(document.hasFocus());
  return () => {
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
  };
}

function onCaptured(attachment: Attachment): void {
  const entry = captured(attachment);
  selectEntry(entry);
  flash(hiddenByFilter(entry) ? "Captured, hidden by the filter" : "Captured", { toast: true, undo: true });
}

/** An edit in place that the app quit (or crashed) in the middle of: saved as it was written. */
function keepLeftOver(): void {
  const left = leftOver().edit;
  keepEdit(null);
  const e = left && store.model.get(left.id);
  if (!left || !e || e.text === left.text) return;
  void act.editText(e.id, left.text);
  flash(`Kept what you were writing in “${titleOf(e)}”`);
}

/** A window of its own (popout.ts): at its thread. The sidebar's chores on loading (what a crash
 *  left, reminders) are the sidebar's, done once. */
function onLoadedApart(): void {
  view.id = openedAt();
  focusRoot();
}

function onLoaded(apart: boolean, noAutoFocus: boolean, addCleanup: (fn: () => void) => void): void {
  if (poppedOut) return onLoadedApart();
  if (apart) {
    if (!noAutoFocus) focusRoot();
    return;
  }
  keepLeftOver();
  addCleanup(watchReminders());
  if (!store.model.entries.size) openSwitcher({ purpose: "go" });
  else focusRoot();
}

/** Wire the window to main; the returned function stops every listener, timer, and usage sender. */
export function connect(opts?: { apart?: boolean; noAutoFocus?: boolean }): () => void {
  const apart = Boolean(opts?.apart);
  const noAutoFocus = Boolean(opts?.noAutoFocus);
  let disposed = false;
  const cleanups: (() => void)[] = [];
  const addCleanup = (fn: () => void) => {
    if (disposed) fn();
    else cleanups.push(fn);
  };
  addCleanup(startUsage());
  addCleanup(sidebar.onWritingOpen((ids) => (ui.writing = ids)));
  if (!apart) {
    addCleanup(sidebar.onSummon((t) => void onSummon(t)));
    addCleanup(sidebar.onWarm(warmUp));
    addCleanup(sidebar.onInset((px) => (ui.inset = px)));
    addCleanup(watchDrops());
    addCleanup(sidebar.onCycle(onCycle));
    addCleanup(sidebar.onYielding(onYielding));
    addCleanup(watchFocus());
    addCleanup(sidebar.onStatus((s) => (ui.status = s)));
    addCleanup(sidebar.onCaptured(onCaptured));
    void sidebar.status().then((s) => {
      if (!disposed) ui.status = s;
    });
  }
  void store.init().then(() => {
    if (!disposed) onLoaded(apart, noAutoFocus, addCleanup);
  });
  addCleanup(startClock());
  return () => {
    disposed = true;
    for (const stop of cleanups.splice(0)) stop();
  };
}

const HALF_MINUTE = 30_000;

/** The clock the views read, on the minute and the half minute: so the minute it is (what's planned
 *  for it, a start from the phone said for it) is the one shown the moment it comes, not up to half
 *  a minute later. */
function startClock(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = (): void => {
    timer = setTimeout(
      () => {
        ui.now = Date.now();
        next();
      },
      HALF_MINUTE - (Date.now() % HALF_MINUTE) + 5,
    );
  };
  next();
  return () => {
    clearTimeout(timer);
  };
}
