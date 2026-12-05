// Pure vim key state machine for the QuickSwitcher modal (insert/filter and normal/browse modes).
import {
  clampListIndex,
  describeVimPending,
  keyName,
  resolveListJump,
  stepVimListNav,
  type VimKeyEvent,
  type VimPendingState,
} from "./vimListNav";

export type QuickVimMode = "insert" | "normal";
export type QuickKeyEvent = VimKeyEvent;

export interface QuickVimState extends VimPendingState {
  readonly mode: QuickVimMode;
  readonly selected: number;
}

export type QuickVimOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "handled"; readonly state: QuickVimState }
  | { readonly kind: "focusInput"; readonly state: QuickVimState; readonly caret: "start" | "end" }
  | { readonly kind: "clearQuery"; readonly state: QuickVimState; readonly focus: boolean }
  | { readonly kind: "deleteWord"; readonly state: QuickVimState }
  | { readonly kind: "choose"; readonly index: number }
  | { readonly kind: "close" };

export const QUICK_HALF_PAGE = 8;

const INSERT_MOVES: Readonly<Record<string, number>> = {
  "<Down>": 1,
  "<C-n>": 1,
  "<C-j>": 1,
  "<Tab>": 1,
  "<Up>": -1,
  "<C-p>": -1,
  "<C-k>": -1,
  "<S-Tab>": -1,
  "<PageDown>": QUICK_HALF_PAGE,
  "<C-d>": QUICK_HALF_PAGE,
  "<PageUp>": -QUICK_HALF_PAGE,
};

type NormalActionKind = "close" | "choose" | "insertEnd" | "insertStart" | "changeQuery" | "clearQuery";
const NORMAL_ACTIONS: Readonly<Record<string, NormalActionKind>> = {
  q: "close",
  "<C-c>": "close",
  "<CR>": "choose",
  l: "choose",
  o: "choose",
  "/": "insertEnd",
  i: "insertEnd",
  a: "insertEnd",
  A: "insertEnd",
  I: "insertStart",
  c: "changeQuery",
  C: "changeQuery",
  s: "changeQuery",
  x: "clearQuery",
  "<BS>": "clearQuery",
};

export const initialQuickVimState = (selected: number): QuickVimState => ({
  mode: "insert",
  selected,
  count: "",
  pendingG: false,
});
export const describeQuickPending = describeVimPending;
export const deletePrevWord = (query: string): string => query.replace(/\S*\s*$/, "");

const settled = (state: QuickVimState, selected = state.selected, mode = state.mode): QuickVimState => ({
  mode,
  selected,
  count: "",
  pendingG: false,
});

function stepInsert(state: QuickVimState, name: string, repeat: boolean, rowCount: number): QuickVimOutcome {
  if (name === "<Esc>") return { kind: "handled", state: settled(state, state.selected, "normal") };
  if (name === "<C-c>") return { kind: "close" };
  if (name === "<CR>") {
    return repeat || rowCount === 0 ? { kind: "handled", state } : { kind: "choose", index: state.selected };
  }
  if (name === "<C-u>") return { kind: "clearQuery", state: settled(state, 0, "insert"), focus: true };
  if (name === "<C-w>") return { kind: "deleteWord", state: settled(state, 0, "insert") };
  const delta = INSERT_MOVES[name];
  if (delta !== undefined) {
    return { kind: "handled", state: settled(state, clampListIndex(state.selected + delta, rowCount), "insert") };
  }
  return { kind: "pass" };
}

function runNormalAction(action: NormalActionKind, state: QuickVimState, rowCount: number): QuickVimOutcome {
  if (action === "close") return { kind: "close" };
  if (action === "choose") {
    return rowCount === 0 ? { kind: "handled", state: settled(state) } : { kind: "choose", index: state.selected };
  }
  if (action === "insertEnd" || action === "insertStart") {
    return {
      kind: "focusInput",
      state: settled(state, state.selected, "insert"),
      caret: action === "insertStart" ? "start" : "end",
    };
  }
  return action === "changeQuery"
    ? { kind: "clearQuery", state: settled(state, 0, "insert"), focus: true }
    : { kind: "clearQuery", state: settled(state, 0, "normal"), focus: false };
}

function stepNormal(state: QuickVimState, name: string, repeat: boolean, rowCount: number): QuickVimOutcome {
  const step = stepVimListNav(state, name, QUICK_HALF_PAGE);
  if (step) {
    if (step.kind === "pending") return { kind: "handled", state: { ...state, ...step.state } };
    const next =
      step.kind === "move"
        ? clampListIndex(state.selected + step.delta, rowCount)
        : resolveListJump(step.target, rowCount);
    return { kind: "handled", state: settled(state, next, "normal") };
  }
  if (name === "<Esc>") {
    if (repeat) return { kind: "handled", state };
    return state.count !== "" || state.pendingG ? { kind: "handled", state: settled(state) } : { kind: "close" };
  }
  const action = NORMAL_ACTIONS[name];
  return !action || repeat ? { kind: "handled", state: settled(state) } : runNormalAction(action, state, rowCount);
}

/** Processes one keydown event for QuickSwitcher and returns the resulting state or action. */
export function stepQuickVim(state: QuickVimState, event: QuickKeyEvent, rowCount: number): QuickVimOutcome {
  const name = keyName(event);
  if (name === null) return { kind: "pass" };
  return state.mode === "insert"
    ? stepInsert(state, name, event.repeat, rowCount)
    : stepNormal(state, name, event.repeat, rowCount);
}
