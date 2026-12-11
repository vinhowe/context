import { describe, expect, it } from "vitest";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { BrowserHistoryEntry } from "$shared/chrome-import";
import { buildPanePickerModel } from "./pane-picker-model";

const NOW = 1_700_000_000_000;

function tab(id: number, uid: string, url: string, title: string): BrowserTabSummary {
  return {
    uid,
    webContentsId: id,
    url,
    title,
    favicon: "",
    loading: false,
    unloaded: false,
    audible: false,
    muted: false,
    crashed: false,
    devtoolsOpen: false,
    canGoBack: false,
    canGoForward: false,
    zoom: 100,
    security: "secure",
    pinned: false,
  };
}

function hist(url: string, title: string, visitCount = 10): BrowserHistoryEntry {
  return { url, title, visitCount, lastVisitedAt: NOW - 60_000 };
}

describe("pane-picker omnibox model", () => {
  it("ranks direct URL navigation first for bare domains like gmail.com and surfaces matching history", () => {
    const res = buildPanePickerModel({
      query: "gmail.com",
      activeTask: null,
      liveTabs: [tab(1, "u1", "https://github.com/org/repo", "GitHub Repo")],
      agentThreads: [],
      canvasBoards: [],
      outlinerThreads: [],
      history: [
        hist("https://mail.google.com/mail/u/0/", "Inbox - Gmail", 50),
        hist("https://gmail.com/", "Gmail", 30),
      ],
      searchSuggestions: ["gmail.com login"],
      nowMs: NOW,
    });
    expect(res.choices[0]).toMatchObject({ kind: "url", isGo: true, url: "https://gmail.com" });
    expect(res.choices.some((c) => c.kind === "url" && c.url === "https://mail.google.com/mail/u/0/")).toBe(false);
    expect(res.choices.some((c) => c.kind === "search" && c.query === "gmail.com login")).toBe(true);
  });

  it("computes inline domain autofill and promotes history hit when typing a host prefix", () => {
    const res = buildPanePickerModel({
      query: "gma",
      activeTask: null,
      liveTabs: [],
      agentThreads: [
        {
          key: "local/t1",
          environmentId: "local",
          threadId: "t1",
          title: "Unrelated thread",
          projectName: "proj",
          machineLabel: "local",
          archived: false,
        },
      ],
      canvasBoards: [],
      outlinerThreads: [],
      history: [hist("https://gmail.com/", "Gmail", 40)],
      searchSuggestions: ["gmail login"],
      nowMs: NOW,
    });
    expect(res.inlineCompletion).toEqual({ fullText: "gmail.com", url: "https://gmail.com/" });
    expect(res.choices[0]).toMatchObject({ kind: "url", url: "https://gmail.com/" });
  });

  it("keeps matching workspace surfaces ahead of Google search fallback for non-URL queries", () => {
    const res = buildPanePickerModel({
      query: "auth",
      activeTask: null,
      liveTabs: [],
      agentThreads: [
        {
          key: "local/t1",
          environmentId: "local",
          threadId: "t1",
          title: "Fix auth redirect",
          projectName: "app",
          machineLabel: "local",
          archived: false,
        },
      ],
      canvasBoards: [{ id: "b1", title: "Auth flow" }],
      outlinerThreads: [],
      history: [],
      searchSuggestions: ["auth0 docs"],
      nowMs: NOW,
    });
    expect(res.choices[0]).toMatchObject({ kind: "surface", title: "Fix auth redirect" });
    expect(res.choices[1]).toMatchObject({ kind: "surface", title: "Auth flow" });
    expect(res.choices.some((c) => c.kind === "search" && c.query === "auth")).toBe(true);
    expect(res.choices.some((c) => c.kind === "search" && c.query === "auth0 docs")).toBe(true);
  });
});
