/**
 * Electron main-process manager for Live App Frames (`bundle_id === "app.frame"`).
 * Runs bounded offscreen `BrowserWindow`s pointed at `http://localhost:*` or `https://*` URLs,
 * streams throttled BGRA frames to the renderer's WebGPU `DRAW_OP_IMAGE` pass (under ink!),
 * forwards interactive mouse/wheel/keyboard input, captures bounded Retina snapshots for
 * iPad/Safari/offline durability, and runs live DOM design linting.
 */
import { BrowserWindow, session, type NativeImage, type WebContents } from "electron";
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
  ensureLockedWidgetSession,
  isAllowedElectronLiveFrameUrl,
  isWidgetHtmlSpec,
  parseWidgetConsoleMessage,
  pushWidgetStateToWebContents,
  toWidgetDataUrl,
  WIDGET_SANDBOX_PARTITION,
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
  isWidget: boolean;
  htmlHash: string;
  stateJson: string;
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
      const isWidget = isWidgetHtmlSpec(raw);
      if (!isWidget && !isAllowedElectronLiveFrameUrl(raw.url)) continue;
      wanted.add(raw.frameId);
      const width = Math.max(120, Math.min(1920, Math.round(raw.width)));
      const height = Math.max(80, Math.min(1440, Math.round(raw.height)));
      const spec: CanvasLiveFrameSpec = { ...raw, width, height };
      const existing = this.frames.get(raw.frameId);
      if (existing && !existing.win.isDestroyed() && existing.isWidget === isWidget) {
        this.updateExistingFrame(existing, owner, spec);
      } else {
        if (existing) this.destroyFrame(raw.frameId, existing);
        this.spawnFrame(owner, spec, isWidget);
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

  private spawnFrame(owner: WebContents, spec: CanvasLiveFrameSpec, isWidget: boolean): void {
    if (isWidget) ensureLockedWidgetSession(session.fromPartition(WIDGET_SANDBOX_PARTITION));
    const win = new BrowserWindow({
      width: spec.width,
      height: spec.height,
      show: false,
      frame: false,
      transparent: false,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: isWidget ? WIDGET_SANDBOX_PARTITION : "persist:canvas-live-frames",
      },
    });
    const entry: ManagedFrame = {
      frameId: spec.frameId,
      url: spec.url,
      isWidget,
      htmlHash: spec.htmlHash ?? "",
      stateJson: spec.stateJson ?? "{}",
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
    const wc = win.webContents;
    this.attachFrameListeners(entry, wc);
    this.pushStatus(entry, "loading");
    const targetUrl = isWidget && spec.html ? toWidgetDataUrl(spec.html) : spec.url;
    void wc.loadURL(targetUrl).catch((err: unknown) => {
      entry.failed = true;
      this.pushStatus(entry, "offline", undefined, err instanceof Error ? err.message : String(err));
    });
  }

  private attachFrameListeners(entry: ManagedFrame, wc: WebContents): void {
    wc.setFrameRate(entry.active ? ACTIVE_FRAME_FPS : RESTING_FRAME_FPS);
    if (entry.isWidget) {
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", (ev) => ev.preventDefault());
    }
    wc.on("paint", (_ev, _dirty, image) => this.handlePaint(entry, image));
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
      if (entry.isWidget) {
        const payload = parseWidgetConsoleMessage(message);
        if (payload !== null) {
          if (!entry.owner.isDestroyed()) {
            entry.owner.send("canvas-frame:widget-msg", { frameId: entry.frameId, payload });
          }
          return;
        }
      }
      if (level >= 3 && entry.consoleErrors.length < 20) entry.consoleErrors.push(message);
    });
  }

  private updateWidgetFrame(entry: ManagedFrame, next: CanvasLiveFrameSpec): void {
    const nextHash = next.htmlHash ?? "";
    if (next.html && nextHash !== entry.htmlHash) {
      entry.htmlHash = nextHash;
      entry.stateJson = next.stateJson ?? entry.stateJson;
      entry.failed = false;
      void entry.win.webContents.loadURL(toWidgetDataUrl(next.html)).catch(() => {});
    } else if (next.stateJson && next.stateJson !== entry.stateJson) {
      entry.stateJson = next.stateJson;
      pushWidgetStateToWebContents(entry.win.webContents, next.stateJson);
    }
  }

  private updateExistingFrame(entry: ManagedFrame, owner: WebContents, next: CanvasLiveFrameSpec): void {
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
    if (entry.isWidget) {
      this.updateWidgetFrame(entry, next);
      return;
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

  private handlePaint(entry: ManagedFrame, image: NativeImage): void {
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
