import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserSessionStore, loadSavedSession, saveBrowserSession } from "./session-store.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "browser-session-"));
  temps.push(dir);
  return dir;
}

describe("BrowserSessionStore", () => {
  it("persists and restores open tabs, pinned URLs, and active index", () => {
    const dir = makeDir();
    saveBrowserSession(dir, {
      tabs: [
        {
          url: "https://mail.google.com/mail/u/0/#inbox",
          title: "Gmail",
          favicon: "",
          pinnedUrl: "https://mail.google.com/mail/u/0/",
        },
        { url: "https://github.com", title: "GitHub", favicon: "" },
        { url: "https://linear.app", title: "Linear", favicon: "" },
      ],
      activeIndex: 1,
    });
    expect(loadSavedSession(dir)).toEqual({
      tabs: [
        {
          url: "https://mail.google.com/mail/u/0/#inbox",
          title: "Gmail",
          favicon: "",
          pinnedUrl: "https://mail.google.com/mail/u/0/",
        },
        { url: "https://github.com", title: "GitHub", favicon: "" },
        { url: "https://linear.app", title: "Linear", favicon: "" },
      ],
      activeIndex: 1,
    });
  });

  it("tracks recently closed tabs in LIFO order and ignores about:blank", () => {
    const store = new BrowserSessionStore(makeDir());
    expect(store.canReopenClosed).toBe(false);
    store.recordClosed({ url: "about:blank", title: "Blank", favicon: "" });
    expect(store.canReopenClosed).toBe(false);
    store.recordClosed({ url: "https://a.com", title: "A", favicon: "" });
    store.recordClosed({ url: "https://b.com", title: "B", favicon: "" });
    expect(store.canReopenClosed).toBe(true);
    expect(store.popClosed()?.url).toBe("https://b.com");
    expect(store.popClosed()?.url).toBe("https://a.com");
    expect(store.popClosed()).toBeNull();
  });
});
