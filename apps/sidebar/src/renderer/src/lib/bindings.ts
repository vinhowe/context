// The outline's normal & VISUAL modes: vim-style key sequences (keys.ts) and what they do.
// Editors and inputs handle their own keys; these only see keys meant for the outline.
// VISUAL mode (V) has its own explicit keymap: motions extend, `o` swaps cursor/anchor,
// repositioning batch ops (Tab/⇧Tab, >/<, J/K) keep VISUAL active, action batch ops run in
// one atomic undo and exit VISUAL, and single-row keys stay in VISUAL without mutating 1 row.
import { endRange, splitOff, swapRangeEnd, toggleRange } from "./threadof";
import { popOut } from "./popout";
import { foldSection, jumpSection } from "./sectionkeys";
import { writeSelected } from "./writewindow";
import {
  openAgentForSelected,
  openCanvas,
  openContext,
  openIssues,
  openOutliner,
  openVerify,
} from "./context-window.svelte";
import type { Feature } from "$shared/features";
import type { Stance } from "$shared/model";
import { capture, deleteSelected, openAsset, setSelectedStance, undoRedo, yank } from "./changes";
import { editRow, enterSelected } from "./edit";
import { openNew } from "./newrow";
import { indent, outdent } from "./nesting";
import { editNotes } from "./buffernotes";
import { clearFilter, startFilter, toggleFilter } from "./filters.svelte";
import { hasBlockingModal, isForeignTarget, keyToken } from "@context/ui/keys";
import { KeySeq, type Binding, type Bindings } from "./keys";
import type { Row } from "./outline";
import { visualStep } from "./range";
import { halfPage, move, moveTo, outline } from "./selection.svelte";
import { closeAll, closeFold, openAllVisible, openFold, toggleFold } from "./folding";
import { fileSelected, moveSelected, openIn, openSwitcher } from "./pickers";
import { moveToSpan } from "./spankeys";
import { closePane, glance, movePane, onlyPane, panes, previousPane, splitPane } from "./panes.svelte";
import { goToOtherParent, goToRef, goToSelected, goUp, zoomSelected } from "./goto";
import { jumpToPin, startPin } from "./pinkeys";
import { putOnToday, removeSelected, startDone, toggleDoneSelected } from "./daykeys";
import { moveInThread } from "./orderkeys";
import { compose } from "./compose.svelte";
import { startLead } from "./duekeys";
import { closeOverlay, escape, flash, focusComposer, setLayout, toggleHelp, ui } from "./ui.svelte";
import { used } from "./usage";
import {
  alternate,
  back,
  leave,
  shiftDay,
  toggleLog,
  togglePins,
  toggleThreads,
  toggleThreadSort,
} from "./view.svelte";

const on = (f: Feature, run: () => void): Binding => ({ f, run });

/** Batch operator that acts on `outline.selectedRoots` (1 row in NORMAL, minimal roots in VISUAL)
 *  and exits VISUAL mode cleanly after running. */
const batch = (f: Feature, run: (rows: readonly Row[]) => void | Promise<void>): Binding =>
  on(f, () => {
    const rows = outline.selectedRoots;
    endRange();
    void run(rows);
  });

/** Structural batch operator that keeps VISUAL selection active for repeated Tab/⇧Tab or J/K. */
const batchKeep = (f: Feature, run: (rows: readonly Row[]) => void | Promise<void>): Binding =>
  on(f, () => {
    void run(outline.selectedRoots);
  });

/** ': everything emotionally relevant, here and inside: any stance, or pinned. */
const RELEVANT = "#1-5 #pin";

const stanceKeys = Object.fromEntries(
  ([1, 2, 3, 4, 5] as const).map((n: Stance) => [String(n), batch("stance.set", (rows) => setSelectedStance(n, rows))]),
);

