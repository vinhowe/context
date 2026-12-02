// The outline's normal mode: vim-style key sequences (keys.ts) and what they do. Editors and
// inputs handle their own keys; these only see keys meant for the outline.
import { endRange, splitOff, startRange } from "./threadof";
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
import { KeySeq, keyToken, type Binding, type Bindings } from "./keys";
import { halfPage, move, moveTo, outline } from "./selection.svelte";
import { closeAll, closeFold, openAllVisible, openFold, toggleFold } from "./folding";
import { fileSelected, moveSelected, openIn, openSwitcher } from "./pickers";
import { moveToSpan } from "./spankeys";
import { closePane, glance, movePane, onlyPane, panes, previousPane, splitPane } from "./panes.svelte";
import { goToOtherParent, goToSelected, goUp } from "./goto";
import { jumpToPin, startPin } from "./pinkeys";
import { putOnToday, removeSelected, startDone, toggleDoneSelected } from "./daykeys";
import { moveInThread } from "./orderkeys";
import { compose } from "./compose.svelte";
import { startLead } from "./duekeys";
import { closeOverlay, escape, flash, focusComposer, setLayout, toggleHelp, ui } from "./ui.svelte";
import { used } from "./usage";
import { alternate, back, leave, shiftDay, toggleLog, togglePins, toggleThreads } from "./view.svelte";

const on = (f: Feature, run: () => void): Binding => ({ f, run });

/** ': everything emotionally relevant, here and inside: any stance, or pinned. */
const RELEVANT = "#1-5 #pin";

const stanceKeys = Object.fromEntries(
  ([1, 2, 3, 4, 5] as const).map((n: Stance) => [String(n), on("stance.set", () => setSelectedStance(n))]),
);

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

const BINDINGS: Bindings = {
  j: on("move.line", () => move(1)),
  "<Down>": on("move.line", () => move(1)),
  k: on("move.line", () => move(-1)),
  "<Up>": on("move.line", () => move(-1)),
  gg: on("move.ends", () => moveTo(0)),
  G: on("move.ends", () => moveTo(outline.rows.length - 1)),
  "<C-d>": on("move.half-page", () => move(halfPage())),
  "<C-u>": on("move.half-page", () => move(-halfPage())),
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
  "}": on("move.section", () => {
    jumpSection(1);
  }),
  "{": on("move.section", () => {
    jumpSection(-1);
  }),
  zM: on("fold.close-all", closeAll),
  s: on("capture", () => void capture()),
  "<Space>": on("finder.go", () => openSwitcher({ purpose: "go" })),
  ";": on("finder.go", () => openSwitcher({ purpose: "go" })),
  "<C-6>": on("nav.previous", alternate),
  N: on("thread.new-inside", () => openSwitcher({ purpose: "child" })),
  S: on("thread.split-off", () => void splitOff()),
  V: on("range.start", startRange),
  "-": on("nav.back", () => back()),
  _: on("nav.up", goUp),
  F: on("thread.in", openIn),
  H: on("window.hide", () => void setLayout({ hidden: true })),
  q: on("nav.today", () => leave()),
  f: on("file.also", fileSelected),
  m: on("file.move", moveSelected),
  dd: on("row.remove", () => void removeSelected()),
  D: on("row.delete", () => void deleteSelected()),
  u: on("undo", () => void undoRedo("undo")),
  "<C-r>": on("redo", () => void undoRedo("redo")),
  "<D-z>": on("undo", () => void undoRedo("undo")),
  "<D-Z>": on("redo", () => void undoRedo("redo")),
  yy: on("yank", yank),
  gx: on("open.image", openAsset),
  gp: on("pin.jump", () => jumpToPin()),
  gd: on("goto.entry", () => void goToSelected()),
  gf: on("goto.parent", () => void goToOtherParent()),
  gw: on("write.window", writeSelected),
  ga: on("agents.view", openContext),
  go: on("agents.outliner", openOutliner),
  gc: on("agents.canvas", () => openCanvas()),
  gA: on("agents.link", openAgentForSelected),
  gi: on("agents.issues", () => openIssues()),
  gv: on("agents.verify", openVerify),
  ...stanceKeys,
  "0": on("stance.clear", () => setSelectedStance(null)),
  c: on("plan.commit", () => void putOnToday()),
  p: on("plan.add", () => {
    compose.today = true;
    focusComposer();
  }),
  wd: on("span.move", () => void moveToSpan("day")),
  ww: on("span.move", () => void moveToSpan("week")),
  wm: on("span.move", () => void moveToSpan("month")),
  L: on("plan.lead", startLead),
  J: on("plan.move", () => void moveInThread(1)),
  K: on("plan.move", () => void moveInThread(-1)),
  x: on("plan.done", () => void toggleDoneSelected()),
  X: on("plan.done-saying", startDone),
  "<Tab>": on("row.indent", () => void indent()),
  "<S-Tab>": on("row.indent", () => void outdent()),
  ">>": on("row.indent", () => void indent()),
  "<<": on("row.indent", () => void outdent()),
  P: on("pin.pin", startPin),
  "g'": on("pins.view", togglePins),
  gt: on("threads.view", toggleThreads),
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

/** What a run of rows (V) stays on through: moving, and what acts on it. */
const KEEPS_RANGE = new Set<Feature>([
  "move.line",
  "move.ends",
  "move.half-page",
  "move.section",
  "range.start",
  "thread.split-off",
  "thread.in",
  "line.command",
  "span.move",
  "escape",
]);

// Each binding counts as its feature being used, by the keys that ran it (usage.ts).
const seq = new KeySeq(
  () => BINDINGS,
  (p) => (ui.pending = p),
  (b, keys) => {
    used(b.f, keys);
    if (!KEEPS_RANGE.has(b.f)) endRange();
  },
);

/** Keys typed into an editor, input, or dev-review overlay are theirs. */
function typing(target: EventTarget | null): boolean {
  if (document.querySelector("[data-dev-shield]") !== null) return true;
  if (!(target instanceof Element)) return false;
  return (
    !!target.closest(".cm-editor") ||
    !!target.closest("[data-dev-overlay]:not([data-dev-pill])") ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA"
  );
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

export function onKeydown(e: KeyboardEvent): void {
  if (notOutlines(e)) return;
  const kind = ui.overlay?.kind;
  if (kind === "names") return; // (NamesPicker.svelte takes its own keys.)
  if (kind === "help") helpKey(e);
  else if (kind !== "cycle") {
    // (While ⌥Tab cycles, main drives the overlay.)
    const tok = keyToken(e);
    if (!tok) return;
    if (seq.feed(tok)) e.preventDefault();
    else used("key.unbound", tok); // what's reached for that isn't there
  }
}
