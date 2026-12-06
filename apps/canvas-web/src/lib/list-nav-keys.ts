export interface ListNavKeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export type ListNavAction = "close" | "next" | "prev" | "select" | "none";

const DIRECT_KEYS: Record<string, ListNavAction> = {
  Escape: "close",
  ArrowDown: "next",
  ArrowUp: "prev",
  Enter: "select",
};

const CTRL_KEYS: Record<string, ListNavAction> = {
  j: "next",
  n: "next",
  k: "prev",
  p: "prev",
};

const VIM_KEYS: Record<string, ListNavAction> = {
  j: "next",
  k: "prev",
};

/** Step a list selection index with modular wrap-around. */
export function stepListIndex(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return 0;
  const clamped = Math.max(0, Math.min(current, length - 1));
  return (clamped + delta + length) % length;
}

/** Resolve Escape, arrow, Enter, Ctrl+J/K/N/P, and optional bare Vim j/k list navigation. */
export function resolveListNavKey(ev: ListNavKeyInput, allowBareVim: boolean): ListNavAction {
  const direct = DIRECT_KEYS[ev.key];
  if (direct) return direct;
  if (ev.metaKey || ev.altKey) return "none";
  if (ev.ctrlKey) return CTRL_KEYS[ev.key.toLowerCase()] ?? "none";
  return allowBareVim ? (VIM_KEYS[ev.key] ?? "none") : "none";
}
