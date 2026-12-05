import type { BoardSummary, FolderSummary } from "./boards-api.ts";
import { type ListNavAction, type ListNavKeyInput, resolveListNavKey, stepListIndex } from "./list-nav-keys.ts";
import { staticCall } from "./wasm/client-delegates.ts";

export type SwitcherFormState =
  | { kind: "create_board"; title: string; folderId: string | null; tagsText: string }
  | { kind: "edit_board"; board: BoardSummary; title: string; folderId: string | null; tagsText: string }
  | { kind: "confirm_delete_board"; board: BoardSummary }
  | { kind: "create_folder"; name: string }
  | { kind: "rename_folder"; folder: FolderSummary; name: string }
  | { kind: "confirm_delete_folder"; folder: FolderSummary };

export type FolderFilter = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; folderId: string };

export type BoardSection =
  { kind: "folder"; folder: FolderSummary; boards: BoardSummary[] } | { kind: "unfiled"; boards: BoardSummary[] };

export type SwitcherKeyMode = "list" | "filter" | "form";

export type SwitcherNavAction =
  | { kind: "move"; delta: 1 | -1 }
  | { kind: "open" }
  | { kind: "toggle_archive" }
  | { kind: "escape" }
  | { kind: "none" };

export interface SwitcherKeyInput extends ListNavKeyInput {
  isButtonTarget?: boolean;
}

/** Parse a comma-separated tag list into unique trimmed tags via canonical Rust `canvas-client`. */
export function parseTagsInput(raw: string): string[] {
  return staticCall<string[]>("parse_tags_input", { raw });
}

/** Format tags into an editable comma-separated string. */
export function formatTagsInput(tags: readonly string[]): string {
  return tags.join(", ");
}

/** Build initial edit form state for a board. */
export function makeEditBoardForm(board: BoardSummary): SwitcherFormState {
  return {
    kind: "edit_board",
    board,
    title: board.title,
    folderId: board.parent_folder_id,
    tagsText: formatTagsInput(board.tags),
  };
}

/** Stable identity key for focusing the primary input only when switching form session/target. */
export function formFocusKey(form: SwitcherFormState): string {
  if (form.kind === "edit_board" || form.kind === "confirm_delete_board") return `${form.kind}:${form.board.id}`;
  if (form.kind === "rename_folder" || form.kind === "confirm_delete_folder") return `${form.kind}:${form.folder.id}`;
  return form.kind;
}

export interface BoardSwitcherQueryResult {
  filtered: BoardSummary[];
  sections: BoardSection[];
  archivedBoards: BoardSummary[];
  nextFolderFilter: FolderFilter;
}

/** Filter and partition boards into active folder/unfiled sections plus matching archived boards via Rust. */
export function queryBoardSwitcher(
  boards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  opts: { query: string; folderFilter: FolderFilter },
): BoardSwitcherQueryResult {
  return staticCall<BoardSwitcherQueryResult>("query_board_switcher", {
    request_json: JSON.stringify({
      boards,
      folders,
      query: opts.query,
      folderFilter: opts.folderFilter,
    }),
  });
}

/** Flatten active sections and optional visible archived boards into linear row order for keyboard nav. */
export function flattenBoardRows(
  sections: readonly BoardSection[],
  archivedBoards: readonly BoardSummary[] = [],
): BoardSummary[] {
  const rows: BoardSummary[] = [];
  for (const section of sections) rows.push(...section.boards);
  if (archivedBoards.length > 0) rows.push(...archivedBoards);
  return rows;
}

/** Wrap-around index stepping for list navigation. */
export const stepSwitcherIndex = stepListIndex;

const SWITCHER_ACTIONS: Record<ListNavAction, SwitcherNavAction> = {
  close: { kind: "escape" },
  next: { kind: "move", delta: 1 },
  prev: { kind: "move", delta: -1 },
  select: { kind: "open" },
  none: { kind: "none" },
};

/** Reset folder filter to `"all"` when its target folder no longer exists. */
export function resolveNextFolderFilter(current: FolderFilter, folders: readonly FolderSummary[]): FolderFilter {
  if (current.kind !== "folder") return current;
  return folders.some((f) => f.id === current.folderId) ? current : { kind: "all" };
}

/** Resolve keyboard/Vim navigation and archive shortcut without breaking typing in inputs or native button Enter. */
export function resolveSwitcherKeyAction(ev: SwitcherKeyInput, mode: SwitcherKeyMode): SwitcherNavAction {
  if (ev.key === "Escape") return { kind: "escape" };
  if (mode === "form" || (ev.key === "Enter" && ev.isButtonTarget)) return { kind: "none" };
  if (mode === "list" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.toLowerCase() === "a") {
    return { kind: "toggle_archive" };
  }
  return SWITCHER_ACTIONS[resolveListNavKey(ev, mode === "list")];
}
