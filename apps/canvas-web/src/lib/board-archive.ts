import { pickFallbackBoard } from "./board-session-url.ts";
import { type BoardSummary, updateBoard } from "./boards-api.ts";
import type { ActionDescriptor } from "./wasm/types.ts";

export const BOARD_ARCHIVE_ACTION_ID = "board.archive";
export const BOARD_UNARCHIVE_ACTION_ID = "board.unarchive";
const ARCHIVE_NOTICE_TTL_MS = 8_000;

export interface BoardArchiveNotice {
  boardId: string;
  title: string;
  archived: boolean;
  switchedFromActive: boolean;
}

export interface BoardArchiveDeps {
  updateBoard: (id: string, input: { archived: boolean }) => Promise<BoardSummary>;
  switchBoard: (boardId: string) => Promise<boolean> | void;
  refreshMetadata: () => Promise<void>;
}

export interface BoardArchiveOutcome {
  notice: BoardArchiveNotice | null;
  switchedToBoardId: string | null;
}

export interface BoardArchivePaletteOptions {
  query: string;
  isGuest: boolean;
  readOnly: boolean;
  activeBoard: BoardSummary | null;
}

const DEFAULT_ARCHIVE_DEPS: Pick<BoardArchiveDeps, "updateBoard"> = {
  updateBoard: (id, input) => updateBoard(id, input),
};

/** Return true if a command palette action ID toggles board archive state. */
export function isBoardArchiveActionId(actionId: string): boolean {
  return actionId === BOARD_ARCHIVE_ACTION_ID || actionId === BOARD_UNARCHIVE_ACTION_ID;
}

function matchesArchiveQuery(query: string, archived: boolean): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const terms = archived
    ? [BOARD_UNARCHIVE_ACTION_ID, "unarchive board", "restore board", "boards"]
    : [BOARD_ARCHIVE_ACTION_ID, "archive board", "boards"];
  return terms.some((t) => t.includes(needle));
}

/** Build the owner-only Command Palette action for archiving or restoring the active board. */
export function buildBoardArchivePaletteActions(opts: BoardArchivePaletteOptions): ActionDescriptor[] {
  if (opts.isGuest || !opts.activeBoard) return [];
  const archived = opts.activeBoard.archived;
  if (!matchesArchiveQuery(opts.query, archived)) return [];
  return [
    {
      id: archived ? BOARD_UNARCHIVE_ACTION_ID : BOARD_ARCHIVE_ACTION_ID,
      copy_id: archived ? "boards.unarchive_current" : "boards.archive_current",
      fallback_title: archived ? "Unarchive board" : "Archive board",
      category: "Boards",
      shortcut: null,
      enabled: !opts.readOnly,
      disabled_reason_copy_id: null,
      check: null,
    },
  ];
}

/** Toggle a board's archived flag, switching to a fallback active board when archiving the current one. */
export async function performBoardArchiveToggle(
  board: BoardSummary,
  activeBoardId: string,
  boards: readonly BoardSummary[],
  deps: Partial<Pick<BoardArchiveDeps, "updateBoard">> & Omit<BoardArchiveDeps, "updateBoard">,
): Promise<BoardArchiveOutcome> {
  const nextArchived = !board.archived;
  const doUpdate = deps.updateBoard ?? DEFAULT_ARCHIVE_DEPS.updateBoard;
  await doUpdate(board.id, { archived: nextArchived });

  if (nextArchived && board.id === activeBoardId) {
    const fallback = pickFallbackBoard(boards, board.id);
    if (fallback) {
      await deps.switchBoard(fallback.id);
      return {
        notice: { boardId: board.id, title: board.title, archived: true, switchedFromActive: true },
        switchedToBoardId: fallback.id,
      };
    }
    await deps.refreshMetadata();
    return { notice: null, switchedToBoardId: null };
  }

  await deps.refreshMetadata();
  return {
    notice: { boardId: board.id, title: board.title, archived: nextArchived, switchedFromActive: false },
    switchedToBoardId: null,
  };
}

/** Reverse a recent archive or restore action and switch back if it moved away from the active board. */
export async function performUndoArchiveNotice(
  notice: BoardArchiveNotice,
  deps: Partial<Pick<BoardArchiveDeps, "updateBoard">> & Omit<BoardArchiveDeps, "updateBoard">,
): Promise<void> {
  const doUpdate = deps.updateBoard ?? DEFAULT_ARCHIVE_DEPS.updateBoard;
  await doUpdate(notice.boardId, { archived: !notice.archived });
  if (notice.switchedFromActive && notice.archived) {
    await deps.switchBoard(notice.boardId);
    return;
  }
  await deps.refreshMetadata();
}

export interface BoardArchiveControllerDeps {
  getActiveBoardId: () => string;
  getBoards: () => readonly BoardSummary[];
  getNotice: () => BoardArchiveNotice | null;
  setNotice: (notice: BoardArchiveNotice | null) => void;
  closeSwitcher: () => void;
  switchBoard: (boardId: string) => Promise<boolean> | void;
  refreshMetadata: () => Promise<void>;
}

export interface BoardArchiveController {
  toggleBoard: (board: BoardSummary) => Promise<void>;
  toggleActiveBoard: () => Promise<void>;
  undo: () => Promise<void>;
  dismiss: () => void;
  dispose: () => void;
}

/** Stateful notice-timer & action coordinator for archiving/restoring boards in a session. */
export function createBoardArchiveController(deps: BoardArchiveControllerDeps): BoardArchiveController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const showNotice = (notice: BoardArchiveNotice | null): void => {
    clearTimer();
    deps.setNotice(notice);
    if (!notice) return;
    timer = setTimeout(() => {
      timer = null;
      deps.setNotice(null);
    }, ARCHIVE_NOTICE_TTL_MS);
  };

  const toggleBoard = async (board: BoardSummary): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const archivingActive = !board.archived && board.id === deps.getActiveBoardId();
      if (archivingActive) deps.closeSwitcher();
      const outcome = await performBoardArchiveToggle(board, deps.getActiveBoardId(), deps.getBoards(), {
        switchBoard: deps.switchBoard,
        refreshMetadata: deps.refreshMetadata,
      });
      showNotice(outcome.notice);
    } finally {
      busy = false;
    }
  };

  return {
    toggleBoard,
    toggleActiveBoard: async () => {
      const active = deps.getBoards().find((b) => b.id === deps.getActiveBoardId());
      if (active) await toggleBoard(active);
    },
    undo: async () => {
      const notice = deps.getNotice();
      if (!notice || busy) return;
      busy = true;
      showNotice(null);
      try {
        await performUndoArchiveNotice(notice, {
          switchBoard: deps.switchBoard,
          refreshMetadata: deps.refreshMetadata,
        });
      } finally {
        busy = false;
      }
    },
    dismiss: () => showNotice(null),
    dispose: clearTimer,
  };
}
