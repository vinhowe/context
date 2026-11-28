import type { BoardSummary, FolderSummary } from "./boards-api.ts";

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

/** Parse a comma-separated tag list into unique trimmed tags. */
export function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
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

function matchesBoardQuery(board: BoardSummary, needle: string): boolean {
  if (!needle) return true;
  if (board.title.toLowerCase().includes(needle)) return true;
  if (board.id.toLowerCase().includes(needle)) return true;
  return board.tags.some((t) => t.toLowerCase().includes(needle));
}

function matchesFolderFilter(board: BoardSummary, filter: FolderFilter, knownFolderIds: Set<string>): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "unfiled") {
    return board.parent_folder_id === null || !knownFolderIds.has(board.parent_folder_id);
  }
  return board.parent_folder_id === filter.folderId;
}

/** Filter boards by archived flag, selected folder scope, and search query. */
export function filterBoards(
  boards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  opts: { query: string; folderFilter: FolderFilter; showArchived: boolean },
): BoardSummary[] {
  const needle = opts.query.trim().toLowerCase();
  const knownIds = new Set(folders.map((f) => f.id));
  return boards.filter((board) => {
    if (!opts.showArchived && board.archived) return false;
    if (!matchesFolderFilter(board, opts.folderFilter, knownIds)) return false;
    return matchesBoardQuery(board, needle);
  });
}

function bucketBoardsByFolder(
  boards: readonly BoardSummary[],
  folderIds: Set<string>,
): { byFolder: Map<string, BoardSummary[]>; unfiled: BoardSummary[] } {
  const byFolder = new Map<string, BoardSummary[]>();
  const unfiled: BoardSummary[] = [];
  for (const board of boards) {
    const fid = board.parent_folder_id;
    if (fid && folderIds.has(fid)) {
      const bucket = byFolder.get(fid);
      if (bucket) bucket.push(board);
      else byFolder.set(fid, [board]);
    } else {
      unfiled.push(board);
    }
  }
  return { byFolder, unfiled };
}

function includesFolder(filter: FolderFilter, folderId: string): boolean {
  if (filter.kind === "unfiled") return false;
  return filter.kind !== "folder" || filter.folderId === folderId;
}

/** Group filtered boards under folder headings plus an unfiled section. */
export function groupBoardsByFolder(
  filteredBoards: readonly BoardSummary[],
  folders: readonly FolderSummary[],
  folderFilter: FolderFilter,
): BoardSection[] {
  const { byFolder, unfiled } = bucketBoardsByFolder(filteredBoards, new Set(folders.map((f) => f.id)));
  const sections: BoardSection[] = [];
  for (const folder of folders) {
    if (!includesFolder(folderFilter, folder.id)) continue;
    const list = byFolder.get(folder.id) ?? [];
    if (list.length > 0 || folderFilter.kind === "folder") {
      sections.push({ kind: "folder", folder, boards: list });
    }
  }
  if (unfiled.length > 0 && folderFilter.kind !== "folder") {
    sections.push({ kind: "unfiled", boards: unfiled });
  }
  return sections;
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
