import type {
  BoardMetaState,
  BoardSessionCallbacks,
  BoardSessionDeps,
  BoardSessionHooks,
  BoardSessionManager,
  SessionBridge,
  SessionRenderer,
  SessionSync,
  SwitchBoardOptions,
} from "./board-session-types.ts";
import { EMPTY_BOARD_META } from "./board-session-types.ts";
import {
  listenPopState,
  pickFallbackBoard,
  readBoardIdFromUrl,
  resolveBoardTitle,
  writeBoardIdToUrl,
} from "./board-session-url.ts";
import type { ResolvedBootSession } from "./guest.ts";
import { canvasCallVoid } from "./wasm/client-delegates.ts";

export {
  type BoardMetaState,
  type BoardSessionCallbacks,
  type BoardSessionDeps,
  type BoardSessionHooks,
  type BoardSessionManager,
  EMPTY_BOARD_META,
  listenPopState,
  pickFallbackBoard,
  readBoardIdFromUrl,
  type SessionBridge,
  type SessionRenderer,
  type SessionSync,
  writeBoardIdToUrl,
};

const MAX_GPU_RECOVERIES_IN_WINDOW = 3;
const GPU_RECOVERY_WINDOW_MS = 30_000;
const GPU_RECOVERY_BACKOFF_MS = [150, 500, 1500] as const;

class BoardSessionController<
  TBridge extends SessionBridge,
  TRenderer extends SessionRenderer,
  TSync extends SessionSync,
> implements BoardSessionManager {
  private readonly deps: BoardSessionDeps<TBridge, TRenderer, TSync>;
  private readonly hooks: BoardSessionHooks<TBridge, TRenderer, TSync>;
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
  private recoveringRenderer = false;
  private recoveryTimestamps: number[] = [];
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelRecoveryWait: (() => void) | null = null;
  private disposed = false;

  constructor(deps: BoardSessionDeps<TBridge, TRenderer, TSync>, hooks: BoardSessionHooks<TBridge, TRenderer, TSync>) {
    this.deps = deps;
    this.hooks = hooks;
  }

  getActiveBoardId(): string {
    return this.activeBoardId;
  }

  private async initRenderer(el: HTMLCanvasElement): Promise<TRenderer | null> {
    try {
      const renderer = await this.deps.createRenderer(el);
      if (this.isDisposed()) {
        renderer.dispose();
        return null;
      }
      renderer.setOnDeviceLost?.((reason) => {
        void this.handleRendererDeviceLost(reason);
      });
      return renderer;
    } catch (err) {
      if (!this.isDisposed()) this.hooks.onRendererError?.(err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  private claimRecoveryAttempt(reason: string): number | null {
    const now = Date.now();
    this.recoveryTimestamps = this.recoveryTimestamps.filter((ts) => now - ts < GPU_RECOVERY_WINDOW_MS);
    const attempt = this.recoveryTimestamps.length;
    if (attempt >= MAX_GPU_RECOVERIES_IN_WINDOW) {
      this.dropRenderer();
      this.hooks.onRendererError?.(`WebGPU device lost repeatedly: ${reason}`);
      return null;
    }
    this.recoveryTimestamps.push(now);
    return attempt;
  }

  private dropRenderer(): void {
    this.renderer?.dispose();
    this.renderer = null;
    this.publishResources();
  }

  private currentCanvasEl(): HTMLCanvasElement | null {
    return this.canvasEl;
  }

  private waitRecoveryBackoff(attempt: number): Promise<void> {
    const delayMs = this.deps.gpuRecoveryDelayMs?.(attempt) ?? GPU_RECOVERY_BACKOFF_MS[attempt] ?? 1500;
    if (delayMs <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        if (this.recoveryTimer !== null) {
          clearTimeout(this.recoveryTimer);
          this.recoveryTimer = null;
        }
        if (this.cancelRecoveryWait === finish) this.cancelRecoveryWait = null;
        resolve();
      };
      this.cancelRecoveryWait = finish;
      this.recoveryTimer = setTimeout(finish, delayMs);
    });
  }

  private async handleRendererDeviceLost(reason: string): Promise<void> {
    if (this.isDisposed() || this.recoveringRenderer || !this.currentCanvasEl()) return;
    const attempt = this.claimRecoveryAttempt(reason);
    if (attempt === null) return;
    this.recoveringRenderer = true;
    try {
      this.dropRenderer();
      await this.waitRecoveryBackoff(attempt);
      const el = this.currentCanvasEl();
      if (this.isDisposed() || !el) return;
      const next = await this.initRenderer(el);
      if (!next || this.isDisposed()) return;
      this.renderer = next;
      this.publishResources();
      this.hooks.onRendererRecovered?.();
    } finally {
      this.recoveringRenderer = false;
    }
  }

  async start(el: HTMLCanvasElement): Promise<boolean> {
    this.canvasEl = el;
    const resolved = await this.deps.resolveSession();
    if (this.isDisposed()) return false;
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
      this.hooks.onMetadataChanged({
        boards,
        folders,
        currentTitle,
      });
    } catch {
      // Standalone WASM / offline mode without workspace API.
    }
  }

  destroy(): void {
    this.disposed = true;
    this.canvasEl = null;
    if (this.cancelRecoveryWait) {
      this.cancelRecoveryWait();
      this.cancelRecoveryWait = null;
    } else if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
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
    if (this.isDisposed() || deletedId !== this.activeBoardId || !this.boot) return;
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
    const isCurrent = (): boolean => !this.isDisposed() && boardId === this.activeBoardId;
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
