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
  createDockedDevToolsView,
  createTabView,
  exportTabsSession,
  summarizeTab,
  wireTabWebContents,
} = await import("./tabs-events.js");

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
      uid: "tab-pinned",
      view: null,
      wc: null,
      url: "https://mail.google.com/mail/u/0/#inbox",
      title: "Gmail",
      favicon: "",
      pinnedUrl: "https://mail.google.com/mail/u/0/",
    };
    const regularTab = {
      id: -2,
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
    expect(exportTabsSession([pinnedTab, regularTab], -1)).toEqual({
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
    confirmExternalOpenMock.mockClear();
    const setUserAgent = vi.fn();
    const wc = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      getURL: () => "https://slack.com/signin",
      getTitle: () => "Slack",
      setUserAgent,
      setVisualZoomLevelLimits: () => Promise.resolve(),
      setWindowOpenHandler: vi.fn(),
    });
    const tab = {
      id: 1,
      uid: "tab-slack",
      view: null,
      wc: wc as never,
      url: "https://slack.com/signin",
      title: "Slack",
      favicon: "",
    };
    wireTabWebContents(tab, wc as never, {
      browserSession: FAKE_SESSION,
      getHost: () => null,
      getExtensions: () => null,
      onTabsChanged: () => undefined,
      onFindResult: () => undefined,
      onHtmlFullscreen: () => undefined,
      onOpenUrl: () => undefined,
      onSaveUrlAs: () => undefined,
      onSavePage: () => undefined,
      onPrintPage: () => undefined,
      onInspectElement: () => undefined,
      onDevToolsClosed: () => undefined,
      onInputAction: () => undefined,
      onDestroyed: () => undefined,
    });

    const googleRedirect = { preventDefault: vi.fn() };
    wc.emit("will-redirect", googleRedirect, "https://accounts.google.com/o/oauth2/v2/auth", false, true);
    expect(googleRedirect.preventDefault).not.toHaveBeenCalled();
    expect(setUserAgent).not.toHaveBeenCalled();

    const slackRedirect = { preventDefault: vi.fn() };
    wc.emit("will-redirect", slackRedirect, "slack://T123/magic-login", false, true);
    expect(slackRedirect.preventDefault).toHaveBeenCalledTimes(1);
    expect(confirmExternalOpenMock).toHaveBeenCalledWith(null, "slack://T123/magic-login");
  });
});
