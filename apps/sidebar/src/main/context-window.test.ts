import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeWebContents extends EventEmitter {
  sent: { channel: string; payload: unknown }[];
  throttled: boolean;
  focused: number;
  destroyed: boolean;
  loadedUrl: string;
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
  isDestroyed: () => boolean;
  send: (channel: string, payload: unknown) => void;
  focus: () => void;
  setBackgroundThrottling: (allowed: boolean) => void;
  setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => void;
  loadURL: (url: string) => Promise<void>;
}

class FakeWebContentsView {
  readonly webContents: FakeWebContents;
  backgroundColor = "";
  bounds = { x: 0, y: 0, width: 0, height: 0 };

  constructor() {
    this.webContents = Object.assign(new EventEmitter(), {
      sent: [] as { channel: string; payload: unknown }[],
      throttled: false,
      focused: 0,
      destroyed: false,
      loadedUrl: "",
      windowOpenHandler: null as ((details: { url: string }) => { action: string }) | null,
      isDestroyed() {
        return this.destroyed;
      },
      send(channel: string, payload: unknown) {
        this.sent.push({ channel, payload });
      },
      focus() {
        this.focused++;
      },
      setBackgroundThrottling(allowed: boolean) {
        this.throttled = allowed;
      },
      setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) {
        this.windowOpenHandler = handler;
      },
      loadURL(url: string) {
        this.loadedUrl = url;
        return Promise.resolve();
      },
    });
  }

  setBackgroundColor(color: string): void {
    this.backgroundColor = color;
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
  }
}

class FakeBaseWindow extends EventEmitter {
  static instances: FakeBaseWindow[] = [];
  readonly options: Record<string, unknown>;
  readonly contentView = {
    children: [] as FakeWebContentsView[],
    addChildView(view: FakeWebContentsView) {
      const idx = this.children.indexOf(view);
      if (idx >= 0) this.children.splice(idx, 1);
      this.children.push(view);
    },
  };
  visible = false;
  focused = false;
  minimized = false;
  destroyed = false;
  showCount = 0;
  showInactiveCount = 0;
  focusCount = 0;
  restoreCount = 0;

  constructor(options: Record<string, unknown>) {
    super();
    this.options = options;
    FakeBaseWindow.instances.push(this);
  }

  get webContents(): FakeWebContents {
    const first = this.contentView.children[0];
    if (!first) throw new Error("No shell view attached");
    return first.webContents;
  }

  get loadedUrl(): string {
    return this.webContents.loadedUrl;
  }

  emitReady(): void {
    this.webContents.emit("did-finish-load");
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isFocused(): boolean {
    return this.focused;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  restore(): void {
    this.minimized = false;
    this.restoreCount++;
    this.emit("restore");
  }

  show(): void {
    this.visible = true;
    this.showCount++;
    this.emit("show");
  }

  showInactive(): void {
    this.visible = true;
    this.showInactiveCount++;
    this.emit("show");
  }

  hide(): void {
    this.visible = false;
    this.focused = false;
    this.emit("hide");
  }

  focus(): void {
    this.focused = true;
    this.focusCount++;
    this.emit("focus");
  }

  blur(): void {
    this.focused = false;
    this.emit("blur");
  }

  setAlwaysOnTop(): void {
    // no-op
  }

  setBackgroundColor(): void {
    // no-op
  }

  getBounds() {
    return { x: 0, y: 0, width: 1120, height: 760 };
  }

  getContentBounds() {
    return { x: 0, y: 0, width: 1120, height: 760 };
  }
}

const ipcBus = new EventEmitter();
const appBus = Object.assign(new EventEmitter(), { focus: vi.fn() });
const themeBus = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });
const openExternalMock = vi.fn(() => Promise.resolve());

vi.mock("electron", () => ({
  app: appBus,
  BaseWindow: FakeBaseWindow,
  WebContentsView: FakeWebContentsView,
  ipcMain: ipcBus,
  nativeTheme: themeBus,
  shell: { openExternal: openExternalMock },
}));

const { ContextWindow } = await import("./context-window");
const { flushAllSessions } = await import("./session");

