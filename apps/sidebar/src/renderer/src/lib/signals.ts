// What main tells the window (right ⌘ twice, the ⌥Tab cycle, giving the keyboard back, window status,
// captures), and the DOM focus main relies on. Connected once, when the app mounts.
import { fileCommits } from "./filecommits";
import { openedAt, poppedOut } from "./popout";
import { timeTracking } from "$shared/timetracking";
import { tick } from "svelte";
import { titleOf } from "$shared/model";
import * as act from "./actions";
import { keepEdit, leftOver } from "./drafts";
import { unfileBreaks } from "./breaks";
import { watchTask } from "./taskfollow.svelte";
import { keyboard } from "./seen";
import type { CyclePhase, SummonTarget } from "$shared/ipc";
import type { Id } from "$shared/model";
import { recordCapture } from "./changes";
import { editCaption } from "./edit";
import { hiddenByFilter, selectEntry } from "./selection.svelte";
import { openSwitcher } from "./pickers";
import { store } from "./store.svelte";
import { flash, focusComposer, focusRoot, ui } from "./ui.svelte";
import { startUsage } from "./tally";
import { flushUsage, used } from "./usage";
import { leave, switchTo, view } from "./view.svelte";
import { warmUp } from "./warm";
import { onBoxAnswer, onPedal } from "./pedals";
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
  if (view.current) await leave();
  await tick();
  selectEntry(entry);
  ui.answering = entry;
}

async function onSummon(t: SummonTarget): Promise<void> {
  await tick();
  if (t.kind === "composer") summonComposer();
  else if (t.kind === "outline") summonOutline();
  else if (t.kind === "answer") await answerAt(t.entry);
  else await editCaption(t.entry);
  // The frame after the next has been drawn: what you see (for main's timing log).
  requestAnimationFrame(() => requestAnimationFrame(() => window.sidebar.summonDrawn()));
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
function watchFocus(): void {
  const setFocus = (f: boolean) => {
    ui.windowFocused = f;
    window.sidebar.reportFocus(f);
    void keyboard(f); // (a visit is seen only while the sidebar has the keyboard: seen.ts)
  };
  window.addEventListener("focus", () => setFocus(true));
  window.addEventListener("blur", () => setFocus(false));
  window.sidebar.reportFocus(document.hasFocus());
}

function onCaptured(entry: Id): void {
  recordCapture(entry);
  selectEntry(entry);
  flash(hiddenByFilter(entry) ? "Captured, hidden by the filter" : "Captured");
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
 *  left, commits to file, breaks) are the sidebar's, done once. */
function onLoadedApart(): void {
  view.id = openedAt();
  focusRoot();
}

function onLoaded(): void {
  if (poppedOut) return onLoadedApart();
  // (Time tracking is off for now, timetracking.ts: focus tracking too, if it was on.)
  if (!timeTracking() && store.model.tracking) void act.setTracking(false);
  keepLeftOver();
  fileCommits();
  void unfileBreaks();
  watchTask();
  if (!view.tracking) view.id = store.model.current?.id ?? null; // start where you last were
  if (!store.model.entries.size) openSwitcher({ purpose: "go" });
  else focusRoot();
}

/** Wire the window to main; the returned function stops the clock and usage's sending. */
export function connect(): () => void {
  const stopUsage = startUsage();
  window.sidebar.onSummon((t) => void onSummon(t));
  window.sidebar.onWarm(warmUp);
  window.sidebar.onWritingOpen((ids) => (ui.writing = ids));
  // (Main sends no pedals while time tracking is off, timetracking.ts.)
  window.sidebar.onPedal(onPedal);
  window.sidebar.onBoxAnswer((a) => void onBoxAnswer(a));
  window.sidebar.onInset((px) => (ui.inset = px));
  watchDrops();
  window.sidebar.onCycle(onCycle);
  window.sidebar.onYielding(onYielding);
  watchFocus();
  window.sidebar.onStatus((s) => (ui.status = s));
  window.sidebar.onCaptured(onCaptured);
  void window.sidebar.status().then((s) => (ui.status = s));
  void store.init().then(onLoaded);
  const stopClock = startClock();
  return () => {
    stopClock();
    stopUsage();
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
