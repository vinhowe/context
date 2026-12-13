import type { BaseWindow, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createThemeBus,
  FakeBaseWindow,
  type FakeWebContents,
  FakeWebContentsView,
  resetWcIds,
} from "$tests/test-electron-fakes";
import {
  BROWSER_PARTITION,
  taskBrowserPartition,
  type BrowserTabEvent,
  type BrowserViewportLayout,
} from "../../shared/browser-ipc.js";

const themeBus = createThemeBus(true);
const confirmExternalOpenMock = vi.fn(() => Promise.resolve());

vi.mock("electron", () => ({
  nativeTheme: themeBus,
  WebContentsView: FakeWebContentsView,
}));

vi.mock("./dialogs.js", () => ({
  confirmExternalOpen: confirmExternalOpenMock,
  wireBeforeUnload: () => undefined,
}));

const {
  BROWSER_PAGE_BACKGROUND,
  BrowserTabPool,
  createDockedDevToolsView,
  createTabView,
  exportTabsSession,
  summarizeTab,
} = await import("./tabs.js");

const FAKE_SESSION = {} as unknown as Session;

function makeFakeHost() {
  const win = new FakeBaseWindow({}, { bounds: { x: 0, y: 0, width: 1200, height: 800 } });
  win.focused = true;
  return {
    win: win as unknown as BaseWindow,
    children: win.contentView.children as unknown as WebContentsView[],
  };
}

function visibleLayoutFor(tabUid: string): BrowserViewportLayout {
  return {
    x: 240,
    y: 44,
    rightInset: 0,
    bottomInset: 0,
    width: 960,
    height: 756,
    visible: true,
    pagesHidden: false,
    slots: [
      {
        tabUid,
        x: 240,
        y: 44,
        rightInset: 0,
        bottomInset: 0,
        width: 960,
        height: 756,
        active: true,
      },
    ],
  };
}

function hiddenLayout(): BrowserViewportLayout {
  return { x: 0, y: 0, rightInset: 0, bottomInset: 0, width: 0, height: 0, visible: false, pagesHidden: false };
}

function makeHarness(reentrantExtensions = false) {
  const { win, children } = makeFakeHost();
  const shellView = new FakeWebContentsView() as unknown as WebContentsView;
  const tabEvents: BrowserTabEvent[] = [];
  let tabsChangedCount = 0;
  let extRef: ElectronChromeExtensions | null = null;

  const pool = new BrowserTabPool({
    browserSession: FAKE_SESSION,
    getHost: () => win,
    getShellView: () => shellView,
    getExtensions: () => extRef,
    securityFor: () => "secure",
    onTabsChanged: () => {
      tabsChangedCount += 1;
    },
    onTabEvent: (ev) => tabEvents.push(ev),
  });

  if (reentrantExtensions) {
    extRef = {
      addTab: () => undefined,
      selectTab: (wc: WebContents) => pool.selectFromExtension(wc.id),
      removeTab: (wc: WebContents) => pool.closeFromExtension(wc.id),
    } as unknown as ElectronChromeExtensions;
  }

  pool.attachHost(win);
  return {
    pool,
    win,
    shellView: shellView as unknown as FakeWebContentsView,
    children,
    tabEvents,
    tabsChangedCount: () => tabsChangedCount,
    resetEvents: () => {
      tabEvents.length = 0;
      tabsChangedCount = 0;
    },
  };
}