describe("ContextWindow pre-warm and readiness lifecycle", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "context-win-"));
    FakeBaseWindow.instances = [];
    ipcBus.removeAllListeners();
    appBus.removeAllListeners();
    appBus.focus.mockClear();
    themeBus.removeAllListeners();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function makeContextWindow() {
    const onVisibilityChange = vi.fn();
    const context = new ContextWindow({
      preload: "/preload.mjs",
      page: "app://sidebar/index.html",
      dir,
      onVisibilityChange,
    });
    return { context, onVisibilityChange };
  }

  it("pre-warms hidden unthrottled, throttles once idle, and opens immediately on gi", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0];
    expect(win).toBeDefined();
    if (!win) return;

    expect(win.loadedUrl).toBe("app://sidebar/index.html#context");
    expect(win.visible).toBe(false);
    expect(win.webContents.throttled).toBe(false);

    win.emitReady();
    expect(win.visible).toBe(false);
    expect(win.webContents.throttled).toBe(false);

    ipcBus.emit("context:ready", { sender: win.webContents });
    expect(win.visible).toBe(false);
    expect(win.webContents.throttled).toBe(true);

    context.show({ kind: "issues" });
    expect(win.webContents.throttled).toBe(false);
    expect(win.visible).toBe(true);
    expect(win.showCount).toBe(1);
    expect(win.webContents.sent).toEqual([{ channel: "context:navigate", payload: { kind: "issues" } }]);

    win.hide();
    expect(win.webContents.throttled).toBe(true);
  });

  it("raises immediately when ready-to-show already fired before context:ready", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0];
    expect(win).toBeDefined();
    if (!win) return;

    win.emitReady();
    context.show({ kind: "issues" });

    expect(win.visible).toBe(true);
    expect(win.showCount).toBe(1);
    expect(win.webContents.sent).toEqual([]);

    ipcBus.emit("context:ready", { sender: win.webContents });
    expect(win.webContents.sent).toEqual([{ channel: "context:navigate", payload: { kind: "issues" } }]);
    expect(win.webContents.throttled).toBe(false);
  });

  it("raises once and preserves a pending issues target across duplicate opens while loading", () => {
    const { context } = makeContextWindow();
    context.show({ kind: "issues" });
    context.show({ kind: "focus" });

    const win = FakeBaseWindow.instances[0];
    expect(win).toBeDefined();
    if (!win) return;
    expect(win.visible).toBe(false);

    win.emitReady();
    expect(win.showCount).toBe(1);
    expect(win.visible).toBe(true);

    ipcBus.emit("context:ready", { sender: win.webContents });
    expect(win.webContents.sent).toEqual([{ channel: "context:navigate", payload: { kind: "issues" } }]);
  });

  it("persists open/focused state via SessionStore and restores focused vs inactive on next launch", () => {
    const { context: first } = makeContextWindow();
    first.show({ kind: "focus" });
    const win1 = FakeBaseWindow.instances[0];
    expect(win1).toBeDefined();
    if (!win1) return;
    win1.emitReady();
    flushAllSessions();

    FakeBaseWindow.instances = [];
    const { context: second } = makeContextWindow();
    expect(second.restore()).toBe(true);
    const win2 = FakeBaseWindow.instances[0];
    expect(win2).toBeDefined();
    if (!win2) return;
    win2.emitReady();
    expect(win2.visible).toBe(true);
    expect(win2.showCount).toBe(1);
    expect(win2.focusCount).toBe(1);

    // Blurring persists unfocused state -> next launch restores via showInactive without stealing focus.
    win2.blur();
    FakeBaseWindow.instances = [];
    const { context: third } = makeContextWindow();
    expect(third.restore()).toBe(true);
    const win3 = FakeBaseWindow.instances[0];
    expect(win3).toBeDefined();
    if (!win3) return;
    win3.emitReady();
    expect(win3.visible).toBe(true);
    expect(win3.showInactiveCount).toBe(1);
    expect(win3.focusCount).toBe(0);

    win3.hide();
    FakeBaseWindow.instances = [];
    const { context: fourth } = makeContextWindow();
    expect(fourth.restore()).toBe(false);
    expect(FakeBaseWindow.instances).toHaveLength(0);
  });

  it("restores a minimized Context window when shown again and keeps isMinimized true across minimize/hide", () => {
    const { context } = makeContextWindow();
    context.show({ kind: "focus" });
    const win = FakeBaseWindow.instances[0];
    expect(win).toBeDefined();
    if (!win) return;
    win.emitReady();
    win.emit("minimize");
    win.hide();
    expect(context.isVisible()).toBe(false);
    expect(context.isMinimized()).toBe(true);

    win.minimized = true;
    context.show({ kind: "focus" });
    expect(win.minimized).toBe(false);
    expect(context.isMinimized()).toBe(false);
    expect(win.restoreCount).toBe(1);
    expect(win.focusCount).toBe(2);
  });

  it("titles the BaseWindow Context and forwards canvas navigation targets", () => {
    makeContextWindow();
    ipcBus.emit("context:open", {}, { kind: "canvas", boardId: "brd_demo" });
    const win = FakeBaseWindow.instances[0];
    expect(win).toBeDefined();
    if (!win) return;
    expect(win.options.title).toBe("Context");
    expect(win.options.trafficLightPosition).toEqual({ x: 12, y: 11 });

    ipcBus.emit("context:ready", { sender: win.webContents });
    expect(win.webContents.sent).toEqual([
      { channel: "context:navigate", payload: { kind: "canvas", boardId: "brd_demo" } },
    ]);
  });

  it("delegates shell before-input-event to onBeforeInput so Cmd+W closes browser tabs instead of the window", () => {
    const onBeforeInput = vi.fn().mockReturnValue(true);
    const context = new ContextWindow({
      preload: "/preload.mjs",
      page: "app://sidebar/index.html",
      dir,
      onVisibilityChange: vi.fn(),
      onBeforeInput,
    });
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const preventDefault = vi.fn();
    win.webContents.emit(
      "before-input-event",
      { preventDefault },
      { type: "keyDown", key: "w", meta: true, shift: false, alt: false, control: false, isAutoRepeat: false },
    );
    expect(onBeforeInput).toHaveBeenCalledTimes(1);
  });

  it("removes its nativeTheme listener when the window closes so recreating never leaks listeners", () => {
    const { context } = makeContextWindow();
    context.warm();
    const first = FakeBaseWindow.instances[0]!;
    expect(themeBus.listenerCount("updated")).toBe(1);

    first.destroyed = true;
    first.emit("closed");
    expect(themeBus.listenerCount("updated")).toBe(0);

    context.warm();
    expect(themeBus.listenerCount("updated")).toBe(1);
  });

  it("opens http(s) window popups in the system browser and denies Electron popups", () => {
    openExternalMock.mockClear();
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const handler = win.webContents.windowOpenHandler;
    expect(handler).not.toBeNull();
    expect(handler?.({ url: "https://accounts.google.com/o/oauth2/auth" })).toEqual({ action: "deny" });
    expect(openExternalMock).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/auth");
    openExternalMock.mockClear();
    expect(handler?.({ url: "javascript:alert(1)" })).toEqual({ action: "deny" });
    expect(openExternalMock).not.toHaveBeenCalled();
  });
});
