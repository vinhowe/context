// Pure vim key interpreter for the Ctrl+Tab MruSwitcher overlay.

export interface MruKeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly repeat: boolean;
}

export interface MruKeyState {
  readonly count: string;
  readonly pendingG: boolean;
}

export type MruKeyOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "pending"; readonly state: MruKeyState }
  | { readonly kind: "move"; readonly delta: number; readonly wrap: boolean; readonly state: MruKeyState }
  | { readonly kind: "jump"; readonly target: "top" | "bottom" | number; readonly state: MruKeyState }
  | { readonly kind: "commit" }
  | { readonly kind: "cancel" };

export const MRU_HALF_PAGE = 5;
const MAX_COUNT = 999;

export const EMPTY_MRU_STATE: MruKeyState = { count: "", pendingG: false };

const IGNORED_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "CapsLock", "Dead", "Process", "Unidentified"]);
const CTRL_CANCEL_KEYS = new Set(["escape", "c", "["]);
const CTRL_COMMIT_KEYS = new Set(["enter", "l", "m"]);
const PLAIN_COMMIT_KEYS = new Set(["Enter", "l", "o"]);

const CTRL_UNIT_DELTA: Readonly<Record<string, 1 | -1>> = {
  j: 1,
  n: 1,
  arrowdown: 1,
  k: -1,
  p: -1,
  arrowup: -1,
};

const CTRL_PAGE_DELTA: Readonly<Record<string, number>> = {
  d: MRU_HALF_PAGE,
  pagedown: MRU_HALF_PAGE,
  u: -MRU_HALF_PAGE,
  pageup: -MRU_HALF_PAGE,
};

const PLAIN_UNIT_DELTA: Readonly<Record<string, 1 | -1>> = {
  j: 1,
  ArrowDown: 1,
  k: -1,
  ArrowUp: -1,
};

const PLAIN_PAGE_DELTA: Readonly<Record<string, number>> = {
  PageDown: MRU_HALF_PAGE,
  PageUp: -MRU_HALF_PAGE,
};

export function describeMruPending(state: MruKeyState): string {
  return `${state.count}${state.pendingG ? "g" : ""}`;
}

function parseCount(count: string): number {
  return count === "" ? 1 : Math.min(Number(count), MAX_COUNT);
}

function isCountDigit(count: string, key: string): boolean {
  return /^[0-9]$/.test(key) && (key !== "0" || count !== "");
}

function stepCtrlG(state: MruKeyState, shiftKey: boolean): MruKeyOutcome {
  if (shiftKey) return { kind: "jump", target: "bottom", state: EMPTY_MRU_STATE };
  if (state.pendingG) return { kind: "jump", target: "top", state: EMPTY_MRU_STATE };
  return { kind: "pending", state: { count: "", pendingG: true } };
}

function stepCtrlMove(state: MruKeyState, lower: string, shiftKey: boolean): MruKeyOutcome | null {
  if (lower === "g") return stepCtrlG(state, shiftKey);
  if (lower === "home") return { kind: "jump", target: "top", state: EMPTY_MRU_STATE };
  if (lower === "end") return { kind: "jump", target: "bottom", state: EMPTY_MRU_STATE };
  const unit = CTRL_UNIT_DELTA[lower];
  if (unit !== undefined) return { kind: "move", delta: unit, wrap: true, state: EMPTY_MRU_STATE };
  const page = CTRL_PAGE_DELTA[lower];
  if (page !== undefined) return { kind: "move", delta: page, wrap: false, state: EMPTY_MRU_STATE };
  return null;
}

function stepCtrlMru(state: MruKeyState, event: MruKeyInput): MruKeyOutcome {
  const lower = event.key.toLowerCase();
  if (CTRL_CANCEL_KEYS.has(lower)) {
    return event.repeat ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "cancel" };
  }
  if (CTRL_COMMIT_KEYS.has(lower)) {
    return event.repeat ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "commit" };
  }
  const move = stepCtrlMove(state, lower, event.shiftKey);
  if (move) return move;
  return state.pendingG ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "pass" };
}

function stepPlainMove(state: MruKeyState, key: string): MruKeyOutcome | null {
  const unit = PLAIN_UNIT_DELTA[key];
  if (unit !== undefined) {
    return {
      kind: "move",
      delta: unit * parseCount(state.count),
      wrap: state.count === "",
      state: EMPTY_MRU_STATE,
    };
  }
  const page = PLAIN_PAGE_DELTA[key];
  if (page !== undefined) {
    return { kind: "move", delta: page * parseCount(state.count), wrap: false, state: EMPTY_MRU_STATE };
  }
  if (key === "g") return { kind: "pending", state: { count: state.count, pendingG: true } };
  if (key === "G") {
    const target = state.count === "" ? "bottom" : parseCount(state.count) - 1;
    return { kind: "jump", target, state: EMPTY_MRU_STATE };
  }
  if (key === "Home") return { kind: "jump", target: "top", state: EMPTY_MRU_STATE };
  if (key === "End") return { kind: "jump", target: "bottom", state: EMPTY_MRU_STATE };
  return null;
}

function stepPlainAction(state: MruKeyState, event: MruKeyInput): MruKeyOutcome {
  if (event.key === "Escape") {
    if (event.repeat) return { kind: "pending", state };
    return state.count !== "" ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "cancel" };
  }
  if (event.key === "q") return event.repeat ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "cancel" };
  if (PLAIN_COMMIT_KEYS.has(event.key)) {
    return event.repeat ? { kind: "pending", state: EMPTY_MRU_STATE } : { kind: "commit" };
  }
  return { kind: "pending", state: EMPTY_MRU_STATE };
}

function stepPlainMru(state: MruKeyState, event: MruKeyInput): MruKeyOutcome {
  if (state.pendingG) {
    if (event.key === "g") {
      const target = state.count === "" ? "top" : parseCount(state.count) - 1;
      return { kind: "jump", target, state: EMPTY_MRU_STATE };
    }
    return { kind: "pending", state: EMPTY_MRU_STATE };
  }
  if (isCountDigit(state.count, event.key)) {
    return { kind: "pending", state: { count: (state.count + event.key).slice(0, 3), pendingG: false } };
  }
  return stepPlainMove(state, event.key) ?? stepPlainAction(state, event);
}

/** Resolves a keydown event while MruSwitcher is active. */
export function stepMruKey(state: MruKeyState, event: MruKeyInput): MruKeyOutcome {
  if (event.isComposing || event.metaKey || event.altKey || IGNORED_KEYS.has(event.key)) return { kind: "pass" };
  if (event.key === "Tab") {
    return { kind: "move", delta: event.shiftKey ? -1 : 1, wrap: true, state: EMPTY_MRU_STATE };
  }
  return event.ctrlKey ? stepCtrlMru(state, event) : stepPlainMru(state, event);
}
