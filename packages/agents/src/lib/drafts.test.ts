import { beforeEach, describe, expect, it } from "vitest";

import {
  deleteComposerDraft,
  getComposerDraft,
  getIssuePromptDraft,
  hasIssuePromptContent,
  resetDraftCachesForTest,
  setComposerDraft,
  setIssuePromptDraft,
  type IssuePromptDraft,
} from "./drafts";

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("drafts persistence", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", { value: makeMemoryStorage(), configurable: true });
    resetDraftCachesForTest();
  });

  it("persists composer drafts across page reloads and removes them when cleared", () => {
    setComposerDraft("thread-1", "Check the worktree setup");
    setComposerDraft("new", "Start a fresh task");

    // Simulate reload: clear in-memory cache and read back from localStorage.
    resetDraftCachesForTest();
    expect(getComposerDraft("thread-1")).toBe("Check the worktree setup");
    expect(getComposerDraft("new")).toBe("Start a fresh task");

    deleteComposerDraft("thread-1");
    resetDraftCachesForTest();
    expect(getComposerDraft("thread-1")).toBe("");
    expect(getComposerDraft("new")).toBe("Start a fresh task");
  });

  it("removes whitespace-only composer drafts", () => {
    setComposerDraft("thread-2", "hello");
    setComposerDraft("thread-2", "   \n  ");
    resetDraftCachesForTest();
    expect(getComposerDraft("thread-2")).toBe("");
  });

  it("persists full issue prompt state including options, screenshot bytes, and boxes across reloads", () => {
    const draft: IssuePromptDraft = {
      mode: {
        kind: "new",
        defaultLater: false,
        blocker: { id: "i-123456", title: "Blocker" },
        defaultBlocked: true,
      },
      title: "Keep form state",
      body: "Switching to a thread and back should keep this open",
      later: true,
      createMore: true,
      blockedBySelected: true,
      image: { bytes: new Uint8Array([137, 80, 78, 71]), ext: "png" },
      boxes: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
      shotMode: "crop",
    };

    setIssuePromptDraft(draft);
    resetDraftCachesForTest();

    const restored = getIssuePromptDraft();
    expect(restored).toEqual({
      ...draft,
      image: { bytes: new Uint8Array([137, 80, 78, 71]), ext: "png" },
    });

    setIssuePromptDraft(null);
    resetDraftCachesForTest();
    expect(getIssuePromptDraft()).toBeNull();
  });

  it("falls back to persisting text when an oversized image exceeds storage quota", () => {
    const storage = makeMemoryStorage();
    const originalSet = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (value.length > 500) throw new Error("QuotaExceededError");
      originalSet(key, value);
    };
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

    const bigImage = { bytes: new Uint8Array(1000).fill(7), ext: "png" };
    setIssuePromptDraft({
      mode: { kind: "new", defaultLater: false },
      title: "Big screenshot issue",
      body: "Details still persist",
      later: false,
      createMore: false,
      blockedBySelected: false,
      image: bigImage,
      boxes: [{ x: 0, y: 0, w: 0.5, h: 0.5 }],
      shotMode: "highlight",
    });

    // In-memory still has the image when switching views before refresh.
    expect(getIssuePromptDraft()?.image?.bytes.length).toBe(1000);

    // After reload, text and metadata still come back cleanly without crashing.
    resetDraftCachesForTest();
    const afterReload = getIssuePromptDraft();
    expect(afterReload?.title).toBe("Big screenshot issue");
    expect(afterReload?.body).toBe("Details still persist");
    expect(afterReload?.image).toBeNull();
  });

  it("detects whether an issue prompt has unsaved content", () => {
    expect(hasIssuePromptContent({ title: "", body: "  ", image: null })).toBe(false);
    expect(hasIssuePromptContent({ title: "x", body: "", image: null })).toBe(true);
    expect(hasIssuePromptContent({ title: "", body: "note", image: null })).toBe(true);
    expect(hasIssuePromptContent({ title: "", body: "", image: { bytes: new Uint8Array([1]), ext: "png" } })).toBe(
      true,
    );
  });
});
