import type { BoardSearchHit, BoardSummary } from "./boards-api.ts";
import { type ListNavKeyInput, resolveListNavKey, stepListIndex } from "./list-nav-keys.ts";
import type { ActionDescriptor } from "./wasm/types.ts";

export type PaletteItem =
  | { kind: "action"; key: string; action: ActionDescriptor }
  | { kind: "board"; key: string; board: BoardSummary }
  | { kind: "search_hit"; key: string; hit: BoardSearchHit };

export type PaletteKeyAction = "close" | "next" | "prev" | "execute" | "none";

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
export const stepPaletteIndex = stepListIndex;

/** Resolve keyboard/Vim palette navigation while letting normal typing flow inside `<input>`. */
export function resolvePaletteKeyAction(ev: ListNavKeyInput, isInputFocused: boolean): PaletteKeyAction {
  const action = resolveListNavKey(ev, !isInputFocused);
  return action === "select" ? "execute" : action;
}
