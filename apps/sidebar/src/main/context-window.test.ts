import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type PermissionRequestHandler = (contents: unknown, permission: string, callback: (granted: boolean) => void) => void;

interface FakeWebContents extends EventEmitter {
  sent: { channel: string; payload: unknown }[];
  throttled: boolean;
  focused: number;
  destroyed: boolean;
  loadedUrl: string;
  windowOpenHandler: ((details: { url: string }) => { action: string }) | null;
  permissionRequestHandler: PermissionRequestHandler | null;
  replacedMisspellings: string[];
  copiedImageCoords: { x: number; y: number }[];
  session: {
    setPermissionRequestHandler: (handler: PermissionRequestHandler) => void;
  };
  isDestroyed: () => boolean;
  send: (channel: string, payload: unknown) => void;
  focus: () => void;
  replaceMisspelling: (word: string) => void;
  copyImageAt: (x: number, y: number) => void;
  setBackgroundThrottling: (allowed: boolean) => void;
  setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => void;
  loadURL: (url: string) => Promise<void>;
}

class FakeWebContentsView {
  readonly webContents: FakeWebContents;
  backgroundColor = "";
  bounds = { x: 0, y: 0, width: 0, height: 0 };

  constructor() {
    const wc: FakeWebContents = Object.assign(new EventEmitter(), {
      sent: [] as { channel: string; payload: unknown }[],
      throttled: false,
      focused: 0,
      destroyed: false,
      loadedUrl: "",
      windowOpenHandler: null as ((details: { url: string }) => { action: string }) | null,
      permissionRequestHandler: null as PermissionRequestHandler | null,
      replacedMisspellings: [] as string[],
      copiedImageCoords: [] as { x: number; y: number }[],
      session: {
        setPermissionRequestHandler(handler: PermissionRequestHandler) {
          wc.permissionRequestHandler = handler;
        },
      },
      isDestroyed() {
        return this.destroyed;
      },
      send(channel: string, payload: unknown) {
        this.sent.push({ channel, payload });
      },
      focus() {
        this.focused++;
      },
      replaceMisspelling(word: string) {
        this.replacedMisspellings.push(word);
      },
      copyImageAt(x: number, y: number) {
        this.copiedImageCoords.push({ x, y });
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
    this.webContents = wc;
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
const clipboardWriteTextMock = vi.fn();
const menuPopups: { template: Electron.MenuItemConstructorOptions[]; options: unknown }[] = [];
const buildFromTemplateMock = vi.fn((template: Electron.MenuItemConstructorOptions[]) => ({
  popup: vi.fn((options: unknown) => {
    menuPopups.push({ template, options });
  }),
}));

vi.mock("electron", () => ({
  app: appBus,
  BaseWindow: FakeBaseWindow,
  WebContentsView: FakeWebContentsView,
  clipboard: { writeText: clipboardWriteTextMock },
  ipcMain: ipcBus,
  Menu: { buildFromTemplate: buildFromTemplateMock },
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
    openExternalMock.mockClear();
    clipboardWriteTextMock.mockClear();
    buildFromTemplateMock.mockClear();
    menuPopups.length = 0;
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

  it("opens validated http(s) window popups in the system browser and denies malformed or non-web popups", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const handler = win.webContents.windowOpenHandler;
    expect(handler).not.toBeNull();
    expect(handler?.({ url: "https://accounts.google.com/o/oauth2/auth" })).toEqual({ action: "deny" });
    expect(openExternalMock).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/auth");
    openExternalMock.mockClear();
    for (const badUrl of ["javascript:alert(1)", "https://", "file:///etc/passwd", "vscode://file/tmp/a"]) {
      expect(handler?.({ url: badUrl })).toEqual({ action: "deny" });
    }
    expect(openExternalMock).not.toHaveBeenCalled();
  });

  it("denies openExternal permission requests on the shell session while allowing other permissions", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const handler = win.webContents.permissionRequestHandler;
    expect(handler).not.toBeNull();

    const denied = vi.fn();
    handler?.(win.webContents, "openExternal", denied);
    expect(denied).toHaveBeenCalledWith(false);

    const allowed = vi.fn();
    handler?.(win.webContents, "clipboard-sanitized-write", allowed);
    expect(allowed).toHaveBeenCalledWith(true);
  });

  it("allows http(s) HtmlRenderItem subframes while keeping widget sandbox subframes airgapped", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const mainFrame = { url: "app://sidebar/index.html#context", parent: null };
    const htmlFrame = { url: "about:blank", parent: mainFrame };
    const widgetFrame = { url: "app://sidebar/__widget-sandbox.html?s=1", parent: mainFrame };

    const allowPrevent = vi.fn();
    win.webContents.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "http://127.0.0.1:3773/attachments/att_1/chart.html",
      frame: htmlFrame,
      initiator: mainFrame,
      preventDefault: allowPrevent,
    });
    expect(allowPrevent).not.toHaveBeenCalled();

    const blockWidgetPrevent = vi.fn();
    win.webContents.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "https://evil.example/",
      frame: widgetFrame,
      initiator: widgetFrame,
      preventDefault: blockWidgetPrevent,
    });
    expect(blockWidgetPrevent).toHaveBeenCalledTimes(1);
  });

  it("installs a native context menu on shellView with spellcheck, link, image, and edit actions", () => {
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    const fakeFrame = { url: "http://127.0.0.1:3773/attachments/att_1/chart.html" };
    const preventDefault = vi.fn();

    win.webContents.emit(
      "context-menu",
      { preventDefault },
      {
        misspelledWord: "teh",
        dictionarySuggestions: ["the", "tea"],
        linkURL: "https://example.com/docs",
        mediaType: "image",
        x: 42,
        y: 84,
        frame: fakeFrame,
        menuSourceType: "mouse",
        editFlags: { canCut: false, canCopy: true, canPaste: true, canSelectAll: true },
      },
    );

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.webContents.focused).toBe(1);
    expect(menuPopups).toHaveLength(1);
    const popup = menuPopups[0]!;
    expect(popup.options).toEqual({ window: win, frame: fakeFrame, sourceType: "mouse" });

    const labels = popup.template.map((item) => item.label ?? item.type);
    expect(labels).toEqual([
      "the",
      "tea",
      "separator",
      "Copy Link",
      "separator",
      "Copy Image",
      "separator",
      "Cut",
      "Copy",
      "Paste",
      "Select All",
    ]);

    const suggestionItem = popup.template.find((item) => item.label === "the");
    suggestionItem?.click?.(undefined as never, undefined, undefined as never);
    expect(win.webContents.replacedMisspellings).toEqual(["the"]);

    const copyLinkItem = popup.template.find((item) => item.label === "Copy Link");
    copyLinkItem?.click?.(undefined as never, undefined, undefined as never);
    expect(clipboardWriteTextMock).toHaveBeenCalledWith("https://example.com/docs");

    const copyImageItem = popup.template.find((item) => item.label === "Copy Image");
    copyImageItem?.click?.(undefined as never, undefined, undefined as never);
    expect(win.webContents.copiedImageCoords).toEqual([{ x: 42, y: 84 }]);

    expect(popup.template.find((item) => item.role === "cut")?.enabled).toBe(false);
    expect(popup.template.find((item) => item.role === "copy")?.enabled).toBe(true);
    expect(popup.template.find((item) => item.role === "paste")?.enabled).toBe(true);
    expect(popup.template.find((item) => item.role === "selectAll")?.enabled).toBe(true);
  });
});
