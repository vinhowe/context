import { describe, expect, it, vi } from "vitest";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import { closeActiveWorkspaceItem, createHostCommandRouter, handleBrowserTabEvent } from "./browser-bridge";
import { pruneDeadBrowserTabs, replaceClosedBrowserTab, singlePaneLayout, splitPane } from "./layout";
import type { TimelineStore } from "./store.svelte";
import type { WorkspaceLayout } from "./types";

function makeFakeTimeline(initial: WorkspaceLayout) {
  let layout = initial;
  const opened: string[] = [];
  const synced: string[] = [];
  let closedPaneCount = 0;

  const timeline = {
    get activeLayout() {
      return layout;
    },
    get focusedPane() {
      const leaves =
        layout.root.kind === "leaf"
          ? [layout.root]
          : layout.root.first.kind === "leaf" && layout.root.second.kind === "leaf"
            ? [layout.root.first, layout.root.second]
            : [];
      return leaves.find((l) => l.id === layout.focusedPaneId) ?? null;
    },
    get isMultiPane() {
      return layout.root.kind === "split";
    },
    openSurface: (surface: { kind: string; tabUid?: string }) => {
      opened.push(surface.tabUid ?? surface.kind);
      if (surface.kind === "browser" && surface.tabUid) {
        layout = singlePaneLayout({ kind: "browser", tabUid: surface.tabUid }, layout.focusedPaneId);
      }
    },
    syncBrowserActiveTab: (uid: string) => {
      synced.push(uid);
    },
    isTabAllowedInActiveWorkspace: () => true,
    handleBrowserTabClosed: (closedUid: string, nextUid: string | null) => {
      layout = replaceClosedBrowserTab(layout, closedUid, nextUid);
    },
    closeFocusedPane: () => {
      closedPaneCount += 1;
      if (layout.root.kind === "split" && layout.root.first.kind === "leaf") {
        layout = singlePaneLayout(layout.root.first.surface, layout.root.first.id);
      }
      return true;
    },
  } as unknown as TimelineStore;

  return {
    timeline,
    getLayout: () => layout,
    setLayout: (next: WorkspaceLayout) => {
      layout = next;
    },
    opened,
    synced,
    closedPaneCount: () => closedPaneCount,
  };
}

