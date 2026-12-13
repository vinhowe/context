import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BaseWindow, Rectangle, WebContentsView } from "electron";
import { afterEach } from "vitest";

let nextWcId = 100;

export function resetWcIds(start = 100): void {
  nextWcId = start;
}

export type PermissionRequestHandler = (
  contents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
) => void;

export class FakeWebContents extends EventEmitter {
  readonly id: number;
  destroyed = false;
  url = "about:blank";
  title = "";
  muted = false;
  focused = 0;
  currentlyFocused = false;
  throttled = false;
  loadedUrl = "";
  sent: { channel: string; payload: unknown }[] = [];
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null;
  permissionRequestHandler: PermissionRequestHandler | null = null;
  replacedMisspellings: string[] = [];
  copiedImageCoords: { x: number; y: number }[] = [];
  readonly session = {
    setPermissionRequestHandler: (handler: PermissionRequestHandler) => {
      this.permissionRequestHandler = handler;
    },
  };
  readonly mainFrame = {};
  debugger = { isAttached: () => false, detach: () => undefined };
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  private customLoad?: (url: string) => Promise<void>;

  constructor(opts?: { readonly title?: string; readonly loadImpl?: (url: string) => Promise<void> }) {
    super();
    this.id = nextWcId++;
    if (opts?.title) this.title = opts.title;
    if (opts?.loadImpl) this.customLoad = opts.loadImpl;
  }

  isDestroyed = () => this.destroyed;
  getURL = () => this.url;
  getTitle = () => this.title;
  isLoading = () => false;
  isCurrentlyAudible = () => false;
  isAudioMuted = () => this.muted;
  setAudioMuted = (muted: boolean) => {
    this.muted = muted;
  };
  isDevToolsOpened = () => false;
  getZoomFactor = () => 1;
  setZoomFactor = () => undefined;
  setZoomMode = (_mode: string) => undefined;
  setFrameRate = (_fps: number) => undefined;
  setVisualZoomLevelLimits = () => Promise.resolve();
  setBackgroundThrottling = (allowed: boolean) => {
    this.throttled = allowed;
  };
  setWindowOpenHandler = (handler: (details: { url: string }) => { action: string }) => {
    this.windowOpenHandler = handler;
  };
  send = (channel: string, payload: unknown) => {
    this.sent.push({ channel, payload });
  };
  isFocused = () => this.currentlyFocused;
  focus = () => {
    this.focused += 1;
  };
  replaceMisspelling = (word: string) => {
    this.replacedMisspellings.push(word);
  };
  copyImageAt = (x: number, y: number) => {
    this.copiedImageCoords.push({ x, y });
  };
  reload = () => undefined;
  loadURL = (url: string) => {
    this.url = url;
    this.loadedUrl = url;
    return this.customLoad ? this.customLoad(url) : Promise.resolve();
  };
  close = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
  };
}

export class FakeWebContentsView {
  static instances: FakeWebContentsView[] = [];
  readonly options: Record<string, unknown>;
  readonly webContents = new FakeWebContents();
  readonly backgroundHistory: string[] = [];
  backgroundColor = "";
  visible = true;
  bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  readonly name?: string;
  private readonly log?: string[];

  constructor(options: Record<string, unknown> = {}, opts?: { readonly name?: string; readonly log?: string[] }) {
    this.options = options;
    this.name = opts?.name;
    this.log = opts?.log;
    FakeWebContentsView.instances.push(this);
  }

  setBackgroundColor = (color: string) => {
    this.backgroundColor = color;
    this.backgroundHistory.push(color);
  };

  setVisible = (visible: boolean) => {
    this.visible = visible;
    if (this.log && this.name) this.log.push(`visible:${this.name}:${visible}`);
  };

  setBounds = (rect: Rectangle) => {
    this.bounds = rect;
    if (this.log && this.name) this.log.push(`bounds:${this.name}:${rect.x},${rect.y},${rect.width}x${rect.height}`);
  };
}

export class FakeBaseWindow extends EventEmitter {
  static instances: FakeBaseWindow[] = [];
  readonly options: Record<string, unknown>;
  bounds: Rectangle;
  minWidth: number;
  visible: boolean;
  focused = false;
  minimized = false;
  fullscreen = false;
  movable = true;
  destroyed = false;
  showCount = 0;
  showInactiveCount = 0;
  focusCount = 0;
  restoreCount = 0;
  setBoundsCalls: Rectangle[] = [];
  readonly contentView: {
    children: FakeWebContentsView[];
    addChildView: (view: FakeWebContentsView, index?: number) => void;
    removeChildView: (view: FakeWebContentsView) => void;
  };

