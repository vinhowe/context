/**
 * Electron main-process manager for Live App Frames (`bundle_id === "app.frame"`).
 * Runs bounded offscreen `BrowserWindow`s pointed at `http://localhost:*` or `https://*` URLs,
 * streams zero-copy GPU `sharedTexture` frames into WebGPU `DRAW_OP_IMAGE`,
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
  CanvasLiveFrameInput,
  CanvasLiveFrameLintReport,
  CanvasLiveFrameSlice,
  CanvasLiveFrameSpec,
  CanvasLiveFrameStatus,
  CanvasLiveFrameUvRect,
} from "$shared/ipc";

const MAX_LIVE_FRAMES = 8;
const ACTIVE_FRAME_FPS = 60;
const RESTING_FRAME_FPS = 12;
const ACTIVE_PAINT_INTERVAL_MS = 16;
const RESTING_PAINT_INTERVAL_MS = 80;
const SCROLL_RESYNC_MS = 32;
const MAX_BACKING_PX = 3840;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const FULL_UV: CanvasLiveFrameUvRect = { u0: 0, v0: 0, u1: 1, v1: 1 };
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const DESIGN_LINT_SCRIPT = `(() => {
  const issues = [];
  const docEl = document.documentElement;
  const overflowPx = Math.max(0, Math.round(docEl.scrollWidth - docEl.clientWidth));
  if (overflowPx > 2) {
    issues.push({
      severity: "warn",
      kind: "overflow",
      message: "Horizontal overflow of " + overflowPx + "px at viewport width " + docEl.clientWidth + "px",
    });
  }
  let brokenImages = 0;
  for (const img of document.querySelectorAll("img")) {
    if (img.complete && img.naturalWidth === 0) {
      brokenImages++;
      if (brokenImages <= 4) {
        issues.push({ severity: "error", kind: "broken-image", message: "Broken <img>: " + (img.getAttribute("src") || "(empty)") });
      }
    }
  }
  let tinyTextCount = 0;
  for (const el of document.querySelectorAll("p,span,a,button,label,li,td,th,div")) {
    if (el.children.length > 0 || !(el.textContent || "").trim()) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const fs = parseFloat(style.fontSize);
    if (Number.isFinite(fs) && fs > 0 && fs < 11) tinyTextCount++;
  }
  if (tinyTextCount > 0) {
    issues.push({ severity: "warn", kind: "tiny-text", message: tinyTextCount + " text leaf node(s) smaller than 11px" });
  }
  for (const btn of document.querySelectorAll("button")) {
    const label = (btn.textContent || "").trim() || btn.getAttribute("aria-label") || btn.getAttribute("title") || "";
    if (!label && issues.length < 16) {
      issues.push({ severity: "warn", kind: "missing-label", message: "Button missing visible text or aria-label" });
    }
  }
  return {
    url: location.href,
    title: document.title || location.host,
    issues,
    metrics: { horizontalOverflowPx: overflowPx, brokenImages, tinyTextCount, consoleErrors: 0 },
  };
})()`;

export interface ResolvedFrameSlice {
  readonly worldW: number;
  readonly worldH: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
  readonly rasterScale: number;
  readonly dpr: number;
  readonly texW: number;
  readonly texH: number;
  readonly uvRect: CanvasLiveFrameUvRect;
  readonly isFull: boolean;
  readonly needsEmulation: boolean;
}

export interface SliceableFrameState {
  win: BrowserWindow;
  slice: ResolvedFrameSlice;
  committedUvRect: CanvasLiveFrameUvRect;
  usingEmulation: boolean;
  applyingSlice: boolean;
  sliceGen: number;
  scrollTimer: ReturnType<typeof setTimeout> | null;
}

type FrameSlotState =
  | { kind: "launching"; loadGen: number }
  | { kind: "ready"; loadGen: number; title: string }
  | { kind: "failed"; loadGen: number; phase: "offline" | "error"; reason: string }
  | { kind: "disposed" };

interface ManagedFrame extends SliceableFrameState {
  frameId: string;
  url: string;
  active: boolean;
  owner: WebContents;
  seq: number;
  lastPaintMs: number;
  inFlightSends: number;
  slot: FrameSlotState;
  consoleErrors: string[];
}

function isFullFrameUvRect(uv: CanvasLiveFrameUvRect): boolean {
  return uv.u0 <= 1e-6 && uv.v0 <= 1e-6 && uv.u1 >= 1 - 1e-6 && uv.v1 >= 1 - 1e-6;
}

function clampFinite(raw: number | undefined, min: number, max: number, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(min, Math.min(max, raw)) : fallback;
}

function resolveRawSlice(width: number, height: number, raw: CanvasLiveFrameSlice) {
  const cropX = Math.round(clampFinite(raw.cropX, 0, Math.max(0, width - 1), 0));
  const cropY = Math.round(clampFinite(raw.cropY, 0, Math.max(0, height - 1), 0));
  const cropW = Math.round(clampFinite(raw.cropW, 1, width - cropX, width - cropX));
  const cropH = Math.round(clampFinite(raw.cropH, 1, height - cropY, height - cropY));
  return {
    cropX,
    cropY,
    cropW,
    cropH,
    rasterScale: clampFinite(raw.rasterScale, 1, 32, 1),
    dpr: clampFinite(raw.dpr, 1, 4, 1),
    uvRect: {
      u0: cropX / width,
      v0: cropY / height,
      u1: Math.min(1, (cropX + cropW) / width),
      v1: Math.min(1, (cropY + cropH) / height),
    },
  };
}

/** Normalize an incoming `CanvasLiveFrameSpec` into bounded offscreen texture dimensions and slice parameters. */
export function resolveFrameSlice(spec: CanvasLiveFrameSpec): ResolvedFrameSlice {
  const rawW = Number.isFinite(spec.width) && spec.width > 0 ? spec.width : 1280;
  const rawH = Number.isFinite(spec.height) && spec.height > 0 ? spec.height : 800;
  const fit = Math.min(1, 1920 / rawW, 1440 / rawH);
  const worldW = Math.max(160, Math.round(rawW * fit));
  const worldH = Math.max(160, Math.round(rawH * fit));
  const base = spec.slice
    ? resolveRawSlice(worldW, worldH, spec.slice)
    : {
        cropX: 0,
        cropY: 0,
        cropW: worldW,
        cropH: worldH,
        rasterScale: clampFinite(spec.zoomFactor, 1, 4, 1),
        dpr: 1,
        uvRect: FULL_UV,
      };
  const texW = Math.max(160, Math.min(MAX_BACKING_PX, Math.round(base.cropW * base.rasterScale * base.dpr)));
  const texH = Math.max(160, Math.min(MAX_BACKING_PX, Math.round(base.cropH * base.rasterScale * base.dpr)));
  const isFull = isFullFrameUvRect(base.uvRect);
  return {
    worldW,
    worldH,
    ...base,
    texW,
    texH,
    isFull,
    needsEmulation: !isFull || base.dpr > 1 || base.rasterScale > 1,
  };
}

