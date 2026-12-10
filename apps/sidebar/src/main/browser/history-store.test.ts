import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserHistoryStore } from "./history-store.js";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "browser-history-"));
  temps.push(dir);
  return dir;
}

describe("BrowserHistoryStore", () => {
  it("records visits, updates titles without inflating visit count, and ignores non-http URLs", () => {
    const dir = makeDir();
    const store = new BrowserHistoryStore(dir);
    store.recordVisit("about:blank", "Blank", 1000);
    store.recordVisit("chrome-extension://abc/popup.html", "Ext", 1000);
    expect(store.size).toBe(0);

    store.recordVisit("https://github.com/org/repo", "https://github.com/org/repo", 2000);
    store.updateTitle("https://github.com/org/repo", "Repo Title");
    const results = store.search("repo title");
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual({
      url: "https://github.com/org/repo",
      title: "Repo Title",
      visitCount: 1,
      lastVisitedAt: 2000,
    });
  });

  it("merges imported Chrome history entries and persists across reloads", () => {
    const dir = makeDir();
    const first = new BrowserHistoryStore(dir);
    first.recordVisit("https://docs.rs/tokio", "Tokio", 5000);
    const merged = first.mergeEntries([
      { url: "https://docs.rs/tokio", title: "Tokio Docs", visitCount: 12, lastVisitedAt: 8000 },
      { url: "https://linear.app/inbox", title: "Linear Inbox", visitCount: 4, lastVisitedAt: 9000 },
      { url: "file:///etc/hosts", title: "Local", visitCount: 1, lastVisitedAt: 9500 },
    ]);
    expect(merged).toBe(2);

    const reloaded = new BrowserHistoryStore(dir);
    expect(reloaded.size).toBe(2);
    expect(reloaded.search("tokio")[0]?.title).toBe("Tokio Docs");
    expect(reloaded.search("tokio")[0]?.visitCount).toBe(12);
    expect(reloaded.search("linear")[0]?.url).toBe("https://linear.app/inbox");

    reloaded.deleteEntry("https://docs.rs/tokio");
    expect(reloaded.list("", 10).map((e) => e.url)).toEqual(["https://linear.app/inbox"]);

    reloaded.recordVisit("https://old.example.com", "Old", 1000);
    reloaded.clearSince(5000);
    expect(reloaded.list("", 10).map((e) => e.url)).toEqual(["https://old.example.com"]);

    reloaded.clearSince(0);
    expect(reloaded.size).toBe(0);
  });
});
