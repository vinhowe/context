import type { BoardSearchHit, BoardSummary } from "./boards-api.ts";
import type { ActionDescriptor } from "./wasm/types.ts";

export type PaletteItem =
  | { kind: "action"; key: string; action: ActionDescriptor }
  | { kind: "board"; key: string; board: BoardSummary }
  | { kind: "search_hit"; key: string; hit: BoardSearchHit };

export type PaletteKeyAction = "close" | "next" | "prev" | "execute" | "none";

export interface PaletteKeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export interface BuildPaletteArgs {
  actions: readonly ActionDescriptor[];
  boards: readonly BoardSummary[];
  searchHits: readonly BoardSearchHit[];
  query: string;
  isGuest: boolean;
}

function filterPaletteBoards(boards: readonly BoardSummary[], query: string): BoardSummary[] {
  const needle = query.trim().toLowerCase();
  const active = boards.filter((b) => !b.archived);
  if (!needle) return active.slice(0, 6);
  return active.filter(
    (b) =>
      b.title.toLowerCase().includes(needle) ||
      b.id.toLowerCase().includes(needle) ||
      b.tags.some((t) => t.toLowerCase().includes(needle)),
  );
}

/** Merge Rust actions, matching boards, and FTS5 hits into a flat list with actions prioritized first. */
export function buildPaletteItems(args: BuildPaletteArgs): PaletteItem[] {
  const items: PaletteItem[] = args.actions.map((action) => ({
    kind: "action",
    key: `action:${action.id}`,
    action,
  }));
  if (args.isGuest) return items;

  for (const board of filterPaletteBoards(args.boards, args.query)) {
    items.push({ kind: "board", key: `board:${board.id}`, board });
  }
  if (args.query.trim().length > 0) {
    for (const hit of args.searchHits) {
      items.push({ kind: "search_hit", key: `hit:${hit.board_id}`, hit });
    }
  }
  return items;
}

/** Step palette index with modular wrap-around. */
export function stepPaletteIndex(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return 0;
  const clamped = Math.max(0, Math.min(current, length - 1));
  return (clamped + delta + length) % length;
}

const DIRECT_PALETTE_KEYS: Record<string, PaletteKeyAction> = {
  Escape: "close",
  ArrowDown: "next",
  ArrowUp: "prev",
  Enter: "execute",
};

const CTRL_PALETTE_KEYS: Record<string, PaletteKeyAction> = {
  j: "next",
  n: "next",
  k: "prev",
  p: "prev",
};

const LIST_VIM_PALETTE_KEYS: Record<string, PaletteKeyAction> = {
  j: "next",
  k: "prev",
};

/** Resolve keyboard/Vim palette navigation while letting normal typing flow inside `<input>`. */
export function resolvePaletteKeyAction(ev: PaletteKeyInput, isInputFocused: boolean): PaletteKeyAction {
  const direct = DIRECT_PALETTE_KEYS[ev.key];
  if (direct) return direct;
  if (ev.metaKey || ev.altKey) return "none";
  if (ev.ctrlKey) return CTRL_PALETTE_KEYS[ev.key.toLowerCase()] ?? "none";
  return !isInputFocused ? (LIST_VIM_PALETTE_KEYS[ev.key] ?? "none") : "none";
}
