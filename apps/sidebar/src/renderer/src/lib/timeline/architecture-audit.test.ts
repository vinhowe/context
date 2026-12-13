// Architectural guardrails for the workspace multiplexer & timeline system.
// Enforces single-owner boundaries so whack-a-mole regressions fail `pnpm check` before commit:
//  1. Live titles derive from owning stores (no stale `task.*.title` or opaque `thread:`/`brd_`/ULID leaks).
//  2. Main process sends atomic workspace intents (no parallel `context.show` + `createTab` races or duplicate Cmd+W).
//  3. Workspace controllers never read Chromium's global `activeTabUid` without workspace scoping.
//  4. Every state transition preserves strict workspace isolation (`sanitizeTimelineState(state) === state`).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { preferredBrowserTabForActiveWorkspace, sanitizeTimelineState } from "./isolation";
import { singlePaneLayout } from "./layout";
import {
  createTask,
  deleteTask,
  EMPTY_TIMELINE,
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  pauseTask,
  reconcileLiveTabs,
  reorderTaskItemInState,
  setTaskLayout,
  setUnassignedLayout,
  switchTask,
  unlinkTab,
  unsplitTaskGroupInState,
} from "./model";
import { closePaneAndSyncGroups, openSurfaceChromeStyle } from "./splits";
import { buildTaskSidebarEntries } from "./task-items";
import { buildLiveTitleMap, isOpaqueRawId, resolveDisplayTitle } from "./titles";
import { taskHasTab, type TimelineState } from "./types";

const TIMELINE_DIR = import.meta.dirname;
const MAIN_DIR = resolve(TIMELINE_DIR, "../../../../main");
const T0 = Date.UTC(2026, 11, 11, 18, 0, 0);

const ACTIVE_TAB_UID_ALLOWED = new Set(["browser-bridge.ts", "workspace-controller.svelte.ts", "WorkspacePane.svelte"]);

function readText(path: string): string {
  return readFileSync(path, "utf8");
}

function listTimelineSourceFiles(): string[] {
  return readdirSync(TIMELINE_DIR)
    .filter((f) => (f.endsWith(".ts") || f.endsWith(".svelte")) && !f.endsWith(".test.ts"))
    .sort();
}

function makeTab(uid: string, url: string, title: string): BrowserTabSummary {
  return {
    uid,
    webContentsId: null,
    url,
    title,
    favicon: "",
    loading: false,
    audible: false,
    muted: false,
    pinned: false,
    unloaded: false,
    crashed: false,
    devtoolsOpen: false,
    canGoBack: false,
    canGoForward: false,
    zoom: 0,
    security: "secure",
  };
}

function assertWorkspaceInvariants(
  label: string,
  state: TimelineState,
  liveTabs: readonly BrowserTabSummary[],
  liveTitles: ReadonlyMap<string, string>,
): void {
  // 1. Every task layout, splitGroup, and unassignedLayout must already be strictly isolated.
  expect(sanitizeTimelineState(state), `${label}: state violated isolation invariants`).toBe(state);

  // 2. preferredBrowserTabForActiveWorkspace must never return a foreign task's tab even when activeTabUid is foreign.
  const liveUids = liveTabs.map((t) => t.uid);
  const foreignUid = liveUids.find((uid) => {
    if (!state.activeTaskId) return state.tasks.some((t) => taskHasTab(t, uid));
    const active = state.tasks.find((t) => t.id === state.activeTaskId);
    return active ? !taskHasTab(active, uid) : true;
  });
  const picked = preferredBrowserTabForActiveWorkspace(state, liveUids, foreignUid ?? null);
  if (picked !== null) {
    if (state.activeTaskId) {
      const active = state.tasks.find((t) => t.id === state.activeTaskId);
      expect(
        active ? taskHasTab(active, picked) : false,
        `${label}: picked foreign tab "${picked}" for active task`,
      ).toBe(true);
    } else {
      const owned = state.tasks.some((t) => taskHasTab(t, picked));
      expect(owned, `${label}: picked task-owned tab "${picked}" for Unassigned`).toBe(false);
    }
  }

  // 3. Every task's sidebar projection must have unique keys and never leak opaque IDs.
  const liveByUid = new Map(liveTabs.map((t) => [t.uid, t]));
  for (const task of state.tasks) {
    const entries = buildTaskSidebarEntries(task, liveByUid, liveTitles);
    const seen = new Set<string>();
    for (const entry of entries) {
      const items = entry.kind === "split-group" ? entry.items : [entry.item];
      for (const item of items) {
        expect(seen.has(item.key), `${label}: duplicate sidebar key "${item.key}" in "${task.name}"`).toBe(false);
        seen.add(item.key);
        if (item.kind !== "tab") {
          expect(isOpaqueRawId(item.link.title), `${label}: leaked raw ID "${item.link.title}"`).toBe(false);
        }
      }
    }
  }
}