function sameResolvedSlice(a: ResolvedFrameSlice, b: ResolvedFrameSlice): boolean {
  return (
    a.worldW === b.worldW &&
    a.worldH === b.worldH &&
    a.cropX === b.cropX &&
    a.cropY === b.cropY &&
    a.cropW === b.cropW &&
    a.cropH === b.cropH &&
    a.rasterScale === b.rasterScale &&
    a.dpr === b.dpr &&
    a.texW === b.texW &&
    a.texH === b.texH
  );
}

/** Validate that a Live App Frame URL is an allowed loopback `http:` or `https:` URL. */
export function isAllowedElectronLiveFrameUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Encode a `NativeImage` into a validated PNG/JPEG data URL guaranteed within 512 KB. */
export function encodeBoundedNativeSnapshot(image: NativeImage): string | null {
  if (image.isEmpty()) return null;
  const pngUrl = `data:image/png;base64,${image.toPNG().toString("base64")}`;
  if (Buffer.byteLength(pngUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return pngUrl;

  for (const quality of [88, 72]) {
    const jpgUrl = `data:image/jpeg;base64,${image.toJPEG(quality).toString("base64")}`;
    if (Buffer.byteLength(jpgUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return jpgUrl;
  }
  const { width, height } = image.getSize();
  const longest = Math.max(width, height);
  if (longest <= 0) return null;
  for (const maxEdge of [1024, 768, 512]) {
    const scale = Math.min(1, maxEdge / longest);
    const resized = image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: "good",
    });
    for (const quality of [82, 62, 45]) {
      const jpgUrl = `data:image/jpeg;base64,${resized.toJPEG(quality).toString("base64")}`;
      if (Buffer.byteLength(jpgUrl, "utf8") <= MAX_SNAPSHOT_BYTES) return jpgUrl;
    }
  }
  return null;
}

function dispatchLiveFrameInput(wc: WebContents, event: CanvasLiveFrameInput): void {
  if (event.type === "mouseWheel") {
    wc.sendInputEvent({
      type: "mouseWheel",
      x: Math.round(event.x),
      y: Math.round(event.y),
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
      canScroll: true,
    });
    return;
  }
  if (event.type === "mouseDown" || event.type === "mouseUp" || event.type === "mouseMove") {
    wc.sendInputEvent({
      type: event.type,
      x: Math.round(event.x),
      y: Math.round(event.y),
      button: event.button ?? "left",
      clickCount: event.clickCount ?? 1,
    });
    return;
  }
  if ("keyCode" in event) wc.sendInputEvent({ type: event.type, keyCode: event.keyCode });
}

async function readPageScrollOffset(wc: WebContents): Promise<{ scrollX: number; scrollY: number }> {
  try {
    const res = (await wc.executeJavaScript("[window.scrollX||0,window.scrollY||0]", false)) as unknown;
    if (Array.isArray(res) && typeof res[0] === "number" && typeof res[1] === "number") {
      return { scrollX: Number.isFinite(res[0]) ? res[0] : 0, scrollY: Number.isFinite(res[1]) ? res[1] : 0 };
    }
  } catch {
    // Page may still be navigating; fall back to origin.
  }
  return { scrollX: 0, scrollY: 0 };
}

/**
 * Apply a full or viewport-clipped Retina slice to an offscreen Electron `BrowserWindow`.
 * Uses CDP `Emulation.setDeviceMetricsOverride` with `dontSetVisibleSize: true` so the page's CSS layout
 * viewport stays fixed at `worldW x worldH` while Chromium rasterizes only the clipped `texW x texH` tile.
 */
export async function applyOffscreenFrameSlice(entry: SliceableFrameState, next: ResolvedFrameSlice): Promise<void> {
  if (entry.win.isDestroyed()) return;
  const gen = ++entry.sliceGen;
  const stale = () => gen !== entry.sliceGen || entry.win.isDestroyed();
  entry.slice = next;
  entry.applyingSlice = true;
  try {
    entry.win.setContentSize(next.texW, next.texH);
    const wc = entry.win.webContents;
    if (next.needsEmulation) {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      const scroll = next.isFull ? { scrollX: 0, scrollY: 0 } : await readPageScrollOffset(wc);
      if (stale()) return;
      await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
        width: next.worldW,
        height: next.worldH,
        deviceScaleFactor: next.dpr,
        mobile: false,
        dontSetVisibleSize: true,
        viewport: {
          x: scroll.scrollX + next.cropX,
          y: scroll.scrollY + next.cropY,
          width: next.cropW,
          height: next.cropH,
          scale: next.rasterScale,
        },
      });
      if (stale()) return;
      entry.usingEmulation = true;
    } else {
      if (wc.debugger.isAttached()) {
        await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
      }
      if (stale()) return;
      wc.setZoomFactor(1);
      entry.usingEmulation = false;
    }
    entry.committedUvRect = next.uvRect;
    entry.applyingSlice = false;
    wc.invalidate();
  } catch {
    if (gen === entry.sliceGen) entry.applyingSlice = false;
  }
}

