import type { BoardArchiveNotice } from "./board-archive.ts";
import type { BoardSummary, FolderSummary } from "./boards-api.ts";
import { getVirtualStressBoardTitle, isVirtualStressBoardId } from "./dev-stress-board.ts";
import { type BoundedRecoveryScheduler, createBoundedRecoveryScheduler } from "./gpu/webgpu-helpers.ts";
import type { GuestAuthError, ResolvedBootSession } from "./guest.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import type { ToolMode } from "./input.ts";
import type { SyncStatus } from "./sync.ts";
import { canvasCallVoid, staticCall } from "./wasm/client-delegates.ts";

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

interface SwitchBoardOptions {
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

const LAST_BOARD_STORAGE_KEY = "canvas:last-board-id";

function readStoredBoardId(): string | null {
  try {
    const val = window.localStorage.getItem(LAST_BOARD_STORAGE_KEY)?.trim() ?? "";
    return val !== "" ? val : null;
  } catch {
    return null;
  }
}

function writeStoredBoardId(boardId: string): void {
  try {
    window.localStorage.setItem(LAST_BOARD_STORAGE_KEY, boardId);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/** Read `?board=<id>` from query string (or stored board ID when embedded), defaulting to `"home"`. */
export function readBoardIdFromUrl(search?: string): string {
  const host = getCanvasHostConfig();
  if (!host.syncUrl && search === undefined) {
    // When embedded with an explicit board ID from the host pane, honor it over stale localStorage.
    if (host.embedded && host.initialBoardId && host.initialBoardId !== "home") {
      return host.initialBoardId;
    }
    return readStoredBoardId() ?? host.initialBoardId;
  }
  const raw = search ?? (typeof window !== "undefined" ? window.location.search : "");
  const val = new URLSearchParams(raw).get("board")?.trim();
  if (!val) return host.initialBoardId;
  return val;
}

/** Update `?board=<id>` in browser history (or localStorage when `syncUrl` is false). */
export function writeBoardIdToUrl(boardId: string, replace = false): void {
  if (typeof window === "undefined") return;
  if (!getCanvasHostConfig().syncUrl) {
    if (!isVirtualStressBoardId(boardId)) writeStoredBoardId(boardId);
    return;
  }
  const url = new URL(window.location.href);
  if (!replace && url.searchParams.get("board") === boardId) return;
  url.searchParams.set("board", boardId);
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

/** Listen for browser `popstate` events and emit the target `?board=` id (no-op when `syncUrl` is false). */
export function listenPopState(onBoardChange: (boardId: string) => void): () => void {
  if (typeof window === "undefined" || !getCanvasHostConfig().syncUrl) return () => undefined;
  const handler = (): void => onBoardChange(readBoardIdFromUrl(window.location.search));
  window.addEventListener("popstate", handler);
  return () => window.removeEventListener("popstate", handler);
}

/** Pick the first non-archived remaining board (excluding `deletedId`) via canonical Rust `canvas-client`. */
export function pickFallbackBoard(
  boards: readonly BoardSummary[],
  deletedId: string,
): { id: string; title: string } | null {
  const found = staticCall<BoardSummary | null>("pick_fallback_board", {
    boards_json: JSON.stringify(boards),
    deleted_id: deletedId,
  });
  return found ? { id: found.id, title: found.title } : null;
}

/** Resolve a board title for HUD display with a clean fallback when metadata has not loaded. */
function resolveBoardTitle(boards: readonly BoardSummary[], boardId: string): string {
  const virtualTitle = getVirtualStressBoardTitle(boardId);
  if (virtualTitle) return virtualTitle;
  const fallback = boardId === "home" ? "Home" : boardId;
  return boards.find((b) => b.id === boardId)?.title ?? fallback;
}

class BoardSessionController<
  TBridge extends SessionBridge,
  TRenderer extends SessionRenderer,
  TSync extends SessionSync,
> implements BoardSessionManager {
  private readonly deps: BoardSessionDeps<TBridge, TRenderer, TSync>;
  private readonly hooks: BoardSessionHooks<TBridge, TRenderer, TSync>;
  private readonly recovery: BoundedRecoveryScheduler;
  private canvasEl: HTMLCanvasElement | null = null;
  private boot: ResolvedBootSession | null = null;
  private bridge: TBridge | null = null;
  private renderer: TRenderer | null = null;
  private sync: TSync | null = null;
  private activeBoardId = "home";
  private lastKnownTitle: string | null = null;
  private switchGen = 0;
  private switchAbort: AbortController | null = null;
  private unsubPopState: (() => void) | null = null;
  private readonly handlingDeletes = new Set<string>();
  private disposed = false;

  constructor(deps: BoardSessionDeps<TBridge, TRenderer, TSync>, hooks: BoardSessionHooks<TBridge, TRenderer, TSync>) {
    this.deps = deps;
    this.hooks = hooks;
    this.recovery = createBoundedRecoveryScheduler<TRenderer>({
      delayMs: deps.gpuRecoveryDelayMs,
      canRecover: () => !this.disposed && this.canvasEl !== null,
      onLost: () => this.dropRenderer(),
      onExhausted: (reason) => {
        this.hooks.onRendererError?.(`WebGPU device lost repeatedly: ${reason}`);
      },
      recover: () => (this.canvasEl ? this.initRenderer(this.canvasEl) : Promise.resolve(null)),
      disposeRecovered: (next) => next.dispose(),
      onRecovered: (next) => {
        this.renderer = next;
        this.publishResources();
        this.hooks.onRendererRecovered?.();
      },
    });
  }

  getActiveBoardId(): string {
    return this.activeBoardId;
  }

  private async initRenderer(el: HTMLCanvasElement): Promise<TRenderer | null> {
    try {
      const renderer = await this.deps.createRenderer(el);
      if (this.disposed) {
        renderer.dispose();
        return null;
      }
      renderer.setOnDeviceLost?.((reason) => {
        void this.recovery.trigger(reason);
      });
      return renderer;
    } catch (err) {
      if (!this.disposed) this.hooks.onRendererError?.(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  private dropRenderer(): void {
    this.renderer?.dispose();
    this.renderer = null;
    this.publishResources();
  }

  async start(el: HTMLCanvasElement): Promise<boolean> {
    this.canvasEl = el;
    const resolved = await this.deps.resolveSession();
    if (this.disposed) return false;
    this.boot = resolved;
    this.activeBoardId = resolved.boardId;
    this.hooks.onSessionResolved(resolved);
    this.deps.setGuestMode(resolved.isGuest);
    if (resolved.guestError) return false;

    const renderer = await this.initRenderer(el);
    if (!renderer) return false;
    this.renderer = renderer;
    this.publishResources();

    const ok = await this.loadBoard(resolved.boardId, { updateHistory: false });
    if (!ok || this.isDisposed()) return false;
    if (!resolved.isGuest) {
      const subscribe = this.deps.listenPopState ?? listenPopState;
      this.unsubPopState = subscribe((nextId) => {
        if (nextId !== this.activeBoardId) void this.loadBoard(nextId, { updateHistory: true, replaceHistory: true });
      });
    }
    return true;
  }

  switchBoard(boardId: string, opts: SwitchBoardOptions = {}): Promise<boolean> {
    if (this.isDisposed() || this.boot?.isGuest) return Promise.resolve(false);
    return this.loadBoard(boardId, {
      updateHistory: opts.updateHistory ?? true,
      replaceHistory: opts.replaceHistory ?? false,
    });
  }

  async refreshMetadata(): Promise<void> {
    if (this.isDisposed() || this.boot?.isGuest) return;
    try {
      const [boards, folders] = await Promise.all([
        this.deps.listBoards({ includeArchived: true }),
        this.deps.listFolders(),
      ]);
      if (this.isDisposed() || this.boot?.isGuest) return;
      const currentTitle = resolveBoardTitle(boards, this.activeBoardId);
      this.lastKnownTitle = currentTitle;
      this.hooks.onMetadataChanged({ boards, folders, currentTitle });
    } catch {
      // Standalone WASM / offline mode without workspace API.
    }
  }

  destroy(): void {
    this.disposed = true;
    this.canvasEl = null;
    this.recovery.dispose();
    this.switchAbort?.abort();
    this.switchAbort = null;
    this.unsubPopState?.();
    this.unsubPopState = null;
    this.teardownBoard();
    this.renderer?.dispose();
    this.renderer = null;
    this.publishResources();
  }

  private isDisposed(): boolean {
    return this.disposed;
  }

  private publishResources(): void {
    this.hooks.onResourcesChanged({ bridge: this.bridge, renderer: this.renderer, sync: this.sync });
  }

  private teardownBoard(): void {
    this.hooks.resetOverlays();
    this.hooks.resetInput();
    this.sync?.dispose();
    this.sync = null;
    this.bridge?.dispose();
    this.bridge = null;
    this.publishResources();
  }

  private isActiveDeleteValid(deletedId: string, startGen: number): boolean {
    return !this.disposed && deletedId === this.activeBoardId && this.switchGen === startGen;
  }

  private teardownDeletedState(): void {
    this.teardownBoard();
    this.activeBoardId = "";
    if (!this.boot) return;
    this.boot = { ...this.boot, boardId: "" };
    this.hooks.onSessionResolved(this.boot);
  }

  private async resolveFallbackAfterDelete(
    deletedId: string,
    startGen: number,
  ): Promise<{ id: string; title: string } | null> {
    try {
      const remaining = await this.deps.listBoards({ includeArchived: false });
      if (!this.isActiveDeleteValid(deletedId, startGen)) return null;
      const picked = pickFallbackBoard(remaining, deletedId);
      if (picked) return picked;
    } catch {
      if (!this.isActiveDeleteValid(deletedId, startGen)) return null;
    }
    try {
      const created = await this.deps.createBoard({ title: "Home" });
      if (!this.isActiveDeleteValid(deletedId, startGen)) return null;
      return { id: created.id, title: created.title };
    } catch {
      if (this.isActiveDeleteValid(deletedId, startGen)) this.teardownDeletedState();
      return null;
    }
  }

  async handleDeletedBoard(deletedId: string): Promise<void> {
    if (this.disposed || deletedId !== this.activeBoardId || !this.boot) return;
    if (this.handlingDeletes.has(deletedId)) return;
    if (this.boot.isGuest) {
      this.teardownBoard();
      this.boot = { ...this.boot, guestError: "revoked" };
      this.hooks.onSessionResolved(this.boot);
      return;
    }
    this.handlingDeletes.add(deletedId);
    const startGen = this.switchGen;
    try {
      const fallback = await this.resolveFallbackAfterDelete(deletedId, startGen);
      if (!fallback) return;
      const switched = await this.loadBoard(fallback.id, { updateHistory: true, replaceHistory: true });
      if (switched) this.hooks.onBoardDeletedNotice(fallback.title);
    } finally {
      this.handlingDeletes.delete(deletedId);
    }
  }

  private buildSyncCallbacks(boardId: string): BoardSessionCallbacks {
    const isCurrent = (): boolean => !this.disposed && boardId === this.activeBoardId;
    return {
      onStatusChange: (status, pending) => {
        if (isCurrent()) this.hooks.onStatusChange(status, pending);
      },
      onRemoteUpdate: () => {
        if (isCurrent()) this.hooks.onRemoteUpdate();
      },
      onAuthError: (reason) => {
        if (!isCurrent() || !this.boot) return;
        this.boot = { ...this.boot, guestError: reason };
        this.hooks.onSessionResolved(this.boot);
      },
      onBoardDeleted: () => void this.handleDeletedBoard(boardId),
      onBoardTitle: (title) => {
        if (!isCurrent()) return;
        const prev = this.lastKnownTitle;
        this.lastKnownTitle = title;
        if (this.boot?.isGuest) {
          this.hooks.onMetadataChanged({ boards: [], folders: [], currentTitle: title });
        } else if (prev !== null && prev !== title) {
          void this.refreshMetadata();
        }
      },
    };
  }

  private shouldAbortLoad(ac: AbortController, gen: number): boolean {
    return this.disposed || ac.signal.aborted || gen !== this.switchGen;
  }

  private applyBoardInit(nextBridge: TBridge, savedPrefs: string | null, readOnly: boolean): void {
    if (savedPrefs) canvasCallVoid(nextBridge.canvas, "apply_tool_prefs", { prefs_json: savedPrefs });
    canvasCallVoid(nextBridge.canvas, "set_read_only", { read_only: readOnly });
    canvasCallVoid(nextBridge.canvas, "set_tool_mode", { mode: readOnly ? "hand" : this.hooks.getToolMode() });
  }

  private async loadBoard(targetId: string, opts: SwitchBoardOptions): Promise<boolean> {
    const cleanId = targetId.trim() || "home";
    const boot = this.boot;
    if (this.disposed || !boot) return false;
    const gen = ++this.switchGen;
    this.switchAbort?.abort();
    const ac = new AbortController();
    this.switchAbort = ac;

    this.teardownBoard();

    let nextBridge: TBridge | null = null;
    try {
      const [bridge, savedPrefs] = await Promise.all([
        this.deps.createBridge(cleanId),
        this.deps.loadPrefs().catch(() => null),
      ]);
      nextBridge = bridge;
      if (this.shouldAbortLoad(ac, gen)) {
        nextBridge.dispose();
        return false;
      }
      this.applyBoardInit(nextBridge, savedPrefs, boot.readOnly);
      this.activateBoard(cleanId, nextBridge, opts);
      return true;
    } catch (err) {
      console.error("[canvas] Failed to load board:", cleanId, err);
      nextBridge?.dispose();
      return false;
    }
  }

  private activateBoard(cleanId: string, nextBridge: TBridge, opts: SwitchBoardOptions): void {
    if (!this.boot) return;
    const nextSync = this.deps.createSync(nextBridge, cleanId, this.buildSyncCallbacks(cleanId), {
      isGuest: this.boot.isGuest,
      displayName: this.boot.nickname,
    });
    this.bridge = nextBridge;
    this.sync = nextSync;
    this.activeBoardId = cleanId;
    this.lastKnownTitle = null;
    this.boot = { ...this.boot, boardId: cleanId };
    this.hooks.onSessionResolved(this.boot);
    getCanvasHostConfig().paletteHost?.onBoardChange?.(cleanId);
    this.publishResources();
    nextSync.start();

    const writeUrl = this.deps.writeUrlBoardId ?? writeBoardIdToUrl;
    if (opts.updateHistory !== false) writeUrl(cleanId, opts.replaceHistory ?? false);
    this.hooks.onBoardReady();
    if (this.boot.isGuest) {
      this.hooks.onMetadataChanged({ boards: [], folders: [], currentTitle: "" });
    } else {
      void this.refreshMetadata();
    }
  }
}

/** Create the board session lifecycle controller (boot, switch, teardown, URL sync, 4004 recovery). */
export function createBoardSessionManager<
  TBridge extends SessionBridge = SessionBridge,
  TRenderer extends SessionRenderer = SessionRenderer,
  TSync extends SessionSync = SessionSync,
>(
  deps: BoardSessionDeps<TBridge, TRenderer, TSync>,
  hooks: BoardSessionHooks<TBridge, TRenderer, TSync>,
): BoardSessionManager {
  return new BoardSessionController(deps, hooks);
}