describe("BrowserTabPool state machine & async IPC races", () => {
  beforeEach(() => {
    FakeWebContentsView.instances = [];
    resetWcIds(100);
    themeBus.shouldUseDarkColors = true;
    themeBus.removeAllListeners();
    confirmExternalOpenMock.mockClear();
  });

  afterEach(() => {
    themeBus.removeAllListeners();
  });

  it("never oscillates when a stale setLayout for the previous tab races renderer createTab", () => {
    const h = makeHarness();
    const a = h.pool.create(h.win, "https://example.com", true, false);
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(h.children).toHaveLength(1);
    h.resetEvents();

    // Renderer opens a new tab (emitEvent = false) -> main switches activeUid to B.
    const b = h.pool.create(h.win, "https://www.linkedin.com/", true, false);
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([]);

    // Stale in-flight setLayout for Tab A arrives before renderer emits Tab B's layout.
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([]);

    // Renderer's layout for Tab B arrives -> settles permanently on Tab B.
    h.pool.setLayout(visibleLayoutFor(b.uid));
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.children).toHaveLength(1);
    expect(h.children[0]?.webContents.id).toBe(b.wc.id);
    expect(h.tabEvents).toEqual([]);
  });

  it("materializes lazy tabs once with immutable uid under both setLayout-first and select-first orderings", () => {
    const h = makeHarness();
    h.pool.restoreLazy({
      tabs: [
        { uid: "lazy-1", url: "https://one.test/", title: "One", favicon: "" },
        { uid: "lazy-2", url: "https://two.test/", title: "Two", favicon: "" },
      ],
      activeIndex: 0,
    });
    expect(h.pool.summaries().map((t) => [t.uid, t.unloaded, t.webContentsId])).toEqual([
      ["lazy-1", true, null],
      ["lazy-2", true, null],
    ]);
    h.resetEvents();

    // Ordering A: setLayout(lazy-2) arrives BEFORE select(lazy-2).
    h.pool.setLayout(visibleLayoutFor("lazy-2"));
    const afterLayout = h.pool.summaries().find((t) => t.uid === "lazy-2");
    expect(afterLayout?.unloaded).toBe(false);
    expect(afterLayout?.webContentsId).toBeTypeOf("number");
    expect(h.pool.activeTabUid).toBe("lazy-1");
    expect(h.tabEvents).toEqual([]);

    const viewsBeforeSelect = FakeWebContentsView.instances.length;
    h.pool.select("lazy-2");
    expect(FakeWebContentsView.instances.length).toBe(viewsBeforeSelect);
    expect(h.pool.activeTabUid).toBe("lazy-2");
    expect(h.tabEvents).toEqual([]);

    // Ordering B: select(lazy-1) arrives BEFORE setLayout(lazy-1).
    h.pool.select("lazy-1");
    const lazy1 = h.pool.summaries().find((t) => t.uid === "lazy-1");
    expect(lazy1?.unloaded).toBe(false);
    expect(h.pool.activeTabUid).toBe("lazy-1");
    expect(h.children[0]?.webContents.id).toBe(lazy1?.webContentsId);
    expect(h.tabEvents).toEqual([]);
  });

  it("handles reentrant electron-chrome-extensions callbacks without recursion and honors external extension switches", () => {
    const h = makeHarness(true);
    const a = h.pool.create(h.win, "https://a.test/", true, false);
    const b = h.pool.create(h.win, "https://b.test/", false, false);
    h.resetEvents();

    // Reentrant selectTab + discard + close must not stack-overflow.
    h.pool.select(b.uid);
    expect(h.pool.activeTabUid).toBe(b.uid);
    h.pool.discard(b.uid);
    expect(h.pool.summaries().find((t) => t.uid === b.uid)?.unloaded).toBe(true);

    // External extension-initiated switch back to Tab A emits discrete `activated`.
    h.resetEvents();
    h.pool.selectFromExtension(a.wc.id);
    expect(h.pool.activeTabUid).toBe(a.uid);
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: a.uid }]);

    // Closing Tab A cleanly removes it and falls back to Tab B via `closed`.
    h.resetEvents();
    h.pool.close(a.uid);
    expect(h.pool.has(a.uid)).toBe(false);
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([{ kind: "closed", uid: a.uid, nextUid: b.uid }]);
  });

  it("emits discrete tab events only for main-originated actions and sleeps pinned tabs cleanly", () => {
    const h = makeHarness();
    const a = h.pool.create(h.win, "https://mail.google.com/", true, true);
    expect(h.tabEvents).toEqual([{ kind: "created", uid: a.uid, active: true, url: "https://mail.google.com/" }]);

    h.pool.togglePin(a.uid);
    h.resetEvents();

    const b = h.pool.create(h.win, "https://github.com/", false, true);
    expect(h.tabEvents).toEqual([{ kind: "created", uid: b.uid, active: false, url: "https://github.com/" }]);

    h.resetEvents();
    h.pool.step(1);
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: b.uid }]);

    h.resetEvents();
    h.pool.jumpToIndex(0);
    expect(h.pool.activeTabUid).toBe(a.uid);
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: a.uid }]);

    // Closing a pinned active tab discards it (keeps it in the pool) and activates Tab B.
    h.resetEvents();
    h.pool.close(a.uid);
    expect(h.pool.has(a.uid)).toBe(true);
    expect(h.pool.summaries().find((t) => t.uid === a.uid)?.unloaded).toBe(true);
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: b.uid }]);
  });

  it("detaches native WebContentsViews immediately on Browser -> Chat and re-attaches on return", () => {
    const h = makeHarness();
    const a = h.pool.create(h.win, "https://example.com/", true, false);

    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(h.children).toHaveLength(1);

    h.pool.setLayout(hiddenLayout());
    expect(h.children).toHaveLength(0);

    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(h.children).toHaveLength(1);
    expect(h.children[0]?.webContents.id).toBe(a.wc.id);
  });

  it("returns OS focus to shellWebContents when leaving a browser tab for an agent pane, overlay, or inactive split", () => {
    const h = makeHarness();
    const a = h.pool.create(h.win, "https://example.com/", true, false);
    const tabWc = a.wc as unknown as FakeWebContents;

    // Activating browser tab focuses its WebContents.
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(tabWc.focused).toBeGreaterThan(0);

    // Leaving Browser -> Agent (hiddenLayout) returns OS focus to shell.
    h.shellView.webContents.focused = 0;
    h.pool.setLayout(hiddenLayout());
    expect(h.shellView.webContents.focused).toBeGreaterThan(0);

    // Returning to Browser focuses tab again; focusing a sibling Agent pane in a split returns focus to shell.
    tabWc.focused = 0;
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(tabWc.focused).toBeGreaterThan(0);

    h.shellView.webContents.focused = 0;
    const base = visibleLayoutFor(a.uid);
    h.pool.setLayout({
      ...base,
      slots: base.slots?.map((s) => ({ ...s, active: false })),
    });
    expect(h.shellView.webContents.focused).toBeGreaterThan(0);

    // Hiding Layer 1 pages (e.g. fallback shell modal) returns focus to shell, and unhiding restores the tab.
    h.pool.setLayout(visibleLayoutFor(a.uid));
    h.shellView.webContents.focused = 0;
    h.pool.setLayout({ ...visibleLayoutFor(a.uid), pagesHidden: true });
    expect(h.shellView.webContents.focused).toBeGreaterThan(0);

    tabWc.focused = 0;
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(tabWc.focused).toBeGreaterThan(0);

    // While a shell text input holds focus (shellHasFocus), toggling pagesHidden never steals focus
    // back into the browser tab or redundantly re-focuses an already-focused shell.
    h.shellView.webContents.focused = 0;
    h.shellView.webContents.currentlyFocused = true;
    h.pool.setLayout({ ...visibleLayoutFor(a.uid), pagesHidden: true, shellHasFocus: true });
    expect(h.shellView.webContents.focused).toBe(0);

    tabWc.focused = 0;
    h.pool.setLayout({ ...visibleLayoutFor(a.uid), pagesHidden: false, shellHasFocus: true });
    expect(tabWc.focused).toBe(0);

    // Once the shell input blurs (shellHasFocus -> false), focus returns cleanly to the browser tab.
    h.shellView.webContents.currentlyFocused = false;
    h.pool.setLayout({ ...visibleLayoutFor(a.uid), pagesHidden: false, shellHasFocus: false });
    expect(tabWc.focused).toBeGreaterThan(0);

    // Focusing Layer 2 overlay does not steal focus back into the tab, and hiding Layer 2 restores the active tab.
    tabWc.focused = 0;
    expect(h.pool.syncOverlayFocus(true)).toBe(false);
    expect(tabWc.focused).toBe(0);
    expect(h.pool.syncOverlayFocus(false)).toBe(true);
    expect(tabWc.focused).toBeGreaterThan(0);
  });

  it("sets a white #ffffff backing color for web page tabs in both dark and light modes", () => {
    themeBus.shouldUseDarkColors = true;
    createTabView(FAKE_SESSION);
    const darkTab = FakeWebContentsView.instances[0];
    expect(darkTab?.backgroundHistory).toEqual([BROWSER_PAGE_BACKGROUND]);
    expect(BROWSER_PAGE_BACKGROUND).toBe("#ffffff");

    themeBus.shouldUseDarkColors = false;
    themeBus.emit("updated");
    createTabView(FAKE_SESSION);
    const lightTab = FakeWebContentsView.instances[1];
    expect(lightTab?.backgroundHistory).toEqual(["#ffffff"]);
    expect(darkTab?.backgroundHistory).toEqual(["#ffffff"]);
    expect(themeBus.listenerCount("updated")).toBe(0);
  });

  it("keeps docked DevTools theme-matched and cleans up its nativeTheme listener on destroy", () => {
    themeBus.shouldUseDarkColors = true;
    createDockedDevToolsView(() => undefined);
    const dt = FakeWebContentsView.instances[0];
    expect(dt?.backgroundHistory).toEqual(["#171717"]);
    expect(themeBus.listenerCount("updated")).toBe(1);

    themeBus.shouldUseDarkColors = false;
    themeBus.emit("updated");
    expect(dt?.backgroundHistory).toEqual(["#171717", "#fafafa"]);

    themeBus.shouldUseDarkColors = true;
    themeBus.emit("updated");
    expect(dt?.backgroundHistory).toEqual(["#171717", "#fafafa", "#171717"]);

    if (dt) {
      dt.webContents.destroyed = true;
      dt.webContents.emit("destroyed");
    }
    expect(themeBus.listenerCount("updated")).toBe(0);

    themeBus.shouldUseDarkColors = false;
    themeBus.emit("updated");
    expect(dt?.backgroundHistory).toEqual(["#171717", "#fafafa", "#171717"]);
  });

  it("summarizes and exports pinnedUrl for pinned tabs", () => {
    const pinnedTab = {
      uid: "tab-pinned",
      view: null,
      wc: null,
      url: "https://mail.google.com/mail/u/0/#inbox",
      title: "Gmail",
      favicon: "",
      pinnedUrl: "https://mail.google.com/mail/u/0/",
    };
    const regularTab = {
      uid: "tab-regular",
      view: null,
      wc: null,
      url: "https://github.com/",
      title: "GitHub",
      favicon: "",
    };
    expect(summarizeTab(pinnedTab, () => "secure")).toMatchObject({
      pinned: true,
      pinnedUrl: "https://mail.google.com/mail/u/0/",
    });
    expect(summarizeTab(regularTab, () => "secure").pinned).toBe(false);
    expect(exportTabsSession([pinnedTab, regularTab], "tab-pinned")).toEqual({
      tabs: [
        {
          uid: "tab-pinned",
          url: "https://mail.google.com/mail/u/0/#inbox",
          title: "Gmail",
          favicon: "",
          pinnedUrl: "https://mail.google.com/mail/u/0/",
        },
        { uid: "tab-regular", url: "https://github.com/", title: "GitHub", favicon: "" },
      ],
      activeIndex: 0,
    });
  });

  it("never calls setUserAgent on Google SSO redirects and intercepts external scheme redirects", () => {
    const h = makeHarness();
    const { wc } = h.pool.create(h.win, "https://slack.com/signin", true, false);
    const setUserAgent = vi.fn();
    Object.assign(wc, { setUserAgent });

    const googleRedirect = { preventDefault: vi.fn() };
    (wc as unknown as { emit: (ev: string, ...args: unknown[]) => void }).emit(
      "will-redirect",
      googleRedirect,
      "https://accounts.google.com/o/oauth2/v2/auth",
      false,
      true,
    );
    expect(googleRedirect.preventDefault).not.toHaveBeenCalled();
    expect(setUserAgent).not.toHaveBeenCalled();

    const slackRedirect = { preventDefault: vi.fn() };
    (wc as unknown as { emit: (ev: string, ...args: unknown[]) => void }).emit(
      "will-redirect",
      slackRedirect,
      "slack://T123/magic-login",
      false,
      true,
    );
    expect(slackRedirect.preventDefault).toHaveBeenCalledTimes(1);
    expect(confirmExternalOpenMock).toHaveBeenCalledWith(h.win, "slack://T123/magic-login");
  });

  it("supports per-task scoped partitions, skips extensions on scoped tabs, reloads immediately on partition switch, and suppresses private history/closed stack", () => {
    const { win } = makeFakeHost();
    const shellView = new FakeWebContentsView() as unknown as WebContentsView;
    const resolvedPartitions: string[] = [];
    const extCalls: string[] = [];
    const recordedVisits: string[] = [];
    const closedTabs: string[] = [];
    const privateUids = new Set<string>();

    const extRef = {
      addTab: (wc: WebContents) => extCalls.push(`add:${String(wc.id)}`),
      selectTab: (wc: WebContents) => extCalls.push(`select:${String(wc.id)}`),
      removeTab: (wc: WebContents) => extCalls.push(`remove:${String(wc.id)}`),
    } as unknown as ElectronChromeExtensions;

    const pool = new BrowserTabPool({
      browserSession: { name: BROWSER_PARTITION } as unknown as Session,
      resolveSession: (partition) => {
        resolvedPartitions.push(partition);
        return { name: partition } as unknown as Session;
      },
      shouldRecordVisit: (tab) => !privateUids.has(tab.uid),
      shouldRecordClosed: (tab) => !privateUids.has(tab.uid),
      getHost: () => win,
      getShellView: () => shellView,
      getExtensions: () => extRef,
      securityFor: () => "secure",
      onTabsChanged: () => undefined,
      onTabClosed: (rec) => closedTabs.push(rec.url),
      onVisit: (url) => recordedVisits.push(url),
      onFindResult: () => undefined,
      onSaveUrlAs: () => undefined,
      onSavePage: () => undefined,
      onPrintPage: () => undefined,
      onInputAction: () => undefined,
    });
    pool.attachHost(win);

    const scopedPartition = taskBrowserPartition("task-secret");
    const scoped = pool.create(win, "https://private.example/", true, false, scopedPartition);
    expect(resolvedPartitions).toContain(scopedPartition);
    expect(extCalls).toEqual([]);
    expect(pool.partitionOf(scoped.uid)).toBe(scopedPartition);
    expect(pool.summaries()[0]?.partition).toBe(scopedPartition);

    // Layer A: visits & close events on private tabs are suppressed from global history & Cmd+Shift+T.
    privateUids.add(scoped.uid);
    (scoped.wc as unknown as FakeWebContents).emit("did-navigate", {}, "https://private.example/secret");
    expect(recordedVisits).toEqual([]);

    // Switching partition to shared immediately reloads the tab in BROWSER_PARTITION and registers with extensions.
    pool.setTabPartition([scoped.uid], BROWSER_PARTITION);
    expect(pool.partitionOf(scoped.uid)).toBe(BROWSER_PARTITION);
    expect(pool.summaries()[0]?.partition).toBeUndefined();
    expect(extCalls.some((c) => c.startsWith("add:"))).toBe(true);

    // Switching back to scoped removes from default extensions and reloads in scoped partition.
    extCalls.length = 0;
    pool.setTabPartition([scoped.uid], scopedPartition);
    expect(extCalls.some((c) => c.startsWith("remove:"))).toBe(true);
    expect(pool.partitionOf(scoped.uid)).toBe(scopedPartition);

    // Closing a private tab omits it from the global closed-tab stack.
    pool.close(scoped.uid);
    expect(closedTabs).toEqual([]);
  });

  it("never restores a scoped-partition tab as activeTabUid on cold boot", () => {
    const h = makeHarness();
    const scopedPartition = taskBrowserPartition("task-secret");
    h.pool.restoreLazy({
      activeIndex: 0,
      tabs: [
        { uid: "priv-1", url: "https://private.example/", title: "Secret", favicon: "", partition: scopedPartition },
        { uid: "pub-1", url: "https://public.example/", title: "Public", favicon: "" },
      ],
    });
    expect(h.pool.activeTabUid).toBe("pub-1");

    const hOnlyScoped = makeHarness();
    hOnlyScoped.pool.restoreLazy({
      activeIndex: 0,
      tabs: [
        { uid: "priv-1", url: "https://private.example/", title: "Secret", favicon: "", partition: scopedPartition },
      ],
    });
    expect(hOnlyScoped.pool.activeTabUid).toBeNull();
  });

  it("prevents stale single-slot setLayout and non-split focus bounces from flashing between tabs", () => {
    const h = makeHarness();
    const a = h.pool.create(h.win, "https://a.example/", true, false);
    const b = h.pool.create(h.win, "https://b.example/", false, false);
    const slotRect = { x: 240, y: 40, rightInset: 0, bottomInset: 0, width: 900, height: 700 };

    // Mount Tab A in single-slot layout.
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      slots: [{ ...slotRect, tabUid: a.uid, active: true }],
    });
    h.tabEvents.length = 0;

    // Switch to Tab B, then simulate a stale pre-switch setLayout(A) + delayed focus bounce on Tab A.
    h.pool.select(b.uid);
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      slots: [{ ...slotRect, tabUid: a.uid, active: true }],
    });
    (a.wc as unknown as { emit: (ev: string) => void }).emit("focus");

    // Tab B stays active and mounted; zero ping-pong `activated: A` events emitted.
    expect(h.pool.activeTabUid).toBe(b.uid);
    expect(h.tabEvents).toEqual([]);

    // In a real 2-tab split, clicking inside the unfocused mounted pane DOES emit `activated`.
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      slots: [
        { ...slotRect, width: 450, tabUid: b.uid, active: true },
        { ...slotRect, x: 690, width: 450, tabUid: a.uid, active: false },
      ],
    });
    (a.wc as unknown as { emit: (ev: string) => void }).emit("focus");
    expect(h.pool.activeTabUid).toBe(a.uid);
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: a.uid }]);
  });

  it("emits activated when clicking the sole browser pane in a mixed split and resists stale Layer 0 blur layouts", () => {
    const h = makeHarness();
    const tab = h.pool.create(h.win, "https://docs.example/", true, false);
    const slotRect = { x: 600, y: 40, rightInset: 0, bottomInset: 0, width: 520, height: 700 };

    // Mixed split: Agent pane (Layer 0) is focused, so the lone browser slot has active: false.
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      shellHasFocus: true,
      slots: [{ ...slotRect, tabUid: tab.uid, active: false }],
    });
    h.tabEvents.length = 0;

    // User clicks into the browser webpage -> native WebContents receives focus.
    (tab.wc as unknown as { isFocused: () => boolean }).isFocused = () => true;
    (tab.wc as unknown as { emit: (ev: string) => void }).emit("focus");
    expect(h.tabEvents).toEqual([{ kind: "activated", uid: tab.uid }]);

    // In-flight blur layout from Layer 0 (shellHasFocus: false, slot.active: false) arrives before
    // Layer 0 processes `activated` -> must NOT yank focus back to shellView.
    const shellFocusBefore = h.shellView.webContents.focused;
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      shellHasFocus: false,
      slots: [{ ...slotRect, tabUid: tab.uid, active: false }],
    });
    expect(h.shellView.webContents.focused).toBe(shellFocusBefore);

    // Post-activation layout confirms slot.active: true cleanly.
    h.pool.setLayout({
      ...slotRect,
      visible: true,
      pagesHidden: false,
      shellHasFocus: false,
      slots: [{ ...slotRect, tabUid: tab.uid, active: true }],
    });
    expect(h.shellView.webContents.focused).toBe(shellFocusBefore);
  });
});