function detachFrameDebugger(entry: SliceableFrameState): void {
  if (entry.scrollTimer !== null) {
    clearTimeout(entry.scrollTimer);
    entry.scrollTimer = null;
  }
  if (entry.win.isDestroyed()) return;
  try {
    if (entry.win.webContents.debugger.isAttached()) entry.win.webContents.debugger.detach();
  } catch {
    // Ignore detach races during destroy.
  }
}

function isAbortedLoadError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const rec = err as { code?: unknown; errno?: unknown };
  return rec.code === "ERR_ABORTED" || rec.errno === -3;
}

export class LiveFrameManager {
  private readonly frames = new Map<string, ManagedFrame>();
  private readonly watchedOwners = new WeakSet<WebContents>();

  syncFrames(owner: WebContents, specs: readonly CanvasLiveFrameSpec[]): void {
    this.watchOwner(owner);
    const wanted = new Set<string>();
    for (const raw of specs) {
      if (!isAllowedElectronLiveFrameUrl(raw.url)) continue;
      wanted.add(raw.frameId);
      const slice = resolveFrameSlice(raw);
      const existing = this.frames.get(raw.frameId);
      if (existing && existing.slot.kind !== "disposed" && !existing.win.isDestroyed()) {
        this.updateExistingFrame(existing, owner, { url: raw.url, slice, active: raw.active });
      } else {
        if (existing) this.transitionSlot(existing, { kind: "disposed" });
        this.spawnFrame(owner, { frameId: raw.frameId, url: raw.url, slice, active: raw.active });
      }
    }
    for (const [id, entry] of this.frames) {
      if (!wanted.has(id)) this.transitionSlot(entry, { kind: "disposed" });
    }
    for (const entry of [...this.frames.values()]) {
      if (this.frames.size <= MAX_LIVE_FRAMES) break;
      this.transitionSlot(entry, { kind: "disposed" });
    }
  }

