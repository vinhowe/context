import type { BoardArchiveNotice } from "./board-archive.ts";
import type { BoardSummary, FolderSummary } from "./boards-api.ts";
import type { GuestAuthError, ResolvedBootSession } from "./guest.ts";
import type { ToolMode } from "./input.ts";
import type { SyncStatus } from "./sync.ts";

export interface SessionRenderer {
  setOnDeviceLost?(cb: ((reason: string) => void) | null): void;
  dispose(): void;
}

export interface SessionBridge {
  readonly canvas: {
    callJson(reqJson: string): string;
  };
  dispose(): void;
}

export interface SessionSync {
  start(): void;
  dispose(): void;
}

export interface BoardSessionCallbacks {
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
  onAuthError: (reason: GuestAuthError) => void;
  onBoardDeleted: () => void;
  onBoardTitle?: (title: string) => void;
}

export interface BoardSessionDeps<
  TBridge extends SessionBridge = SessionBridge,
  TRenderer extends SessionRenderer = SessionRenderer,
  TSync extends SessionSync = SessionSync,
> {
  resolveSession: () => Promise<ResolvedBootSession>;
  setGuestMode: (isGuest: boolean) => void;
  createRenderer: (el: HTMLCanvasElement) => Promise<TRenderer>;
  createBridge: (boardId: string) => Promise<TBridge>;
  loadPrefs: () => Promise<string | null>;
  createSync: (
    bridge: TBridge,
    boardId: string,
    callbacks: BoardSessionCallbacks,
    opts: { isGuest: boolean; displayName: string | null },
  ) => TSync;
  listBoards: (opts?: { includeArchived?: boolean }) => Promise<BoardSummary[]>;
  listFolders: () => Promise<FolderSummary[]>;
  createBoard: (input?: { title?: string }) => Promise<BoardSummary>;
  writeUrlBoardId?: (boardId: string, replace: boolean) => void;
  listenPopState?: (onChange: (boardId: string) => void) => () => void;
  gpuRecoveryDelayMs?: (attempt: number) => number;
}

export interface BoardSessionHooks<
  TBridge extends SessionBridge = SessionBridge,
  TRenderer extends SessionRenderer = SessionRenderer,
  TSync extends SessionSync = SessionSync,
> {
  getToolMode: () => ToolMode;
  onSessionResolved: (boot: ResolvedBootSession) => void;
  onResourcesChanged: (res: { bridge: TBridge | null; renderer: TRenderer | null; sync: TSync | null }) => void;
  onBoardReady: () => void;
  onMetadataChanged: (meta: { boards: BoardSummary[]; folders: FolderSummary[]; currentTitle: string }) => void;
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
  onBoardDeletedNotice: (fallbackTitle: string) => void;
  onRendererError?: (message: string) => void;
  onRendererRecovered?: () => void;
  resetOverlays: () => void;
  resetInput: () => void;
}

export interface SwitchBoardOptions {
  updateHistory?: boolean;
  replaceHistory?: boolean;
}

export interface BoardMetaState {
  boards: BoardSummary[];
  folders: FolderSummary[];
  title: string;
  deletedNotice: string | null;
  archiveNotice: BoardArchiveNotice | null;
  gpuError: string | null;
}

export const EMPTY_BOARD_META: BoardMetaState = {
  boards: [],
  folders: [],
  title: "Home",
  deletedNotice: null,
  archiveNotice: null,
  gpuError: null,
};

export interface BoardSessionManager {
  start: (el: HTMLCanvasElement) => Promise<boolean>;
  switchBoard: (boardId: string, opts?: SwitchBoardOptions) => Promise<boolean>;
  handleDeletedBoard: (deletedId: string) => Promise<void>;
  refreshMetadata: () => Promise<void>;
  getActiveBoardId: () => string;
  destroy: () => void;
}
