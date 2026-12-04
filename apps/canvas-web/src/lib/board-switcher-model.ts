import type { BoardSummary, FolderSummary } from "./boards-api.ts";
import { requireCanvasClientDelegates } from "./wasm/client-delegates.ts";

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
  { kind: "move"; delta: 1 | -1 } | { kind: "open" } | { kind: "escape" } | { kind: "none" };

export interface SwitcherKeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isButtonTarget?: boolean;
}

/** Parse a comma-separated tag list into unique trimmed tags via canonical Rust `canvas-client`. */
export function parseTagsInput(raw: string): string[] {
  return JSON.parse(requireCanvasClientDelegates().parseTagsInputJson(raw)) as string[];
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

interface BoardSwitcherQueryResponse {
  filtered: BoardSummary[];
  sections: BoardSection[];
  nextFolderFilter: FolderFilter;
}

function queryBoardSwitcherRust(
  boards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  opts: { query: string; folderFilter: FolderFilter; showArchived: boolean },
): BoardSwitcherQueryResponse {
  const raw = requireCanvasClientDelegates().queryBoardSwitcherJson(
    JSON.stringify({
      boards,
      folders,
      query: opts.query,
      folderFilter: opts.folderFilter,
      showArchived: opts.showArchived,
    }),
  );
  return JSON.parse(raw) as BoardSwitcherQueryResponse;
}

/** Filter boards by archived flag, selected folder scope, and search query via canonical Rust `canvas-client`. */
export function filterBoards(
  boards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  opts: { query: string; folderFilter: FolderFilter; showArchived: boolean },
): BoardSummary[] {
  return queryBoardSwitcherRust(boards, folders, opts).filtered;
}

/** Group filtered boards under folder headings plus an unfiled section via canonical Rust `canvas-client`. */
export function groupBoardsByFolder(
  filteredBoards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  folderFilter: FolderFilter,
): BoardSection[] {
  return queryBoardSwitcherRust(filteredBoards, folders, { query: "", folderFilter, showArchived: true }).sections;
}

/** Flatten grouped sections into linear row order matching keyboard navigation. */
export function flattenBoardRows(sections: readonly BoardSection[]): BoardSummary[] {
  const rows: BoardSummary[] = [];
  for (const section of sections) rows.push(...section.boards);
  return rows;
}

/** Wrap-around index stepping for list navigation. */
export function stepSwitcherIndex(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return 0;
  const clamped = Math.max(0, Math.min(current, length - 1));
  return (clamped + delta + length) % length;
}

const CTRL_NAV_MAP: Record<string, SwitcherNavAction> = {
  j: { kind: "move", delta: 1 },
  n: { kind: "move", delta: 1 },
  k: { kind: "move", delta: -1 },
  p: { kind: "move", delta: -1 },
};

const DIRECT_NAV_MAP: Record<string, SwitcherNavAction> = {
  ArrowDown: { kind: "move", delta: 1 },
  ArrowUp: { kind: "move", delta: -1 },
  Enter: { kind: "open" },
};

const LIST_VIM_MAP: Record<string, SwitcherNavAction> = {
  j: { kind: "move", delta: 1 },
  k: { kind: "move", delta: -1 },
};

/** Reset folder filter to `"all"` when its target folder no longer exists. */
export function resolveNextFolderFilter(current: FolderFilter, folders: readonly FolderSummary[]): FolderFilter {
  if (current.kind !== "folder") return current;
  return folders.some((f) => f.id === current.folderId) ? current : { kind: "all" };
}

function resolveNavKey(ev: SwitcherKeyInput, mode: SwitcherKeyMode): SwitcherNavAction {
  const direct = DIRECT_NAV_MAP[ev.key];
  if (direct) return direct;
  if (ev.metaKey || ev.altKey) return { kind: "none" };
  if (ev.ctrlKey) return CTRL_NAV_MAP[ev.key.toLowerCase()] ?? { kind: "none" };
  if (mode !== "list") return { kind: "none" };
  return LIST_VIM_MAP[ev.key] ?? { kind: "none" };
}

/** Resolve keyboard/Vim navigation action without breaking typing in inputs or native button Enter. */
export function resolveSwitcherKeyAction(ev: SwitcherKeyInput, mode: SwitcherKeyMode): SwitcherNavAction {
  if (ev.key === "Escape") return { kind: "escape" };
  if (mode === "form" || (ev.key === "Enter" && ev.isButtonTarget)) return { kind: "none" };
  return resolveNavKey(ev, mode);
}
