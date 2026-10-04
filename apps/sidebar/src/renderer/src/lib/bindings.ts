// The outline's normal mode: vim-style key sequences (keys.ts) and what they do. Editors and
// inputs handle their own keys; these only see keys meant for the outline.
import type { Stance } from "$shared/model";
import { capture, deleteSelected, openAsset, setSelectedStance, undoRedo, yank } from "./changes";
import { editBody, editRow, enterSelected } from "./edit";
import { startFilter } from "./filters.svelte";
import { KeySeq, keyToken, type Bindings } from "./keys";
import {
  closeAll,
  closeFold,
  halfPage,
  move,
  moveTo,
  openAllVisible,
  openFold,
  outline,
  toggleFold,
} from "./selection.svelte";
import { fileSelected, moveSelected, openSwitcher } from "./pickers";
import { startPin } from "./pinkeys";
import { removeSelected, startCommit, startDefer, startDone, toggleDoneSelected } from "./plankeys";
import { closeOverlay, escape, focusComposer, setLayout, toggleHelp, ui } from "./ui.svelte";
import { alternate, back, goUp, leave, recordFocus, shiftDay, togglePins, toggleTracking } from "./view.svelte";

const stanceKeys = Object.fromEntries(
  ([1, 2, 3, 4, 5] as const).map((n: Stance) => [String(n), () => setSelectedStance(n)]),
);

const BINDINGS: Bindings = {
  j: () => move(1),
  "<Down>": () => move(1),
  k: () => move(-1),
  "<Up>": () => move(-1),
  gg: () => moveTo(0),
  G: () => moveTo(outline.rows.length - 1),
  "<C-d>": () => move(halfPage()),
  "<C-u>": () => move(-halfPage()),
  "<CR>": enterSelected,
  i: () => editRow("start"),
  I: () => editRow("start"),
  a: () => editRow("end"),
  A: () => editRow("end"),
  e: () => editRow(false, "start"),
  o: focusComposer,
  O: focusComposer,
  b: editBody,
  l: openFold,
  "<Right>": openFold,
  zo: openFold,
  h: closeFold,
  "<Left>": closeFold,
  zc: closeFold,
  za: toggleFold,
  zR: openAllVisible,
  zM: closeAll,
  s: () => void capture(),
  "<Space>": () => openSwitcher({ purpose: "go" }),
  ";": () => openSwitcher({ purpose: "go" }),
  "<C-6>": alternate,
  N: () => openSwitcher({ purpose: "child" }),
  "-": () => void back(),
  _: goUp,
  F: () => openSwitcher({ purpose: "in" }),
  t: () => void recordFocus(),
  T: () => void toggleTracking(),
  H: () => void setLayout({ hidden: true }),
  q: () => void leave(),
  f: fileSelected,
  m: moveSelected,
  dd: () => void removeSelected(),
  D: () => void deleteSelected(),
  u: () => void undoRedo("undo"),
  "<C-r>": () => void undoRedo("redo"),
  "<D-z>": () => void undoRedo("undo"),
  "<D-Z>": () => void undoRedo("redo"),
  yy: yank,
  gx: openAsset,
  ...stanceKeys,
  "0": () => setSelectedStance(null),
  c: startCommit,
  x: () => void toggleDoneSelected(),
  X: startDone,
  ">": startDefer,
  P: startPin,
  "'": togglePins,
  "[": () => shiftDay(-1),
  "]": () => shiftDay(1),
  ":": () => (ui.overlay = { kind: "command" }),
  "/": startFilter,
  "?": toggleHelp,
  "<Esc>": escape,
};

const seq = new KeySeq(
  () => BINDINGS,
  (p) => (ui.pending = p),
);

/** Keys typed into an editor or an input are theirs. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !!target.closest(".cm-editor") || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

export function onKeydown(e: KeyboardEvent): void {
  if (typing(e.target)) return;
  const kind = ui.overlay?.kind;
  if (kind === "help") {
    if (e.key === "Escape" || e.key === "?" || e.key === "q") {
      e.preventDefault();
      closeOverlay();
    }
  } else if (kind !== "cycle") {
    // (While ⌥Tab cycles, main drives the overlay.)
    const tok = keyToken(e);
    if (tok && seq.feed(tok)) e.preventDefault();
  }
}