const MOTION_BINDINGS: Bindings = {
  j: on("move.line", () => move(1)),
  "<Down>": on("move.line", () => move(1)),
  k: on("move.line", () => move(-1)),
  "<Up>": on("move.line", () => move(-1)),
  gg: on("move.ends", () => moveTo(0)),
  G: on("move.ends", () => moveTo(outline.rows.length - 1)),
  "<C-d>": on("move.half-page", () => move(halfPage())),
  "<C-u>": on("move.half-page", () => move(-halfPage())),
  "}": on("move.section", () => {
    jumpSection(1);
  }),
  "{": on("move.section", () => {
    jumpSection(-1);
  }),
};

const SHARED_BATCH_ACTIONS: Bindings = {
  D: batch("row.delete", deleteSelected),
  f: batch("file.also", fileSelected),
  m: batch("file.move", moveSelected),
  S: batch("thread.split-off", splitOff),
  F: on("thread.in", openIn),
  ...stanceKeys,
  "0": batch("stance.clear", (rows) => setSelectedStance(null, rows)),
  c: batch("plan.commit", putOnToday),
  wd: batch("span.move", (rows) => moveToSpan("day", rows)),
  ww: batch("span.move", (rows) => moveToSpan("week", rows)),
  wm: batch("span.move", (rows) => moveToSpan("month", rows)),
  x: batch("plan.done", toggleDoneSelected),
  J: batchKeep("plan.move", (rows) => moveInThread(1, rows)),
  K: batchKeep("plan.move", (rows) => moveInThread(-1, rows)),
  "<Tab>": batchKeep("row.indent", indent),
  "<S-Tab>": batchKeep("row.indent", outdent),
};

const UNDO_BINDINGS: Bindings = {
  u: on("undo", () => {
    endRange();
    void undoRedo("undo");
  }),
  "<C-r>": on("redo", () => {
    endRange();
    void undoRedo("redo");
  }),
  "<D-z>": on("undo", () => {
    endRange();
    void undoRedo("undo");
  }),
  "<D-Z>": on("redo", () => {
    endRange();
    void undoRedo("redo");
  }),
};

/** ⌃w and a key, as vim's window commands, each also with ⌃ still held (⌃w ⌃w, ⌃w ⌃p). Stacked,
 *  j and k go down and up; wide (gl), h and l go left and right (either pair works either way). */
function paneKeys(): Bindings {
  const up = () => movePane(panes.at - 1);
  const down = () => movePane(panes.at + 1);
  const keys: [string, Binding][] = [
    ["v", on("pane.split", splitPane)],
    ["s", on("pane.split", splitPane)],
    ["c", on("pane.close", () => closePane())],
    ["q", on("pane.close", () => closePane())],
    ["o", on("pane.only", onlyPane)],
    ["k", on("pane.move", up)],
    ["j", on("pane.move", down)],
    ["h", on("pane.move", up)],
    ["l", on("pane.move", down)],
    ["w", on("pane.move", () => movePane(panes.at + 1, true))],
    ["p", on("pane.move", () => previousPane())],
    ["t", on("pane.move", () => movePane(0))],
    ["b", on("pane.move", () => movePane(panes.list.length - 1))],
  ];
  return {
    ...Object.fromEntries(
      keys.flatMap(([k, b]) => [
        [`<C-w>${k}`, b],
        [`<C-w><C-${k}>`, b],
      ]),
    ),
    "<C-w>W": on("pane.move", () => movePane(panes.at - 1, true)),
    "<C-w>T": on("pane.popout", popOut),
    "<C-k>": on("pane.move", up),
    "<C-j>": on("pane.move", down),
    "<C-h>": on("pane.move", up),
    "<C-l>": on("pane.move", down),
  };
}

