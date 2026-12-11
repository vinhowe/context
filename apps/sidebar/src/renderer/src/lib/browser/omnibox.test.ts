import { describe, expect, it } from "vitest";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { buildOmniboxItems, cleanDisplayUrl, computeInlineCompletion, highlightText, looksLikeUrl } from "./omnibox";

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0);

function makeTab(
  overrides: Partial<BrowserTabSummary> & { uid: string; url: string; title: string },
): BrowserTabSummary {
  return {
    webContentsId: 1,
    loading: false,
    unloaded: false,
    audible: false,
    muted: false,
    crashed: false,
    devtoolsOpen: false,
    canGoBack: false,
    canGoForward: false,
    zoom: 100,
    favicon: "",
    security: "secure",
    pinned: false,
    ...overrides,
  };
}

describe("omnibox ranking & inline completion", () => {
  it("classifies URLs vs search queries and strips scheme/www cleanly", () => {
    expect(looksLikeUrl("github.com")).toBe(true);
    expect(looksLikeUrl("localhost:5173/test")).toBe(true);
    expect(looksLikeUrl("how to cook pasta")).toBe(false);
    expect(cleanDisplayUrl("https://www.github.com/")).toBe("github.com");
    expect(cleanDisplayUrl("https://news.ycombinator.com/news")).toBe("news.ycombinator.com/news");
  });

  it("ranks frecency history, open tabs, and Google suggestions without duplicates", () => {
    const items = buildOmniboxItems({
      query: "git",
      activeTabUid: "tab-1",
      tabs: [
        makeTab({ uid: "tab-1", url: "https://example.com", title: "Active" }),
        makeTab({ uid: "tab-2", url: "https://github.com/org/repo", title: "Repo", pinned: true }),
      ],
      history: [
        { url: "https://github.com/org/repo", title: "Repo", visitCount: 50, lastVisitedAt: NOW - 1000 },
        { url: "https://git-scm.com/docs", title: "Git Docs", visitCount: 10, lastVisitedAt: NOW - 60_000 },
      ],
      searchSuggestions: ["git rebase", "git status"],
      nowMs: NOW,
    });

    expect(items[0]).toEqual({ kind: "search", id: "search:git", query: "git" });
    expect(items[1]?.kind).toBe("tab");
    expect(items.filter((i) => i.kind === "history").map((i) => i.url)).toEqual(["https://git-scm.com/docs"]);
    expect(items.filter((i) => i.kind === "search").map((i) => i.query)).toEqual(["git", "git rebase", "git status"]);

    const inline = computeInlineCompletion("git", items);
    expect(inline).toEqual({ fullText: "github.com", url: "https://github.com/" });

    const pathInline = computeInlineCompletion("github.com/or", items);
    expect(pathInline).toEqual({ fullText: "github.com/org/repo", url: "https://github.com/org/repo" });
  });

  it("splits text into highlighted segments on the first matching token", () => {
    expect(highlightText("Hacker News", "news")).toEqual([
      { text: "Hacker ", match: false },
      { text: "News", match: true },
    ]);
  });
});
