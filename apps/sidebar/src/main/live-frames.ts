/**
 * Electron main-process manager for Live App Frames (`bundle_id === "app.frame"`).
 * Runs bounded offscreen `BrowserWindow`s pointed at `http://localhost:*` or `https://*` URLs,
 * streams zero-copy GPU `sharedTexture` frames (with BGRA fallback) into WebGPU `DRAW_OP_IMAGE`,
 * forwards interactive mouse/wheel/keyboard input, captures bounded Retina snapshots for
 * iPad/Safari/offline durability, and runs live DOM design linting.
 */
import {
  BrowserWindow,
  sharedTexture,
  type NativeImage,
  type OffscreenSharedTexture,
  type WebContents,
} from "electron";
import type {
  CanvasLiveFrameBitmap,
  CanvasLiveFrameInput,
  CanvasLiveFrameLintReport,
  CanvasLiveFrameSpec,
  CanvasLiveFrameStatus,
} from "$shared/ipc";
import {
  DESIGN_LINT_SCRIPT,
  dispatchLiveFrameInput,
  encodeBoundedNativeSnapshot,
  isAllowedElectronLiveFrameUrl,
} from "./live-frames-helpers.js";

export { encodeBoundedNativeSnapshot, isAllowedElectronLiveFrameUrl };

const MAX_LIVE_FRAMES = 8;
const ACTIVE_FRAME_FPS = 60;
const RESTING_FRAME_FPS = 12;
const ACTIVE_PAINT_INTERVAL_MS = 16;
const RESTING_PAINT_INTERVAL_MS = 80;

interface ManagedFrame {
  frameId: string;
  url: string;
  active: boolean;
  width: number;
  height: number;
  win: BrowserWindow;
  owner: WebContents;
  seq: number;
  lastPaintMs: number;
  failed: boolean;
  consoleErrors: string[];
}

export class LiveFrameManager {
  private readonly frames = new Map<string, ManagedFrame>();

  syncFrames(owner: WebContents, specs: readonly CanvasLiveFrameSpec[]): void {
    const wanted = new Set<string>();
    for (const raw of specs) {
      if (!isAllowedElectronLiveFrameUrl(raw.url)) continue;
      wanted.add(raw.frameId);
      const width = Math.max(160, Math.min(1920, Math.round(raw.width)));
      const height = Math.max(160, Math.min(1440, Math.round(raw.height)));
      const existing = this.frames.get(raw.frameId);
      if (existing && !existing.win.isDestroyed()) {
        this.updateExistingFrame(existing, owner, { url: raw.url, width, height, active: raw.active });
      } else {
        this.spawnFrame(owner, { frameId: raw.frameId, url: raw.url, width, height, active: raw.active });
      }
    }
    for (const [id, entry] of this.frames) {
      if (!wanted.has(id)) this.destroyFrame(id, entry);
    }
    this.enforcePoolLimit();
  }

  sendInput(frameId: string, event: CanvasLiveFrameInput): void {
    const entry = this.frames.get(frameId);
    if (!entry || entry.win.isDestroyed()) return;
    dispatchLiveFrameInput(entry.win.webContents, event);
  }

  reload(frameId: string): void {
    const entry = this.frames.get(frameId);
    if (!entry || entry.win.isDestroyed()) return;
    entry.failed = false;
    entry.consoleErrors = [];
    this.pushStatus(entry, "loading");
    entry.win.webContents.reload();
  }

  async captureSnapshot(frameId: string): Promise<string | null> {
    const entry = this.frames.get(frameId);
    if (!entry || entry.win.isDestroyed()) return null;
    try {
      const image = await entry.win.webContents.capturePage();
      return encodeBoundedNativeSnapshot(image);
    } catch {
      return null;
    }
  }

  async inspectDesign(frameId: string): Promise<CanvasLiveFrameLintReport | null> {
    const entry = this.frames.get(frameId);
    if (!entry || entry.win.isDestroyed()) return null;
    try {
      const report = (await entry.win.webContents.executeJavaScript(
        DESIGN_LINT_SCRIPT,
        true,
      )) as CanvasLiveFrameLintReport;
      const consoleIssues = entry.consoleErrors.slice(0, 5).map((msg) => ({
        severity: "error" as const,
        kind: "console-error" as const,
        message: `Console error: ${msg.slice(0, 180)}`,
      }));
      return {
        ...report,
        issues: [...consoleIssues, ...report.issues],
        metrics: { ...report.metrics, consoleErrors: entry.consoleErrors.length },
      };
    } catch {
      return null;
    }
  }

  disposeOwner(owner: WebContents): void {
    for (const [id, entry] of this.frames) {
      if (entry.owner === owner) this.destroyFrame(id, entry);
    }
  }

  disposeAll(): void {
    for (const [id, entry] of this.frames) this.destroyFrame(id, entry);
    this.frames.clear();
  }