const NORMAL_BINDINGS: Bindings = {
  ...MOTION_BINDINGS,
  ...SHARED_BATCH_ACTIONS,
  ...UNDO_BINDINGS,
  "<CR>": on("row.enter", enterSelected),
  i: on("edit.in-place", () => editRow("start")),
  I: on("edit.in-place", () => editRow("start")),
  a: on("edit.in-place", () => editRow("end")),
  A: on("edit.in-place", () => editRow("end")),
  e: on("edit.normal-mode", () => editRow(false, "start")),
  o: on("write.new", () => openNew(false)),
  O: on("write.new", () => openNew(true)),
  n: on("write.box", focusComposer),
  b: on("edit.notes", () => void editNotes()),
  l: on("fold.open", openFold),
  "<Right>": on("fold.open", openFold),
  zo: on("fold.open", openFold),
  h: on("fold.close", closeFold),
  "<Left>": on("fold.close", closeFold),
  zc: on("fold.close", closeFold),
  za: on("fold.toggle", toggleFold),
  zR: on("fold.open-all", openAllVisible),
  zf: on("fold.section", foldSection),
  zM: on("fold.close-all", closeAll),
  s: on("capture", () => void capture()),
  "<Space>": on("finder.go", () => openSwitcher({ purpose: "go" })),
  ";": on("finder.go", () => openSwitcher({ purpose: "go" })),
  "<C-6>": on("nav.previous", alternate),
  N: on("thread.new-inside", () => openSwitcher({ purpose: "child" })),
  V: on("range.start", toggleRange),
  "-": on("nav.back", () => back()),
  _: on("nav.up", goUp),
  "<D-,>": on("nav.up", goUp),
  H: on("window.hide", () => void setLayout({ hidden: true })),
  q: on("nav.today", () => leave()),
  dd: batch("row.remove", removeSelected),
  yy: batch("yank", yank),
  gx: on("open.image", openAsset),
  gp: on("pin.jump", () => jumpToPin()),
  gd: on("goto.entry", () => void goToSelected()),
  "<D-.>": on("goto.entry", () => void zoomSelected()),
  gf: on("goto.parent", () => void goToOtherParent()),
  gr: on("ref.follow", () => void goToRef()),
  gw: on("write.window", writeSelected),
  ga: on("agents.view", openContext),
  go: on("agents.outliner", openOutliner),
  gc: on("agents.canvas", () => openCanvas()),
  gA: on("agents.link", openAgentForSelected),
  gi: on("agents.issues", () => openIssues()),
  gv: on("agents.verify", openVerify),
  p: on("plan.add", () => {
    compose.today = true;
    focusComposer();
  }),
  L: on("plan.lead", startLead),
  X: on("plan.done-saying", startDone),
  ">>": batchKeep("row.indent", indent),
  "<<": batchKeep("row.indent", outdent),
  P: on("pin.pin", startPin),
  "g'": on("pins.view", togglePins),
  gt: on("threads.view", toggleThreads),
  gs: on("threads.sort", () => toggleThreadSort()),
  gL: on("log.view", toggleLog),
  gl: on("glance", () => glance()),
  ...paneKeys(),
  "'": on("filter.relevant", () => toggleFilter(RELEVANT)),
  '"': on("filter.pins", () => toggleFilter("#pin")),
  "[": on("day.step", () => shiftDay(-1)),
  "]": on("day.step", () => shiftDay(1)),
  ":": on("line.command", () => (ui.overlay = { kind: "command" })),
  "/": on("filter.deep", () => startFilter(true)),
  "g/": on("filter.open", () => startFilter(false)),
  "?": on("help", toggleHelp),
  "<Esc>": on("escape", escapeOutline),
};

const moveVisual = (dir: 1 | -1): void => moveTo(visualStep(outline.rows, outline.anchor, outline.selIndex, dir));

/** VISUAL mode (V): explicit Vim-proper keymap. Single-key `>`, `<`, `d`, `y` act immediately;
 *  `o` swaps cursor and anchor; j/k step by visual subtree unit matching computeVisualRange. */
