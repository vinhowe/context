// Pure vim key interpreter for the Ctrl+Tab MruSwitcher overlay.
import {
  describeVimPending,
  EMPTY_VIM_PENDING,
  keyName,
  stepVimListNav,
  type VimKeyEvent,
  type VimListStep,
  type VimPendingState,
} from "./vimListNav";

export type MruKeyInput = VimKeyEvent;
export type MruKeyState = VimPendingState;

export type MruKeyOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "pending"; readonly state: MruKeyState }
  | { readonly kind: "move"; readonly delta: number; readonly wrap: boolean; readonly state: MruKeyState }
  | { readonly kind: "jump"; readonly target: "top" | "bottom" | number; readonly state: MruKeyState }
  | { readonly kind: "commit" }
  | { readonly kind: "cancel" };

export const MRU_HALF_PAGE = 5;
export const EMPTY_MRU_STATE: MruKeyState = EMPTY_VIM_PENDING;
export const describeMruPending = describeVimPending;

const CTRL_CANCEL = new Set(["<C-Esc>", "<C-c>", "<Esc>"]);
const CTRL_COMMIT = new Set(["<C-CR>", "<C-l>", "<C-m>"]);
const PLAIN_COMMIT = new Set(["<CR>", "l", "o"]);

const noRepeat = (repeat: boolean, kind: "commit" | "cancel"): MruKeyOutcome =>
  repeat ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind };

const toMruStep = (nav: VimListStep): MruKeyOutcome =>
  nav.kind === "pending" ? nav : { ...nav, state: EMPTY_MRU_STATE };

function stepCtrlAction(state: MruKeyState, name: string, event: MruKeyInput): MruKeyOutcome {
  if (CTRL_CANCEL.has(name)) return noRepeat(event.repeat, "cancel");
  if (CTRL_COMMIT.has(name)) return noRepeat(event.repeat, "commit");
  const nav = stepVimListNav(state, name, MRU_HALF_PAGE, event.shiftKey);
  if (!nav) return state.pendingG ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "pass" };
  return toMruStep(nav);
}

function stepPlainAction(state: MruKeyState, name: string, event: MruKeyInput): MruKeyOutcome {
  if (name === "<Esc>") {
    if (event.repeat) return { kind: "pending", state };
    return state.count !== "" ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "cancel" };
  }
  if (name === "q") return noRepeat(event.repeat, "cancel");
  if (PLAIN_COMMIT.has(name)) return noRepeat(event.repeat, "commit");
  return { kind: "pending", state: EMPTY_MRU_STATE };
}

/** Resolves a keydown event while MruSwitcher is active. */
export function stepMruKey(state: MruKeyState, event: MruKeyInput): MruKeyOutcome {
  const name = keyName(event);
  if (name === null) return { kind: "pass" };
  if (event.key === "Tab") {
    return { kind: "move", delta: event.shiftKey ? -1 : 1, wrap: true, state: EMPTY_MRU_STATE };
  }
  if (event.ctrlKey) return stepCtrlAction(state, name, event);
  const nav = stepVimListNav(state, name, MRU_HALF_PAGE, event.shiftKey);
  return nav ? toMruStep(nav) : stepPlainAction(state, name, event);
}