  sendInput(frameId: string, event: CanvasLiveFrameInput): void {
    const entry = this.getLiveEntry(frameId);
    if (!entry) return;
    dispatchLiveFrameInput(entry.win.webContents, event);
    if (event.type === "mouseWheel" && entry.usingEmulation && !entry.slice.isFull) {
      this.scheduleScrollResync(entry);
    }
  }

  reload(frameId: string): void {
    const entry = this.getLiveEntry(frameId);
    if (!entry || entry.slot.kind === "disposed") return;
    if (this.transitionSlot(entry, { kind: "launching", loadGen: entry.slot.loadGen + 1 })) {
      entry.win.webContents.reload();
    }
  }

  async captureSnapshot(frameId: string): Promise<string | null> {
    const entry = this.getLiveEntry(frameId);
    if (!entry || !isFullFrameUvRect(entry.committedUvRect)) return null;
    try {
      const image = await entry.win.webContents.capturePage();
      return entry.slot.kind === "disposed" ? null : encodeBoundedNativeSnapshot(image);
    } catch {
      return null;
    }
  }

  async inspectDesign(frameId: string): Promise<CanvasLiveFrameLintReport | null> {
    const entry = this.getLiveEntry(frameId);
    if (!entry) return null;
    try {
      const report = (await entry.win.webContents.executeJavaScript(
        DESIGN_LINT_SCRIPT,
        true,
      )) as CanvasLiveFrameLintReport;
      if (entry.slot.kind === "disposed") return null;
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
    for (const entry of [...this.frames.values()]) {
      if (entry.owner === owner) this.transitionSlot(entry, { kind: "disposed" });
    }
  }

  disposeAll(): void {
    for (const entry of [...this.frames.values()]) this.transitionSlot(entry, { kind: "disposed" });
    this.frames.clear();
  }

  /** Read-only live frame inventory for Context's Task Manager. */
  inspectFrames(): readonly {
    readonly frameId: string;
    readonly url: string;
    readonly title: string;
    readonly webContentsId: number;
  }[] {
    const out: { frameId: string; url: string; title: string; webContentsId: number }[] = [];
    for (const entry of this.frames.values()) {
      if (entry.slot.kind === "disposed" || entry.win.isDestroyed()) continue;
      const wc = entry.win.webContents;
      if (wc.isDestroyed()) continue;
      const title = entry.slot.kind === "ready" && entry.slot.title ? entry.slot.title : wc.getTitle() || entry.url;
      out.push({ frameId: entry.frameId, url: entry.url, title, webContentsId: wc.id });
    }
    return out;
  }

  private getLiveEntry(frameId: string): ManagedFrame | null {
    const entry = this.frames.get(frameId);
    return !entry || entry.slot.kind === "disposed" || entry.win.isDestroyed() ? null : entry;
  }

  private watchOwner(owner: WebContents): void {
    if (owner.isDestroyed() || this.watchedOwners.has(owner)) return;
    this.watchedOwners.add(owner);
    owner.once("destroyed", () => this.disposeOwner(owner));
  }

  private transitionSlot(entry: ManagedFrame, next: FrameSlotState): boolean {
    if (entry.slot.kind === "disposed") return false;
    entry.slot = next;
    switch (next.kind) {
      case "launching":
        entry.consoleErrors = [];
        this.pushStatus(entry, "loading");
        return true;
      case "ready":
        this.pushStatus(entry, "live", next.title);
        return true;
      case "failed":
        this.pushStatus(entry, next.phase, undefined, next.reason);
        return true;
      case "disposed":
        if (this.frames.get(entry.frameId) === entry) this.frames.delete(entry.frameId);
        detachFrameDebugger(entry);
        if (!entry.win.isDestroyed()) entry.win.destroy();
        return true;
    }
  }

  private spawnFrame(
    owner: WebContents,
    spec: { frameId: string; url: string; slice: ResolvedFrameSlice; active: boolean },
  ): void {
    const { slice } = spec;
    const win = new BrowserWindow({
      width: slice.texW,
      height: slice.texH,
      show: false,
      frame: false,
      transparent: false,
      enableLargerThanScreen: true,
      webPreferences: {
        offscreen: { useSharedTexture: true },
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
      slice,
      committedUvRect: slice.uvRect,
      usingEmulation: false,
      applyingSlice: false,
      sliceGen: 0,
      scrollTimer: null,
      win,
      owner,
      seq: 0,
      lastPaintMs: 0,
      inFlightSends: 0,
      slot: { kind: "launching", loadGen: 0 },
      consoleErrors: [],
    };
    this.frames.set(spec.frameId, entry);
    if (typeof win.webContents.setZoomMode === "function") win.webContents.setZoomMode("isolated");
    this.attachFrameListeners(entry, win.webContents);
    if (slice.needsEmulation) void applyOffscreenFrameSlice(entry, slice);
    this.loadFrameUrl(entry, spec.url);
  }

  private loadFrameUrl(entry: ManagedFrame, url: string): void {
    if (entry.slot.kind === "disposed") return;
    const gen = entry.slot.loadGen + 1;
    entry.url = url;
    if (!this.transitionSlot(entry, { kind: "launching", loadGen: gen })) return;
    void entry.win.webContents.loadURL(url).catch((err: unknown) => {
      if (entry.slot.kind !== "launching" || entry.slot.loadGen !== gen) return;
      if (entry.win.isDestroyed() || isAbortedLoadError(err)) return;
      const reason = err instanceof Error ? err.message : String(err);
      this.transitionSlot(entry, { kind: "failed", loadGen: gen, phase: "offline", reason });
    });
  }

  private attachFrameListeners(entry: ManagedFrame, wc: WebContents): void {
    wc.setFrameRate(entry.active ? ACTIVE_FRAME_FPS : RESTING_FRAME_FPS);
    wc.on("paint", (ev) => {
      const tex = (ev as { texture?: OffscreenSharedTexture }).texture;
      if (tex) this.handleSharedPaint(entry, tex);
    });
    wc.on("did-start-loading", () => {
      if (entry.slot.kind === "failed") entry.slot = { kind: "launching", loadGen: entry.slot.loadGen };
    });
    wc.on("did-finish-load", () => {
      if (entry.slot.kind === "disposed" || entry.win.isDestroyed()) return;
      if (entry.slice.needsEmulation) void applyOffscreenFrameSlice(entry, entry.slice);
      this.transitionSlot(entry, { kind: "ready", loadGen: entry.slot.loadGen, title: wc.getTitle() });
    });
    wc.on("did-fail-load", (_ev, code, desc, ...rest) => {
      const isMain = rest[1] as boolean | undefined;
      if (!isMain || code === -3 || entry.slot.kind === "disposed") return;
      this.transitionSlot(entry, { kind: "failed", loadGen: entry.slot.loadGen, phase: "offline", reason: desc });
    });
    wc.on("render-process-gone", (_ev, details) => {
      if (details.reason === "clean-exit" || entry.slot.kind === "disposed") return;
      this.transitionSlot(entry, {
        kind: "failed",
        loadGen: entry.slot.loadGen,
        phase: "error",
        reason: `Renderer exited: ${details.reason}`,
      });
    });
    wc.on("console-message", (_ev, level, message) => {
      if (entry.slot.kind !== "disposed" && level >= 3 && entry.consoleErrors.length < 20) {
        entry.consoleErrors.push(message);
      }
    });
    entry.win.once("closed", () => this.transitionSlot(entry, { kind: "disposed" }));
  }

  private updateExistingFrame(
    entry: ManagedFrame,
    owner: WebContents,
    next: { url: string; slice: ResolvedFrameSlice; active: boolean },
  ): void {
    entry.owner = owner;
    entry.active = next.active;
    this.frames.delete(entry.frameId);
    this.frames.set(entry.frameId, entry);
    entry.win.webContents.setFrameRate(next.active ? ACTIVE_FRAME_FPS : RESTING_FRAME_FPS);
    if (!sameResolvedSlice(entry.slice, next.slice)) void applyOffscreenFrameSlice(entry, next.slice);
    if (entry.url !== next.url) this.loadFrameUrl(entry, next.url);
  }

  private scheduleScrollResync(entry: ManagedFrame): void {
    if (entry.scrollTimer !== null) clearTimeout(entry.scrollTimer);
    entry.scrollTimer = setTimeout(() => {
      entry.scrollTimer = null;
      if (entry.slot.kind !== "disposed" && !entry.win.isDestroyed() && entry.usingEmulation && !entry.slice.isFull) {
        void applyOffscreenFrameSlice(entry, entry.slice);
      }
    }, SCROLL_RESYNC_MS);
  }

  private handleSharedPaint(entry: ManagedFrame, shared: OffscreenSharedTexture): void {
    if (entry.slot.kind === "disposed" || entry.owner.isDestroyed()) {
      shared.release();
      this.transitionSlot(entry, { kind: "disposed" });
      return;
    }
    const mainFrame = entry.owner.mainFrame as WebContents["mainFrame"] | null;
    const now = Date.now();
    const minInterval = entry.active ? ACTIVE_PAINT_INTERVAL_MS : RESTING_PAINT_INTERVAL_MS;
    if (
      entry.slot.kind === "failed" ||
      entry.applyingSlice ||
      entry.inFlightSends >= 2 ||
      !mainFrame ||
      now - entry.lastPaintMs < minInterval
    ) {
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
    let imported: ReturnType<typeof sharedTexture.importSharedTexture> | null = null;
    try {
      imported = sharedTexture.importSharedTexture({
        textureInfo: shared.textureInfo,
        allReferencesReleased: releaseSource,
      });
      const handle = imported;
      entry.inFlightSends += 1;
      void sharedTexture
        .sendSharedTexture(
          { frame: mainFrame, importedSharedTexture: handle },
          { frameId: entry.frameId, seq: entry.seq, uvRect: entry.committedUvRect },
        )
        .catch(() => undefined)
        .finally(() => {
          entry.inFlightSends = Math.max(0, entry.inFlightSends - 1);
          handle.release();
        });
    } catch {
      imported?.release();
      releaseSource();
    }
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
}