const VISUAL_BINDINGS: Bindings = {
  ...MOTION_BINDINGS,
  j: on("move.line", () => moveVisual(1)),
  "<Down>": on("move.line", () => moveVisual(1)),
  k: on("move.line", () => moveVisual(-1)),
  "<Up>": on("move.line", () => moveVisual(-1)),
  ...SHARED_BATCH_ACTIONS,
  ...UNDO_BINDINGS,
  o: on("move.line", swapRangeEnd),
  ">": batchKeep("row.indent", indent),
  "<": batchKeep("row.indent", outdent),
  d: batch("row.remove", removeSelected),
  y: batch("yank", yank),
  V: on("escape", endRange),
  "<Esc>": on("escape", endRange),
  ":": on("line.command", () => (ui.overlay = { kind: "command" })),
  "?": on("help", toggleHelp),
};

/** Esc in the log: a run of rows (V) let go, else what's open closed, else a filter that's on
 *  cleared, else how to go back to your app. */
function escapeOutline(): void {
  const a = outline.applied;
  if (outline.anchor) endRange();
  else if (!ui.overlay && a) {
    clearFilter(a.place, "Esc");
    flash("Filter cleared");
  } else escape();
}

// Each binding counts as its feature being used, by the keys that ran it (usage.ts).
const seq = new KeySeq(
  () => (outline.inVisual ? VISUAL_BINDINGS : NORMAL_BINDINGS),
  (p) => (ui.pending = p),
  (b, keys) => used(b.f, keys),
);

/** Keys typed into an editor, input, modal, or dev-review overlay are theirs. */
function typing(target: EventTarget | null): boolean {
  return hasBlockingModal() || isForeignTarget(target);
}

/** An editor is open but lost the keyboard (taken some other way than leaving it): give it back,
 *  rather than let keys act on the outline behind it. */
function reclaimEditor(e: KeyboardEvent): boolean {
  if (!ui.editing || !ui.editor) return false;
  e.preventDefault();
  ui.editor.focus();
  return true;
}

/** Not the outline's key: typed into a field, or meant for an open editor. */
const notOutlines = (e: KeyboardEvent): boolean => typing(e.target) || reclaimEditor(e);

/** Esc, ? or q: help closed. */
function helpKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" && e.key !== "?" && e.key !== "q") return;
  e.preventDefault();
  closeOverlay();
}

/** ⌘T (or ⌘K) opens or closes the contextual Command Palette in the standalone sidebar.
 *  Inside the primary Context window, ⌘T belongs to Context's unified Command Bar (which embeds
 *  our Outliner actions via outliner-palette-provider.ts), while ⌘K still opens the local palette. */
function isPaletteShortcut(e: KeyboardEvent): boolean {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const k = e.key.toLowerCase();
  if (k === "k") return true;
  return k === "t" && !ui.inContextWindow;
}

function handlePaletteShortcut(e: KeyboardEvent): boolean {
  if (!isPaletteShortcut(e)) return false;
  e.preventDefault();
  if (ui.overlay?.kind === "switcher" && ui.overlay.purpose === "command") closeOverlay();
  else {
    used("palette", e.key.toLowerCase() === "t" ? "⌘T" : "⌘K");
    openSwitcher({ purpose: "command" });
  }
  return true;
}

function feedOutlineKey(e: KeyboardEvent): void {
  const tok = keyToken(e);
  if (!tok) return;
  if (seq.feed(tok)) e.preventDefault();
  else if (outline.inVisual) {
    e.preventDefault();
    flash("VISUAL: Tab/⇧Tab, J/K, d/D, f/m, x, c, 1–5, S, y, o, or Esc");
  } else used("key.unbound", tok); // what's reached for that isn't there
}

export function onKeydown(e: KeyboardEvent): void {
  if (handlePaletteShortcut(e) || notOutlines(e)) return;
  const kind = ui.overlay?.kind;
  if (kind === "names") return; // (NamesPicker.svelte takes its own keys.)
  if (kind === "help") helpKey(e);
  else if (kind !== "cycle") feedOutlineKey(e); // (While ⌥Tab cycles, main drives the overlay.)
}
