// Pure vim key state machine for the QuickSwitcher modal (insert/filter and normal/browse modes).
import { keyName, type KeyInput } from "../keys/notation";

export type QuickVimMode = "insert" | "normal";

export interface QuickVimState {
  readonly mode: QuickVimMode;
  readonly selected: number;
  readonly count: string;
  readonly pendingG: boolean;
}

export interface QuickKeyEvent extends KeyInput {
  readonly repeat: boolean;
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
const MAX_COUNT = 999;

const INSERT_MOVES = new Map<string, number>([
  ["<Down>", 1],
  ["<C-n>", 1],
  ["<C-j>", 1],
  ["<Tab>", 1],
  ["<Up>", -1],
  ["<C-p>", -1],
  ["<C-k>", -1],
  ["<S-Tab>", -1],
  ["<PageDown>", QUICK_HALF_PAGE],
  ["<C-d>", QUICK_HALF_PAGE],
  ["<PageUp>", -QUICK_HALF_PAGE],
]);

const NORMAL_UNIT_MOVES = new Map<string, number>([
  ["j", 1],
  ["<Down>", 1],
  ["<C-j>", 1],
  ["<C-n>", 1],
  ["<C-e>", 1],
  ["<Tab>", 1],
  ["k", -1],
  ["<Up>", -1],
  ["<C-k>", -1],
  ["<C-p>", -1],
  ["<C-y>", -1],
  ["<S-Tab>", -1],
]);

const NORMAL_PAGE_MOVES = new Map<string, number>([
  ["<C-d>", QUICK_HALF_PAGE],
  ["<PageDown>", QUICK_HALF_PAGE],
  ["<C-u>", -QUICK_HALF_PAGE],
  ["<PageUp>", -QUICK_HALF_PAGE],
]);

type NormalActionKind = "close" | "choose" | "insertEnd" | "insertStart" | "changeQuery" | "clearQuery";

const NORMAL_ACTIONS = new Map<string, NormalActionKind>([
  ["q", "close"],
  ["<C-c>", "close"],
  ["<CR>", "choose"],
  ["l", "choose"],
  ["o", "choose"],
  ["/", "insertEnd"],
  ["i", "insertEnd"],
  ["a", "insertEnd"],
  ["A", "insertEnd"],
  ["I", "insertStart"],
  ["c", "changeQuery"],
  ["C", "changeQuery"],
  ["s", "changeQuery"],
  ["x", "clearQuery"],
  ["<BS>", "clearQuery"],
]);

export function initialQuickVimState(selected: number): QuickVimState {
  return { mode: "insert", selected, count: "", pendingG: false };
}

export function describeQuickPending(state: QuickVimState): string {
  return `${state.count}${state.pendingG ? "g" : ""}`;
}

export function deletePrevWord(query: string): string {
  return query.replace(/\S*\s*$/, "");
}

function clampIndex(index: number, rowCount: number): number {
  return rowCount <= 0 ? 0 : Math.max(0, Math.min(rowCount - 1, index));
}

function parseCount(count: string): number {
  return count === "" ? 1 : Math.min(Number(count), MAX_COUNT);
}

function settled(state: QuickVimState, selected = state.selected, mode = state.mode): QuickVimState {
  return { mode, selected, count: "", pendingG: false };
}

function stepInsert(state: QuickVimState, name: string, repeat: boolean, rowCount: number): QuickVimOutcome {
  if (name === "<Esc>") return { kind: "handled", state: settled(state, state.selected, "normal") };
  if (name === "<C-c>") return { kind: "close" };
  if (name === "<CR>") {
    return repeat || rowCount === 0 ? { kind: "handled", state } : { kind: "choose", index: state.selected };
  }
  if (name === "<C-u>") return { kind: "clearQuery", state: settled(state, 0, "insert"), focus: true };
  if (name === "<C-w>") return { kind: "deleteWord", state: settled(state, 0, "insert") };
  const delta = INSERT_MOVES.get(name);
  if (delta !== undefined) {
    return { kind: "handled", state: settled(state, clampIndex(state.selected + delta, rowCount), "insert") };
  }
  return { kind: "pass" };
}

function stepPendingG(state: QuickVimState, name: string, rowCount: number): QuickVimOutcome {
  if (name === "g") {
    const target = state.count === "" ? 0 : clampIndex(parseCount(state.count) - 1, rowCount);
    return { kind: "handled", state: settled(state, target, "normal") };
  }
  return { kind: "handled", state: settled(state, state.selected, "normal") };
}

function stepNormalMove(state: QuickVimState, name: string, rowCount: number): QuickVimOutcome | null {
  const delta = NORMAL_UNIT_MOVES.get(name) ?? NORMAL_PAGE_MOVES.get(name);
  if (delta !== undefined) {
    const next = clampIndex(state.selected + delta * parseCount(state.count), rowCount);
    return { kind: "handled", state: settled(state, next, "normal") };
  }
  if (name === "g") return { kind: "handled", state: { ...state, pendingG: true } };
  if (name === "G") {
    const last = clampIndex(rowCount - 1, rowCount);
    const target = state.count === "" ? last : clampIndex(parseCount(state.count) - 1, rowCount);
    return { kind: "handled", state: settled(state, target, "normal") };
  }
  if (name === "<Home>") return { kind: "handled", state: settled(state, 0, "normal") };
  if (name === "<End>") return { kind: "handled", state: settled(state, clampIndex(rowCount - 1, rowCount), "normal") };
  return null;
}

function runNormalAction(action: NormalActionKind, state: QuickVimState, rowCount: number): QuickVimOutcome {
  if (action === "close") return { kind: "close" };
  if (action === "choose") {
    return rowCount === 0 ? { kind: "handled", state: settled(state) } : { kind: "choose", index: state.selected };
  }
  if (action === "insertEnd")
    return { kind: "focusInput", state: settled(state, state.selected, "insert"), caret: "end" };
  if (action === "insertStart") {
    return { kind: "focusInput", state: settled(state, state.selected, "insert"), caret: "start" };
  }
  return action === "changeQuery"
    ? { kind: "clearQuery", state: settled(state, 0, "insert"), focus: true }
    : { kind: "clearQuery", state: settled(state, 0, "normal"), focus: false };
}

function stepNormalAction(state: QuickVimState, name: string, repeat: boolean, rowCount: number): QuickVimOutcome {
  if (name === "<Esc>") {
    if (repeat) return { kind: "handled", state };
    return state.count !== "" || state.pendingG ? { kind: "handled", state: settled(state) } : { kind: "close" };
  }
  const action = NORMAL_ACTIONS.get(name);
  if (!action || repeat) return { kind: "handled", state: settled(state) };
  return runNormalAction(action, state, rowCount);
}

function isCountDigit(count: string, name: string): boolean {
  return /^[0-9]$/.test(name) && (name !== "0" || count !== "");
}

function stepNormal(state: QuickVimState, name: string, repeat: boolean, rowCount: number): QuickVimOutcome {
  if (state.pendingG) return stepPendingG(state, name, rowCount);
  if (isCountDigit(state.count, name)) {
    return { kind: "handled", state: { ...state, count: (state.count + name).slice(0, 3) } };
  }
  return stepNormalMove(state, name, rowCount) ?? stepNormalAction(state, name, repeat, rowCount);
}

/** Processes one keydown event for QuickSwitcher and returns the resulting state or action. */
export function stepQuickVim(state: QuickVimState, event: QuickKeyEvent, rowCount: number): QuickVimOutcome {
  if (event.isComposing || event.metaKey || event.altKey) return { kind: "pass" };
  const name = keyName(event);
  if (name === null) return { kind: "pass" };
  return state.mode === "insert"
    ? stepInsert(state, name, event.repeat, rowCount)
    : stepNormal(state, name, event.repeat, rowCount);
}
