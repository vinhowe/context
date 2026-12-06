// Shared vim list navigation state machine used by QuickSwitcher and MruSwitcher.
import { isCountDigit, keyName, parseCount, type KeyInput } from "@context/ui/keys";

export interface VimKeyEvent extends KeyInput {
  readonly repeat: boolean;
}

export interface VimPendingState {
  readonly count: string;
  readonly pendingG: boolean;
}

export const EMPTY_VIM_PENDING: VimPendingState = { count: "", pendingG: false };
export const describeVimPending = (state: VimPendingState): string => `${state.count}${state.pendingG ? "g" : ""}`;
export const clampListIndex = (index: number, count: number): number =>
  count <= 0 ? 0 : Math.max(0, Math.min(count - 1, index));

export function resolveListJump(target: "top" | "bottom" | number, rowCount: number): number {
  if (target === "top") return 0;
  if (target === "bottom") return clampListIndex(rowCount - 1, rowCount);
  return clampListIndex(target, rowCount);
}

export type VimListStep =
  | { readonly kind: "pending"; readonly state: VimPendingState }
  | { readonly kind: "move"; readonly delta: number; readonly wrap: boolean }
  | { readonly kind: "jump"; readonly target: "top" | "bottom" | number };

const UNIT_DELTA: Readonly<Record<string, 1 | -1>> = {
  j: 1,
  "<Down>": 1,
  "<C-j>": 1,
  "<C-n>": 1,
  "<C-Down>": 1,
  "<C-e>": 1,
  "<Tab>": 1,
  k: -1,
  "<Up>": -1,
  "<C-k>": -1,
  "<C-p>": -1,
  "<C-Up>": -1,
  "<C-y>": -1,
  "<S-Tab>": -1,
};

const PAGE_DELTA: Readonly<Record<string, 1 | -1>> = {
  "<C-d>": 1,
  "<PageDown>": 1,
  "<C-PageDown>": 1,
  "<C-u>": -1,
  "<PageUp>": -1,
  "<C-PageUp>": -1,
};

const JUMP_ENDS: Readonly<Record<string, "top" | "bottom">> = {
  "<Home>": "top",
  "<C-Home>": "top",
  "<End>": "bottom",
  "<C-End>": "bottom",
};

function stepJumpKey(state: VimPendingState, name: string, shiftKey: boolean): VimListStep | null {
  if (name === "g" || (name === "<C-g>" && !shiftKey)) {
    return { kind: "pending", state: { count: state.count, pendingG: true } };
  }
  if (name === "G" || (name === "<C-g>" && shiftKey)) {
    return { kind: "jump", target: state.count === "" ? "bottom" : parseCount(state.count) - 1 };
  }
  const end = JUMP_ENDS[name];
  return end ? { kind: "jump", target: end } : null;
}

function stepPendingG(state: VimPendingState, name: string, shiftKey: boolean): VimListStep {
  if (name === "g" || (name === "<C-g>" && !shiftKey)) {
    return { kind: "jump", target: state.count === "" ? "top" : parseCount(state.count) - 1 };
  }
  if (name === "<C-g>" && shiftKey) return { kind: "jump", target: "bottom" };
  return { kind: "pending", state: EMPTY_VIM_PENDING };
}

/** Resolve a normalized vim key against shared list motions (j/k, counts, gg/G, Home/End, half-page). */
export function stepVimListNav(
  state: VimPendingState,
  name: string,
  halfPage: number,
  shiftKey = false,
): VimListStep | null {
  if (state.pendingG) return stepPendingG(state, name, shiftKey);
  if (isCountDigit(state.count, name)) {
    return { kind: "pending", state: { count: (state.count + name).slice(0, 3), pendingG: false } };
  }
  const unit = UNIT_DELTA[name];
  if (unit !== undefined) return { kind: "move", delta: unit * parseCount(state.count), wrap: state.count === "" };
  const page = PAGE_DELTA[name];
  if (page !== undefined) return { kind: "move", delta: page * halfPage * parseCount(state.count), wrap: false };
  return stepJumpKey(state, name, shiftKey);
}

export { keyName };
