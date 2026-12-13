import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createThemeBus, FakeBaseWindow, FakeWebContentsView, useTempDirs } from "$tests/test-electron-fakes";

const ipcBus = new EventEmitter();
const appBus = Object.assign(new EventEmitter(), { focus: vi.fn() });
const themeBus = createThemeBus(true);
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
  const makeDir = useTempDirs("context-win-");
  let dir = "";

  beforeEach(() => {
    dir = makeDir();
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

  it("mounts a static opaque shell (Layer 0) and pre-warmed transparent hidden overlay (Layer 2)", () => {
    themeBus.shouldUseDarkColors = true;
    const { context } = makeContextWindow();
    context.warm();
    const win = FakeBaseWindow.instances[0]!;
    expect(win.contentView.children).toHaveLength(2);
    const [shell, overlay] = win.contentView.children;
    expect(shell?.webContents.loadedUrl).toBe("app://sidebar/index.html#context");
    expect(shell?.backgroundColor).toBe("#171717");
    expect(overlay?.webContents.loadedUrl).toBe("app://sidebar/index.html#overlay");
    expect(overlay?.backgroundColor).toBe("#00000000");
    expect(overlay?.visible).toBe(false);

    // Theme update keeps shell opaque and matched to nativeTheme while overlay stays transparent.
    themeBus.shouldUseDarkColors = false;
    themeBus.emit("updated");
    expect(shell?.backgroundColor).toBe("#fafafa");
    expect(overlay?.backgroundColor).toBe("#00000000");
  });

  it("coordinates Layer 2 overlay presented handshake, rect clamping, focus handoff, and event relay", () => {
    const focusEvents: boolean[] = [];
    const { context } = makeContextWindow();
    context.setOverlayFocusListener((focused) => {
      focusEvents.push(focused);
      return false;
    });
    context.show({ kind: "focus" });
    const win = FakeBaseWindow.instances[0]!;
    win.emitReady();
    const [shell, overlay] = win.contentView.children;
    expect(shell).toBeDefined();
    expect(overlay).toBeDefined();
    if (!shell || !overlay) return;

    ipcBus.emit("context-overlay:ready", { sender: overlay.webContents });

    // Non-focusing omnibox update waits for presented handshake and applies measured rect without focusing overlay.
    const omniboxUpdate = {
      seq: 1,
      focus: false,
      bounds: { kind: "rect", x: 100, y: 44, width: 420, height: 180 },
      surface: {
        kind: "omnibox",
        anchor: { x: 108, y: 48, width: 400, height: 0 },
        typedPrefix: "git",
        selectedIndex: 0,
        items: [],
      },
    };
    ipcBus.emit("context-overlay:update", { sender: shell.webContents }, omniboxUpdate);
    expect(overlay.visible).toBe(false);
    expect(overlay.webContents.sent).toEqual([{ channel: "context-overlay:update", payload: omniboxUpdate }]);

    ipcBus.emit(
      "context-overlay:presented",
      { sender: overlay.webContents },
      { seq: 1, visible: true, bounds: { kind: "rect", x: 100, y: 44, width: 420, height: 240 } },
    );
    expect(overlay.visible).toBe(true);
    expect(overlay.bounds).toEqual({ x: 100, y: 44, width: 420, height: 240 });
    expect(overlay.webContents.focused).toBe(0);
    expect(context.isOverlayFocused()).toBe(false);

    // Events emitted from #overlay relay back to shellView.
    const pickEvent = { target: "omnibox", type: "pick", index: 0, newTab: false };
    ipcBus.emit("context-overlay:event", { sender: overlay.webContents }, pickEvent);
    expect(shell.webContents.sent).toContainEqual({ channel: "context-overlay:event", payload: pickEvent });

    // In-place update to an already-visible rect surface waits for `#overlay`'s measured presented ack
    // instead of snapping to the shell's estimated bounds and ping-ponging back 1ms later.
    const omniboxHoverUpdate = {
      ...omniboxUpdate,
      seq: 2,
      bounds: { kind: "rect", x: 100, y: 44, width: 420, height: 390 },
      surface: { ...omniboxUpdate.surface, selectedIndex: 1 },
    };
    ipcBus.emit("context-overlay:update", { sender: shell.webContents }, omniboxHoverUpdate);
    expect(overlay.bounds).toEqual({ x: 100, y: 44, width: 420, height: 240 });
    ipcBus.emit(
      "context-overlay:presented",
      { sender: overlay.webContents },
      { seq: 2, visible: true, bounds: { kind: "rect", x: 100, y: 44, width: 420, height: 240 } },
    );
    expect(overlay.bounds).toEqual({ x: 100, y: 44, width: 420, height: 240 });

    // Focusing MRU update expands to full window, focuses overlay, and restores focus on hide.
    const mruUpdate = {
      seq: 3,
      focus: true,
      bounds: { kind: "full" },
      surface: { kind: "mru-tasks", selectedIndex: 0, tasks: [] },
    };
    ipcBus.emit("context-overlay:update", { sender: shell.webContents }, mruUpdate);
    expect(overlay.bounds).toEqual({ x: 0, y: 0, width: 1120, height: 760 });
    expect(overlay.webContents.focused).toBe(1);
    expect(context.isOverlayFocused()).toBe(true);

    shell.webContents.focused = 0;
    ipcBus.emit(
      "context-overlay:update",
      { sender: shell.webContents },
      { seq: 4, focus: false, bounds: { kind: "full" }, surface: { kind: "none" } },
    );
    expect(overlay.visible).toBe(false);
    expect(context.isOverlayFocused()).toBe(false);
    expect(focusEvents).toEqual([true, false]);
    expect(shell.webContents.focused).toBe(1);
  });

  it("rejects non-focusing visible overlays that request full-window bounds", () => {
    const { context } = makeContextWindow();
    context.show({ kind: "focus" });
    const win = FakeBaseWindow.instances[0]!;
    win.emitReady();
    const [shell, overlay] = win.contentView.children;
    if (!shell || !overlay) throw new Error("expected shell and overlay views");

    ipcBus.emit("context-overlay:ready", { sender: overlay.webContents });

    // Malformed / boundary-violating full-window non-focusing overlay is dropped before reaching Layer 2.
    ipcBus.emit(
      "context-overlay:update",
      { sender: shell.webContents },
      {
        seq: 1,
        focus: false,
        bounds: { kind: "full" },
        surface: { kind: "stage-drop", state: { label: "Tab", zone: "right" } },
      },
    );
    expect(overlay.visible).toBe(false);
    expect(overlay.webContents.sent).toEqual([]);

    // Valid rect-bounded non-focusing overlay still works, and an ack trying to widen it to `full` is ignored.
    const validRect = { kind: "rect", x: 320, y: 40, width: 500, height: 600 };
    ipcBus.emit(
      "context-overlay:update",
      { sender: shell.webContents },
      {
        seq: 2,
        focus: false,
        bounds: validRect,
        surface: { kind: "stage-drop", state: { label: "Tab", zone: "right" } },
      },
    );
    ipcBus.emit(
      "context-overlay:presented",
      { sender: overlay.webContents },
      {
        seq: 2,
        visible: true,
        bounds: { kind: "full" },
      },
    );
    expect(overlay.visible).toBe(true);
    expect(overlay.bounds).toEqual({ x: 320, y: 40, width: 500, height: 600 });
  });

  it("forwards before-input-event from Layer 2 overlayView to onBeforeInput", () => {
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
    const overlay = win.contentView.children[1]!;
    overlay.webContents.emit(
      "before-input-event",
      { preventDefault: vi.fn() },
      { type: "keyDown", key: "Tab", meta: false, shift: false, alt: false, control: true, isAutoRepeat: false },
    );
    expect(onBeforeInput).toHaveBeenCalledTimes(1);
  });
});