describe("workspace architecture audit: single-owner boundaries", () => {
  it("resolves live titles over stale/opaque cached titles and detects raw opaque IDs", () => {
    expect(isOpaqueRawId("thread:project:abc123")).toBe(true);
    expect(isOpaqueRawId("brd_01JXYZ")).toBe(true);
    expect(isOpaqueRawId("[[01M4HDNSHP5P7Z0RCYMF5QHHKV]]")).toBe(true);
    expect(isOpaqueRawId("01M4HDNSHP5P7Z0RCYMF5QHHKV")).toBe(true);
    expect(isOpaqueRawId("Fix keybind audit")).toBe(false);

    expect(resolveDisplayTitle("Real Title", "thread:project:abc123", "New thread")).toBe("Real Title");
    expect(resolveDisplayTitle(undefined, "thread:project:abc123", "New thread")).toBe("New thread");
    expect(resolveDisplayTitle(undefined, "Saved Offline Title", "New thread")).toBe("Saved Offline Title");
    expect(resolveDisplayTitle("", "", "Note")).toBe("Note");
  });

  it("forbids timeline UI/controllers from reading raw stale task link titles directly", () => {
    const forbidden = [
      /\.outlinerThreads\[\d+\]\??\.title\b/,
      /\.agentThreads\[\d+\]\??\.title\b/,
      /\.canvasBoards\[\d+\]\??\.title\b/,
      /\.terminals\??\[\d+\]\??\.title\b/,
      /\.outlinerThreads\.map\([^)]*=>\s*\w+\.title\b/,
      /\.agentThreads\.map\([^)]*=>\s*\w+\.title\b/,
      /\.canvasBoards\.map\([^)]*=>\s*\w+\.title\b/,
      /\.terminals\??\.map\([^)]*=>\s*\w+\.title\b/,
      /\btask\.items\[\d+\]\??\.title\b/,
      /\btask\.items\.map\([^)]*=>\s*\w+\.title\b/,
    ];
    const violations: string[] = [];
    for (const file of listTimelineSourceFiles()) {
      const src = readText(resolve(TIMELINE_DIR, file));
      for (const pattern of forbidden) {
        if (pattern.test(src)) violations.push(`${file} matched ${pattern.source}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces single-owner main->workspace routing for external URLs and Cmd+W/Cmd+Shift+T", () => {
    const mainIndex = readText(resolve(MAIN_DIR, "index.ts"));
    expect(mainIndex).toContain('targets.context.show({ kind: "browser", url })');
    expect(mainIndex).not.toMatch(/externalUrls\?\.attach\([\s\S]{0,160}createTab\(/);

    for (const rel of ["context-window.ts", "browser/manager.ts", "browser/tabs.ts", "browser/shortcuts.ts"]) {
      const src = readText(resolve(MAIN_DIR, rel));
      expect(src, `${rel} must not duplicate app-menu close/reopen handlers`).not.toMatch(
        /\b(isCloseTabInput|isCloseWindowInput|handleShellBeforeInput)\b/,
      );
    }
  });

  it("forbids unscoped global activeTabUid reads inside lib/timeline/", () => {
    const violations: string[] = [];
    for (const file of listTimelineSourceFiles()) {
      if (ACTIVE_TAB_UID_ALLOWED.has(file)) continue;
      const src = readText(resolve(TIMELINE_DIR, file));
      if (/\.activeTabUid\b/.test(src)) violations.push(file);
    }
    expect(violations).toEqual([]);
  });

  it("tracks store.rev inside store.model getter so reactive readers cannot forget rev", () => {
    const storeSrc = readText(resolve(TIMELINE_DIR, "../store.svelte.ts"));
    expect(storeSrc).toMatch(/get model\(\)\s*:\s*Model\s*\{[\s\S]{0,120}\bthis\.rev\b/);
  });

  it("keeps hidden: ReadonlySet<Id> required (non-optional) on outliner render/query helpers", () => {
    const checks: readonly [string, readonly string[]][] = [
      ["../refchips.ts", ["refLook", "withRefs", "plainTitleOf"]],
      ["../glance.ts", ["glanceSaid"]],
      ["../pinview.ts", ["stripPins"]],
    ];
    for (const [rel, fns] of checks) {
      const src = readText(resolve(TIMELINE_DIR, rel));
      for (const fn of fns) {
        const match = new RegExp(`export function ${fn}\\(([^)]*)\\)`).exec(src);
        expect(match, `${rel} missing exported ${fn}`).not.toBeNull();
        const params = match?.[1] ?? "";
        expect(params, `${rel}:${fn} must require hidden: ReadonlySet<Id>`).toMatch(/\bhidden\s*:\s*ReadonlySet<Id>/);
        expect(params, `${rel}:${fn} must not make hidden optional or defaulted`).not.toMatch(
          /\bhidden\s*(\?:|:\s*ReadonlySet<Id>\s*=)/,
        );
      }
    }
  });

  it("keeps raw unfiltered surface lists out of notifications, sidebars, and palettes in ContextWindowApp", () => {
    const src = readText(resolve(TIMELINE_DIR, "../ContextWindowApp.svelte"));
    const rawNames = /\b(rawLiveTabs|rawAgentThreads|rawAgentSections|rawCanvasBoards|rawTerminals)\b/;
    const guardedBlocks: readonly [string, RegExp][] = [
      ["agentNotificationTracker.observe", /agentNotificationTracker\.observe\([\s\S]{0,600}\)/],
      ["AllWorkspaceSidebar", /<AllWorkspaceSidebar[\s\S]*?\n  \/>/],
      ["BrowserHeader", /<BrowserHeader[\s\S]*?\n        \/>/],
      ["createTerminalPaletteProvider", /createTerminalPaletteProvider\(\{[\s\S]{0,600}\}\)/],
    ];
    for (const [label, pattern] of guardedBlocks) {
      const match = pattern.exec(src);
      expect(match, `ContextWindowApp.svelte missing ${label}`).not.toBeNull();
      expect(match?.[0] ?? "", `${label} must consume filtered surface lists, not raw*`).not.toMatch(rawNames);
    }
  });

  it("routes stage focus handoffs through PaneFocusRegistry instead of DOM querySelector guessing", () => {
    const src = readText(resolve(TIMELINE_DIR, "../ContextWindowApp.svelte"));
    expect(src).not.toContain('[data-workspace-stage] [data-pane-focused="true"]');
  });
});

describe("workspace architecture audit: state-machine isolation invariants", () => {
  it("preserves strict isolation, workspace tab scoping, and clean titles across a full multi-task lifecycle", () => {
    const liveTabs = [
      makeTab("t-a1", "https://a1.test/", "A1"),
      makeTab("t-a2", "https://a2.test/", "A2"),
      makeTab("t-b1", "https://b1.test/", "B1"),
      makeTab("t-free", "https://free.test/", "Free"),
    ];
    const liveTitles = buildLiveTitleMap({
      agentThreads: [
        {
          key: "env/thread:p:1",
          environmentId: "env",
          threadId: "thread:p:1",
          title: "Investigate routing",
          projectName: "note-agent",
          machineLabel: "local",
          archived: false,
        },
      ],
      outlinerThreads: [{ id: "01M4HDNSHP5P7Z0RCYMF5QHHKV", title: "Architecture Notes" }],
      canvasBoards: [{ id: "brd_01ABC", title: "System Map" }],
      terminals: [
        {
          key: "env/task:a/term-1",
          environmentId: "env",
          threadId: "task:a",
          terminalId: "term-1",
          title: "pnpm test",
          cwd: "/repo",
          worktreePath: null,
          machineLabel: "local",
          status: "running",
          hasRunningSubprocess: true,
        },
      ],
    });

    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 1_000)!;
    let state = b.state;
    const check = (label: string, tabs: readonly BrowserTabSummary[] = liveTabs): void =>
      assertWorkspaceInvariants(label, state, tabs, liveTitles);

    check("created tasks");
    state = linkTab(state, a.task.id, "t-a1");
    state = linkTab(state, a.task.id, "t-a2");
    state = linkAgentThread(state, a.task.id, {
      environmentId: "env",
      threadId: "thread:p:1",
      title: "thread:p:1",
    });
    state = linkOutlinerThread(state, a.task.id, {
      threadId: "01M4HDNSHP5P7Z0RCYMF5QHHKV",
      title: "[[01M4HDNSHP5P7Z0RCYMF5QHHKV]]",
    });
    state = linkCanvasBoard(state, b.task.id, { boardId: "brd_01ABC", title: "brd_01ABC" });
    state = linkTerminal(state, a.task.id, {
      environmentId: "env",
      threadId: "task:a",
      terminalId: "term-1",
      cwd: "/repo",
      title: "Terminal 1",
    });
    state = linkTab(state, b.task.id, "t-b1");
    check("linked surfaces");

    state = switchTask(state, a.task.id, T0 + 2_000);
    const splitA = openSurfaceChromeStyle(
      singlePaneLayout({ kind: "browser", tabUid: "t-a1" }, "p1"),
      [],
      { kind: "agent", environmentId: "env", threadId: "thread:p:1" },
      "split-right",
    );
    state = setTaskLayout(state, a.task.id, splitA.layout, splitA.splitGroups);
    check("split Task A");

    state = reorderTaskItemInState(state, {
      taskId: a.task.id,
      dragKey: "tab:t-a2",
      targetKey: "tab:t-a1",
      position: "before",
    });
    check("reordered Task A");

    state = moveSurfaceBetweenTasks(state, {
      item: { kind: "browser", tabUid: "t-a1" },
      fromTaskId: a.task.id,
      toTaskId: b.task.id,
    });
    check("moved t-a1 from A to B");

    state = moveSurfaceBetweenTasks(state, {
      item: {
        kind: "terminal",
        environmentId: "env",
        threadId: "task:a",
        terminalId: "term-1",
        cwd: "/repo",
        title: "pnpm test",
      },
      fromTaskId: a.task.id,
      toTaskId: b.task.id,
    });
    check("moved terminal from A to B");

    state = unsplitTaskGroupInState(state, a.task.id, "agent:env/thread:p:1");
    check("unsplit Task A");

    const paused = pauseTask(state, T0 + 3_000);
    state = setUnassignedLayout(paused, singlePaneLayout({ kind: "browser", tabUid: "t-free" }, "pu1"));
    check("paused with unassigned layout");

    state = moveSurfaceBetweenTasks(state, {
      item: { kind: "browser", tabUid: "t-free" },
      fromTaskId: null,
      toTaskId: b.task.id,
    });
    check("moved unassigned tab into B");

    state = switchTask(state, b.task.id, T0 + 4_000);
    const splitB = openSurfaceChromeStyle(
      singlePaneLayout({ kind: "browser", tabUid: "t-b1" }, "pb1"),
      [],
      { kind: "canvas", boardId: "brd_01ABC" },
      "split-right",
    );
    state = setTaskLayout(state, b.task.id, splitB.layout, splitB.splitGroups);
    const closedB = closePaneAndSyncGroups(splitB.layout, splitB.splitGroups, "pb1")!;
    state = setTaskLayout(state, b.task.id, closedB.layout, closedB.splitGroups);
    check("closed one pane in Task B");

    state = unlinkTab(state, b.task.id, "t-a1");
    state = reconcileLiveTabs(state, {
      liveTabs: liveTabs.filter((t) => t.uid !== "t-a2"),
      previousByUid: new Map(liveTabs.map((t) => [t.uid, t])),
      now: T0 + 5_000,
    });
    check(
      "reconciled closed tab",
      liveTabs.filter((t) => t.uid !== "t-a2"),
    );

    state = deleteTask(state, a.task.id, T0 + 6_000);
    check(
      "deleted Task A",
      liveTabs.filter((t) => t.uid !== "t-a2"),
    );
  });
});