  constructor(
    optionsOrBounds: Record<string, unknown> | Rectangle = {},
    minWidthOrOpts?:
      | number
      | {
          readonly minWidth?: number;
          readonly visible?: boolean;
          readonly bounds?: Rectangle;
          readonly log?: string[];
        },
  ) {
    super();
    const opts = typeof minWidthOrOpts === "number" ? { minWidth: minWidthOrOpts } : minWidthOrOpts;
    const isRect =
      "x" in optionsOrBounds && "y" in optionsOrBounds && "width" in optionsOrBounds && "height" in optionsOrBounds;
    this.options = isRect ? {} : optionsOrBounds;
    this.bounds = opts?.bounds
      ? { ...opts.bounds }
      : isRect
        ? { ...(optionsOrBounds as Rectangle) }
        : { x: 0, y: 0, width: 1120, height: 760 };
    this.minWidth = opts?.minWidth ?? 0;
    this.visible = opts?.visible ?? isRect;
    const children: FakeWebContentsView[] = [];
    this.contentView = {
      children,
      addChildView: (view, index) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
        if (index !== undefined) children.splice(Math.max(0, Math.min(index, children.length)), 0, view);
        else children.push(view);
        if (opts?.log) {
          const suffix = index !== undefined ? `@${String(index)}` : "";
          opts.log.push(`add:${view.name ?? "unknown"}${suffix}`);
        }
      },
      removeChildView: (view) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
        if (opts?.log) opts.log.push(`remove:${view.name ?? "unknown"}`);
      },
    };
    FakeBaseWindow.instances.push(this);
  }

  static getAllWindows = () => FakeBaseWindow.instances.filter((w) => !w.destroyed);
  get webContents(): FakeWebContents {
    const first = this.contentView.children[0];
    if (!first) throw new Error("No shell view attached");
    return first.webContents;
  }
  get loadedUrl(): string {
    return this.webContents.loadedUrl;
  }
  emitReady = () => {
    this.webContents.emit("did-finish-load");
  };
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isFocused = () => this.focused;
  isMinimized = () => this.minimized;
  isFullScreen = () => this.fullscreen;
  isMovable = () => this.movable;
  restore = () => {
    this.minimized = false;
    this.restoreCount += 1;
    this.emit("restore");
  };
  show = () => {
    this.visible = true;
    this.showCount += 1;
    this.emit("show");
  };
  showInactive = () => {
    this.visible = true;
    this.showInactiveCount += 1;
    this.emit("show");
  };
  hide = () => {
    this.visible = false;
    this.focused = false;
    this.emit("hide");
  };
  focus = () => {
    this.focused = true;
    this.focusCount += 1;
    this.emit("focus");
  };
  blur = () => {
    this.focused = false;
    this.emit("blur");
  };
  setAlwaysOnTop = () => undefined;
  setBackgroundColor = () => undefined;
  getBounds = (): Rectangle => ({ ...this.bounds });
  getContentBounds = (): Rectangle => ({ x: 0, y: 0, width: this.bounds.width, height: this.bounds.height });
  setBounds = (next: Rectangle) => {
    this.setBoundsCalls.push({ ...next });
    this.bounds = { ...next, width: Math.max(this.minWidth, next.width) };
    this.emit("moved");
    this.emit("resized");
  };
  destroy = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  };
}

export class FakeBrowserWindow extends EventEmitter {
  static instances: FakeBrowserWindow[] = [];
  static nextLoadImpl: ((url: string) => Promise<void>) | null = null;
  destroyed = false;
  readonly webContents = new FakeWebContents({
    title: "App",
    loadImpl: (url) => (FakeBrowserWindow.nextLoadImpl ? FakeBrowserWindow.nextLoadImpl(url) : Promise.resolve()),
  });

  constructor() {
    super();
    FakeBrowserWindow.instances.push(this);
  }

  isDestroyed = () => this.destroyed;
  destroy = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  };
}

export const createThemeBus = (shouldUseDarkColors = true) =>
  Object.assign(new EventEmitter(), { shouldUseDarkColors });

export const makeLoggedHost = (log: string[], size = { width: 1200, height: 800 }): BaseWindow =>
  new FakeBaseWindow({}, { bounds: { x: 0, y: 0, ...size }, log }) as unknown as BaseWindow;

export const makeLoggedView = (name: string, log: string[]): WebContentsView =>
  new FakeWebContentsView({}, { name, log }) as unknown as WebContentsView;

/** Register an `afterEach` cleanup hook and return a `makeDir(prefix?)` factory for isolated temp directories. */
export function useTempDirs(defaultPrefix = "sidebar-test-"): (prefix?: string) => string {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });
  return (prefix = defaultPrefix) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
}
