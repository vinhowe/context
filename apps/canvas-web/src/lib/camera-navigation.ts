import type { CanvasBridge } from "./wasm/bridge.ts";
import { canvasCall } from "./wasm/client-delegates.ts";

export interface SavedBoardCamera {
  readonly originX: number;
  readonly originY: number;
  readonly zoom: number;
  readonly updatedAtMs: number;
}

export interface CameraStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "context.canvas.board_cameras.v1";
const MAX_SAVED_BOARDS = 64;

function defaultStorage(): CameraStorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function isFinitePositive(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

function isFiniteNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function parseCameraEntry(raw: unknown): SavedBoardCamera | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isFiniteNum(r.originX) || !isFiniteNum(r.originY) || !isFinitePositive(r.zoom)) return null;
  return {
    originX: r.originX,
    originY: r.originY,
    zoom: r.zoom,
    updatedAtMs: isFiniteNum(r.updatedAtMs) ? r.updatedAtMs : 0,
  };
}

function readCameraMap(storage: CameraStorageLike | null): Record<string, SavedBoardCamera> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, SavedBoardCamera> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const entry = id ? parseCameraEntry(value) : null;
      if (entry) out[id] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

/** Load the last persisted camera for `boardId`, or `null` on first open. */
export function loadSavedBoardCamera(
  boardId: string,
  storage: CameraStorageLike | null = defaultStorage(),
): SavedBoardCamera | null {
  const cleanId = boardId.trim();
  return cleanId ? (readCameraMap(storage)[cleanId] ?? null) : null;
}

/** Persist the camera for `boardId` in a bounded LRU map (silently ignoring storage errors). */
export function saveBoardCamera(
  boardId: string,
  camera: { originX: number; originY: number; zoom: number },
  storage: CameraStorageLike | null = defaultStorage(),
  nowMs: number = Date.now(),
): void {
  const cleanId = boardId.trim();
  const entry = parseCameraEntry({ ...camera, updatedAtMs: nowMs });
  if (!cleanId || !storage || !entry) return;
  const map = readCameraMap(storage);
  map[cleanId] = entry;
  const entries = Object.entries(map);
  if (entries.length > MAX_SAVED_BOARDS) {
    entries.sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs);
    entries.length = MAX_SAVED_BOARDS;
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore private-mode / quota storage failures.
  }
}

export interface BoardCameraNavigatorDeps {
  getBridge: () => CanvasBridge | null;
  getViewportSize: () => { width: number; height: number };
  onCameraRestored: () => void;
  storage?: CameraStorageLike | null;
}

export interface BoardCameraNavigator {
  onBoardActivated(boardId: string): void;
  onContentHydrated(): void;
  onUserCameraMoved(): void;
  persistCurrentCamera(): void;
  dispose(): void;
}

interface SavedSnapshot {
  boardId: string;
  originX: number;
  originY: number;
  zoom: number;
}

function isSameCamera(a: SavedSnapshot | null, b: SavedSnapshot): boolean {
  if (!a || a.boardId !== b.boardId) return false;
  return (
    Math.abs(a.originX - b.originX) < 0.5 && Math.abs(a.originY - b.originY) < 0.5 && Math.abs(a.zoom - b.zoom) < 0.0005
  );
}

class BoardCameraNavigatorImpl implements BoardCameraNavigator {
  private readonly deps: BoardCameraNavigatorDeps;
  private readonly storage: CameraStorageLike | null;
  private activeBoardId = "";
  private needsInitialAutoFit = false;
  private userMovedCamera = false;
  private lastSaved: SavedSnapshot | null = null;

  constructor(deps: BoardCameraNavigatorDeps) {
    this.deps = deps;
    this.storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  }

  onBoardActivated(boardId: string): void {
    const cleanId = boardId.trim();
    if (!cleanId) return;
    if (this.activeBoardId && this.activeBoardId !== cleanId) this.persistCurrentCamera();
    this.activeBoardId = cleanId;
    this.userMovedCamera = false;
    if (this.restoreSavedCamera(cleanId)) return;
    this.needsInitialAutoFit = true;
    this.tryInitialAutoFit();
  }

  onContentHydrated(): void {
    this.tryInitialAutoFit();
  }

  onUserCameraMoved(): void {
    this.userMovedCamera = true;
    this.needsInitialAutoFit = false;
  }

  persistCurrentCamera(): void {
    const bridge = this.deps.getBridge();
    if (!bridge || !this.activeBoardId || this.needsInitialAutoFit) return;
    const snap: SavedSnapshot = {
      boardId: this.activeBoardId,
      originX: bridge.canvas.cameraOriginX(),
      originY: bridge.canvas.cameraOriginY(),
      zoom: bridge.canvas.cameraZoom(),
    };
    if (isSameCamera(this.lastSaved, snap)) return;
    saveBoardCamera(this.activeBoardId, snap, this.storage);
    this.lastSaved = snap;
  }

  dispose(): void {
    this.persistCurrentCamera();
    this.activeBoardId = "";
    this.needsInitialAutoFit = false;
  }

  private restoreSavedCamera(boardId: string): boolean {
    const saved = loadSavedBoardCamera(boardId, this.storage);
    const bridge = this.deps.getBridge();
    if (!saved || !bridge) return false;
    this.needsInitialAutoFit = false;
    const ok = canvasCall<boolean>(
      bridge.canvas,
      "set_camera",
      { origin_x: saved.originX, origin_y: saved.originY, zoom: saved.zoom },
      false,
    );
    if (ok) {
      this.lastSaved = { boardId, originX: saved.originX, originY: saved.originY, zoom: saved.zoom };
      this.deps.onCameraRestored();
    }
    return true;
  }

  private tryInitialAutoFit(): boolean {
    if (!this.needsInitialAutoFit || this.userMovedCamera) return false;
    const bridge = this.deps.getBridge();
    if (!bridge || canvasCall<number>(bridge.canvas, "node_count", undefined, 0) <= 0) return false;
    const vp = this.deps.getViewportSize();
    const fitted = canvasCall<boolean>(
      bridge.canvas,
      "fit_to_content",
      { viewport_w: vp.width > 0 ? vp.width : 1280, viewport_h: vp.height > 0 ? vp.height : 720 },
      false,
    );
    this.needsInitialAutoFit = false;
    if (fitted) {
      this.persistCurrentCamera();
      this.deps.onCameraRestored();
    }
    return fitted;
  }
}

/** Coordinates per-board camera persistence and first-open auto-fit-to-content. */
export function createBoardCameraNavigator(deps: BoardCameraNavigatorDeps): BoardCameraNavigator {
  return new BoardCameraNavigatorImpl(deps);
}
