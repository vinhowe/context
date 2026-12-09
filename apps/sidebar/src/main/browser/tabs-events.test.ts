import { EventEmitter } from "node:events";
import type { Session } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeWebContents extends EventEmitter {
  destroyed: boolean;
  isDestroyed: () => boolean;
}

class FakeWebContentsView {
  static instances: FakeWebContentsView[] = [];
  readonly options: Record<string, unknown>;
  readonly webContents: FakeWebContents;
  readonly backgroundHistory: string[] = [];

  constructor(options: Record<string, unknown>) {
    this.options = options;
    this.webContents = Object.assign(new EventEmitter(), {
      destroyed: false,
      isDestroyed() {
        return this.destroyed;
      },
    });
    FakeWebContentsView.instances.push(this);
  }

  setBackgroundColor(color: string): void {
    this.backgroundHistory.push(color);
  }
}

const themeBus = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });

vi.mock("electron", () => ({
  nativeTheme: themeBus,
  WebContentsView: FakeWebContentsView,
}));

const {
  BROWSER_PAGE_BACKGROUND,
  createDockedDevToolsView,
  createTabView,
  exportTabsSession,
  loadUrlWithAuthUa,
  summarizeTab,
  syncGoogleAuthUserAgent,
} = await import("./tabs-events.js");
const { firefoxUserAgent } = await import("./helpers.js");

const FAKE_SESSION = {} as unknown as Session;

describe("browser WebContentsView backing colors (ctx-590fc2)", () => {
  beforeEach(() => {
    FakeWebContentsView.instances = [];
    themeBus.shouldUseDarkColors = true;
    themeBus.removeAllListeners();
  });

  afterEach(() => {
    themeBus.removeAllListeners();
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
      id: -1,
      view: null,
      wc: null,
      url: "https://mail.google.com/mail/u/0/#inbox",
      title: "Gmail",
      favicon: "",
      pinnedUrl: "https://mail.google.com/mail/u/0/",
    };
    const regularTab = {
      id: -2,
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
    expect(exportTabsSession([pinnedTab, regularTab], -1)).toEqual({
      tabs: [
        {
          url: "https://mail.google.com/mail/u/0/#inbox",
          title: "Gmail",
          favicon: "",
          pinnedUrl: "https://mail.google.com/mail/u/0/",
        },
        { url: "https://github.com/", title: "GitHub", favicon: "" },
      ],
      activeIndex: 0,
    });
  });

  it("applies Firefox UA before loadURL starts on Google auth URLs and restores Chrome UA when leaving", async () => {
    const calls: string[] = [];
    const sessionUa = "Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36";
    const fakeWc = {
      isDestroyed: () => false,
      session: { getUserAgent: () => sessionUa },
      setUserAgent: (ua: string) => calls.push(`set:${ua}`),
      loadURL: (url: string, opts?: { userAgent?: string }) => {
        calls.push(`load:${url}:${opts?.userAgent ?? ""}`);
        return Promise.resolve();
      },
    };
    const fx = firefoxUserAgent();

    await loadUrlWithAuthUa(fakeWc as never, "https://accounts.google.com/AddSession");
    expect(calls).toEqual([`set:${fx}`, `load:https://accounts.google.com/AddSession:${fx}`]);

    // Blank/about:blank intermediate navigations must not clobber the Firefox UA mid-flow.
    calls.length = 0;
    syncGoogleAuthUserAgent(fakeWc as never, "about:blank");
    expect(calls).toEqual([]);

    // Leaving Google restores the session Chrome UA once.
    await loadUrlWithAuthUa(fakeWc as never, "https://github.com/");
    expect(calls).toEqual([`set:${sessionUa}`, "load:https://github.com/:"]);
  });
});