describe("browser-bridge & workspace layout tab event handling", () => {
  it("transitions a closed browser pane to nextUid even when pruneDeadBrowserTabs ran first", () => {
    const start = singlePaneLayout({ kind: "browser", tabUid: "tab-a" }, "p1");
    const direct = replaceClosedBrowserTab(start, "tab-a", "tab-b");
    expect(direct.root.kind === "leaf" && direct.root.surface).toEqual({ kind: "browser", tabUid: "tab-b" });

    // Simulate syncLiveTabs pruning `tab-a` to `picker` before `closed` event arrives.
    const prunedFirst = pruneDeadBrowserTabs(start, new Set(["tab-b"]));
    expect(prunedFirst.root.kind === "leaf" && prunedFirst.root.surface).toEqual({ kind: "picker" });

    const recovered = replaceClosedBrowserTab(prunedFirst, "tab-a", "tab-b");
    expect(recovered.root.kind === "leaf" && recovered.root.surface).toEqual({ kind: "browser", tabUid: "tab-b" });

    // Closing the last tab falls back cleanly to picker.
    const empty = replaceClosedBrowserTab(start, "tab-a", null);
    expect(empty.root.kind === "leaf" && empty.root.surface).toEqual({ kind: "picker" });
  });

  it("ignores background created tabs, opens foreground created tabs, and prunes slots on close", () => {
    const state = makeFakeTimeline(singlePaneLayout({ kind: "agent", environmentId: "env", threadId: "t1" }, "p1"));
    const pruneToPanes = vi.fn();
    const ensureStage = vi.fn();
    const slotRegistry = { pruneToPanes } as unknown as BrowserPaneSlotRegistry;
    const deps = {
      timeline: state.timeline,
      slotRegistry,
      isStageActive: () => true,
      ensureStage,
    };

    handleBrowserTabEvent({ kind: "created", uid: "bg-1", active: false, url: "https://bg.test/" }, deps);
    expect(ensureStage).not.toHaveBeenCalled();
    expect(state.opened).toEqual([]);

    handleBrowserTabEvent({ kind: "created", uid: "fg-1", active: true, url: "https://fg.test/" }, deps);
    expect(ensureStage).toHaveBeenCalledTimes(1);
    expect(state.opened).toEqual(["fg-1"]);

    handleBrowserTabEvent({ kind: "activated", uid: "fg-2" }, deps);
    expect(state.synced).toEqual(["fg-2"]);

    handleBrowserTabEvent({ kind: "closed", uid: "fg-1", nextUid: null }, deps);
    const closedRoot = state.getLayout().root;
    expect(closedRoot.kind === "leaf" && closedRoot.surface).toEqual({ kind: "picker" });
    expect(pruneToPanes).toHaveBeenCalledTimes(1);
  });

  it("refuses to open a newly created tab that does not belong to the active workspace", () => {
    const state = makeFakeTimeline(singlePaneLayout({ kind: "picker" }, "p1"));
    const syncLiveTabs = vi.fn();
    const ensureStage = vi.fn();
    const timeline = Object.assign(state.timeline, {
      syncLiveTabs,
      isTabAllowedInActiveWorkspace: (uid: string) => uid === "allowed-1",
    });
    const deps = {
      timeline,
      slotRegistry: { pruneToPanes: vi.fn() } as unknown as BrowserPaneSlotRegistry,
      getLiveTabs: () => [{ uid: "foreign-1", url: "https://x.test/", title: "X", favicon: "" }],
      isStageActive: () => true,
      ensureStage,
    };

    handleBrowserTabEvent({ kind: "created", uid: "foreign-1", active: true, url: "https://x.test/" }, deps);
    expect(syncLiveTabs).toHaveBeenCalledTimes(1);
    expect(ensureStage).not.toHaveBeenCalled();
    expect(state.opened).toEqual([]);
  });

  it("Cmd+W closes only the focused browser tab or split pane and never closes a single non-browser pane", () => {
    const closeTab = vi.fn();
    const pruneToPanes = vi.fn();
    const browserStore = { closeTab } as unknown as BrowserStore;
    const slotRegistry = { pruneToPanes } as unknown as BrowserPaneSlotRegistry;

    // 1. Focused browser pane -> closes that tabUid directly.
    const browserState = makeFakeTimeline(singlePaneLayout({ kind: "browser", tabUid: "u-lazy" }, "p1"));
    closeActiveWorkspaceItem(browserState.timeline, browserStore, true, slotRegistry);
    expect(closeTab).toHaveBeenCalledWith("u-lazy");

    // 2. Single non-browser pane (Agent chat) -> complete no-op (never closes window).
    closeTab.mockClear();
    const agentOnly = makeFakeTimeline(singlePaneLayout({ kind: "agent", environmentId: "e", threadId: "t" }, "p1"));
    closeActiveWorkspaceItem(agentOnly.timeline, browserStore, true, slotRegistry);
    expect(closeTab).not.toHaveBeenCalled();
    expect(agentOnly.closedPaneCount()).toBe(0);

    // 3. Multi-pane with non-browser focused -> closes ONLY the focused split pane and prunes slots.
    const split = splitPane(agentOnly.getLayout(), "p1", "row", { kind: "canvas", boardId: "b1" });
    agentOnly.setLayout(split);
    closeActiveWorkspaceItem(agentOnly.timeline, browserStore, true, slotRegistry);
    expect(agentOnly.closedPaneCount()).toBe(1);
    expect(pruneToPanes).toHaveBeenCalledTimes(1);
  });

  it("routes host commands for close-active and reopen-tab to the workspace handlers", () => {
    const onCloseActive = vi.fn();
    const onReopenTab = vi.fn();
    const router = createHostCommandRouter({
      browserStore: {} as unknown as BrowserStore,
      onOpenCommandBar: vi.fn(),
      onToggleSidebar: vi.fn(),
      onCloseActive,
      onReopenTab,
      onPaneCommand: vi.fn(),
    });
    router["close-active"]();
    router["reopen-tab"]();
    expect(onCloseActive).toHaveBeenCalledTimes(1);
    expect(onReopenTab).toHaveBeenCalledTimes(1);
  });

  it("gates Find host commands on the focused browser pane's tabUid", () => {
    const toggleFind = vi.fn();
    const findStep = vi.fn();
    let focusedTab: string | null = null;
    const router = createHostCommandRouter({
      browserStore: { toggleFind, findStep, useSelectionForFind: vi.fn() } as unknown as BrowserStore,
      getFocusedBrowserTabUid: () => focusedTab,
      onOpenCommandBar: vi.fn(),
      onToggleSidebar: vi.fn(),
      onCloseActive: vi.fn(),
      onReopenTab: vi.fn(),
      onPaneCommand: vi.fn(),
    });

    router["toggle-find"]();
    router["find-next"]();
    expect(toggleFind).not.toHaveBeenCalled();
    expect(findStep).not.toHaveBeenCalled();

    focusedTab = "tab-b";
    router["toggle-find"]();
    router["find-next"]();
    router["find-prev"]();
    expect(toggleFind).toHaveBeenCalledWith(true, "tab-b");
    expect(findStep).toHaveBeenNthCalledWith(1, true, "tab-b");
    expect(findStep).toHaveBeenNthCalledWith(2, false, "tab-b");
  });
});
