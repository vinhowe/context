import { EventEmitter } from "node:events";
import type { BaseWindow, Rectangle, Session, WebContents, WebContentsView } from "electron";
import type { ElectronChromeExtensions } from "electron-chrome-extensions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BROWSER_PARTITION,
  taskBrowserPartition,
  type BrowserTabEvent,
  type BrowserViewportLayout,
} from "../../shared/browser-ipc.js";

let nextWcId = 100;

class FakeWebContents extends EventEmitter {
  readonly id: number;
  destroyed = false;
  url = "about:blank";
  title = "";
  muted = false;
  focused = false;
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };

  constructor() {
    super();
    this.id = nextWcId++;
  }

  isDestroyed = (): boolean => this.destroyed;
  getURL = (): string => this.url;
  getTitle = (): string => this.title;
  isLoading = (): boolean => false;
  isCurrentlyAudible = (): boolean => false;
  isAudioMuted = (): boolean => this.muted;
  setAudioMuted = (muted: boolean): void => {
    this.muted = muted;
  };
  isDevToolsOpened = (): boolean => false;
  getZoomFactor = (): number => 1;
  setZoomFactor = (): void => undefined;
  setVisualZoomLevelLimits = (): Promise<void> => Promise.resolve();
  setWindowOpenHandler = (): void => undefined;
  focus = (): void => {
    this.focused = true;
  };
  loadURL = (url: string): Promise<void> => {
    this.url = url;
    return Promise.resolve();
  };
  close = (): void => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
  };
}

class FakeWebContentsView {
  static instances: FakeWebContentsView[] = [];
  readonly webContents = new FakeWebContents();
  bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };

  constructor() {
    FakeWebContentsView.instances.push(this);
  }

  setBackgroundColor = (): void => undefined;
  setBounds = (rect: Rectangle): void => {
    this.bounds = rect;
  };
}

const themeBus = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });

vi.mock("electron", () => ({
  nativeTheme: themeBus,
  WebContentsView: FakeWebContentsView,
}));

vi.mock("./dialogs.js", () => ({
  confirmExternalOpen: () => Promise.resolve(),
  wireBeforeUnload: () => undefined,
}));

const { BrowserTabPool } = await import("./tabs.js");

function makeFakeHost() {
  const children: WebContentsView[] = [];
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    contentView: {
      addChildView: (view: WebContentsView) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
        children.push(view);
      },
      removeChildView: (view: WebContentsView) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
      },
    },
  });
  return { win: win as unknown as BaseWindow, children };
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
    shellOnTop: false,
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
  return { x: 0, y: 0, rightInset: 0, bottomInset: 0, width: 0, height: 0, visible: false, shellOnTop: false };
}

function makeHarness(reentrantExtensions = false) {
  const { win, children } = makeFakeHost();
  const shellView = new FakeWebContentsView() as unknown as WebContentsView;
  const tabEvents: BrowserTabEvent[] = [];
  let tabsChangedCount = 0;
  let extRef: ElectronChromeExtensions | null = null;

  const pool = new BrowserTabPool({
    browserSession: {} as unknown as Session,
    getHost: () => win,
    getShellView: () => shellView,
    getExtensions: () => extRef,
    securityFor: () => "secure",
    onTabsChanged: () => {
      tabsChangedCount += 1;
    },
    onTabEvent: (ev) => tabEvents.push(ev),
    onTabClosed: () => undefined,
    onFindResult: () => undefined,
    onSaveUrlAs: () => undefined,
    onSavePage: () => undefined,
    onPrintPage: () => undefined,
    onInputAction: () => undefined,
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
    nextWcId = 100;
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
    expect(tabWc.focused).toBe(true);

    // Leaving Browser -> Agent (hiddenLayout) returns OS focus to shell.
    h.shellView.webContents.focused = false;
    h.pool.setLayout(hiddenLayout());
    expect(h.shellView.webContents.focused).toBe(true);

    // Returning to Browser focuses tab again; focusing a sibling Agent pane in a split returns focus to shell.
    tabWc.focused = false;
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(tabWc.focused).toBe(true);

    h.shellView.webContents.focused = false;
    const base = visibleLayoutFor(a.uid);
    h.pool.setLayout({
      ...base,
      slots: base.slots?.map((s) => ({ ...s, active: false })),
    });
    expect(h.shellView.webContents.focused).toBe(true);

    // Raising shellOnTop (e.g. Option+Tab switcher) also returns focus to shell, and lowering restores the tab.
    h.pool.setLayout(visibleLayoutFor(a.uid));
    h.shellView.webContents.focused = false;
    h.pool.setLayout({ ...visibleLayoutFor(a.uid), shellOnTop: true });
    expect(h.shellView.webContents.focused).toBe(true);

    tabWc.focused = false;
    h.pool.setLayout(visibleLayoutFor(a.uid));
    expect(tabWc.focused).toBe(true);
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
});