  private spawnFrame(owner: WebContents, spec: CanvasLiveFrameSpec): void {
    const useShared = typeof sharedTexture?.importSharedTexture === "function";
    const win = new BrowserWindow({
      width: spec.width,
      height: spec.height,
      show: false,
      frame: false,
      transparent: false,
      webPreferences: {
        offscreen: useShared ? { useSharedTexture: true } : true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: "persist:canvas-live-frames",
      },
    });
    const entry: ManagedFrame = {
      frameId: spec.frameId,
      url: spec.url,
      active: spec.active,
      width: spec.width,
      height: spec.height,
      win,
      owner,
      seq: 0,
      lastPaintMs: 0,
      failed: false,
      consoleErrors: [],
    };
    this.frames.set(spec.frameId, entry);
    this.attachFrameListeners(entry, win.webContents);
    this.pushStatus(entry, "loading");
    void win.webContents.loadURL(spec.url).catch((err: unknown) => {
      entry.failed = true;
      this.pushStatus(entry, "offline", undefined, err instanceof Error ? err.message : String(err));
    });
  }

  private attachFrameListeners(entry: ManagedFrame, wc: WebContents): void {
    wc.setFrameRate(entry.active ? ACTIVE_FRAME_FPS : RESTING_FRAME_FPS);
    wc.on("paint", (ev, _dirty, image) => {
      const tex = (ev as { texture?: OffscreenSharedTexture }).texture;
      if (tex) this.handleSharedPaint(entry, tex);
      else this.handleBitmapPaint(entry, image);
    });
    wc.on("did-start-loading", () => {
      entry.failed = false;
    });
    wc.on("did-finish-load", () => {
      entry.failed = false;
      this.pushStatus(entry, "live", wc.getTitle());
    });
    wc.on("did-fail-load", (_ev, code, desc, ...rest) => {
      const isMain = rest[1] as boolean | undefined;
      if (!isMain || code === -3) return;
      entry.failed = true;
      this.pushStatus(entry, "offline", undefined, desc);
    });
    wc.on("console-message", (_ev, level, message) => {
      if (level >= 3 && entry.consoleErrors.length < 20) entry.consoleErrors.push(message);
    });
  }

  private updateExistingFrame(
    entry: ManagedFrame,
    owner: WebContents,
    next: { url: string; width: number; height: number; active: boolean },
  ): void {
    entry.owner = owner;
    entry.active = next.active;
    this.frames.delete(entry.frameId);
    this.frames.set(entry.frameId, entry);
    entry.win.webContents.setFrameRate(next.active ? ACTIVE_FRAME_FPS : RESTING_FRAME_FPS);
    if (entry.width !== next.width || entry.height !== next.height) {
      entry.width = next.width;
      entry.height = next.height;
      entry.win.setContentSize(next.width, next.height);
    }
    if (entry.url !== next.url) {
      entry.url = next.url;
      entry.failed = false;
      entry.consoleErrors = [];
      this.pushStatus(entry, "loading");
      void entry.win.webContents.loadURL(next.url).catch((err: unknown) => {
        entry.failed = true;
        this.pushStatus(entry, "offline", undefined, err instanceof Error ? err.message : String(err));
      });
    }
  }

  private handleSharedPaint(entry: ManagedFrame, shared: OffscreenSharedTexture): void {
    const now = Date.now();
    const minInterval = entry.active ? ACTIVE_PAINT_INTERVAL_MS : RESTING_PAINT_INTERVAL_MS;
    if (entry.failed || entry.owner.isDestroyed() || now - entry.lastPaintMs < minInterval) {
      shared.release();
      return;
    }
    entry.lastPaintMs = now;
    entry.seq += 1;
    let released = false;
    const releaseSource = (): void => {
      if (released) return;
      released = true;
      shared.release();
    };
    try {
      const imported = sharedTexture.importSharedTexture({
        textureInfo: shared.textureInfo,
        allReferencesReleased: releaseSource,
      });
      void sharedTexture
        .sendSharedTexture(
          { frame: entry.owner.mainFrame, importedSharedTexture: imported },
          { frameId: entry.frameId, seq: entry.seq },
        )
        .catch(() => {})
        .finally(() => imported.release());
    } catch {
      releaseSource();
    }
  }

  private handleBitmapPaint(entry: ManagedFrame, image: NativeImage): void {
    if (entry.failed || entry.owner.isDestroyed() || image.isEmpty()) return;
    const now = Date.now();
    const minInterval = entry.active ? ACTIVE_PAINT_INTERVAL_MS : RESTING_PAINT_INTERVAL_MS;
    if (now - entry.lastPaintMs < minInterval) return;
    entry.lastPaintMs = now;
    const { width, height } = image.getSize();
    if (width <= 0 || height <= 0) return;
    entry.seq += 1;
    const bitmap = image.toBitmap();
    const payload: CanvasLiveFrameBitmap = {
      frameId: entry.frameId,
      width,
      height,
      bgra: new Uint8Array(bitmap.buffer, bitmap.byteOffset, bitmap.byteLength),
      seq: entry.seq,
    };
    entry.owner.send("canvas-frame:paint", payload);
  }

  private pushStatus(entry: ManagedFrame, phase: CanvasLiveFrameStatus["phase"], title?: string, error?: string): void {
    if (entry.owner.isDestroyed()) return;
    const payload: CanvasLiveFrameStatus = {
      frameId: entry.frameId,
      url: entry.url,
      phase,
      ...(title ? { title } : {}),
      ...(error ? { error } : {}),
    };
    entry.owner.send("canvas-frame:status", payload);
  }

  private enforcePoolLimit(): void {
    for (const [id, entry] of this.frames) {
      if (this.frames.size <= MAX_LIVE_FRAMES) break;
      this.destroyFrame(id, entry);
    }
  }

  private destroyFrame(id: string, entry: ManagedFrame): void {
    this.frames.delete(id);
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }
}
