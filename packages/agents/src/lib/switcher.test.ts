import type { Issue } from "@context/issues/core";
import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  envId as env,
  makeIssue,
  makeMemoryStorage as makeStore,
  projectId as pid,
  threadId as tid,
} from "../test/fixtures";
import type { Machine } from "./machines";
import { MruSwitcherStore, type StorageLike } from "./mru.svelte";
import {
  buildIssueTargets,
  buildThreadTargets,
  highlightRuns,
  initialQuickIndex,
  issueSwitchKey,
  rankQuickItems,
  routeSwitchKey,
  threadSwitchKey,
  type QuickAction,
  type SwitchTarget,
} from "./switcher";
import type { ShellView } from "./t3";

function makeMemoryStorage(initial?: string): StorageLike & { raw: string | null } {
  const store = makeStore(initial !== undefined ? { _: initial } : {});
  let lastKey = "_";
  return {
    get raw() {
      return store.getItem(lastKey);
    },
    getItem: (key) => store.getItem(key) ?? store.getItem("_"),
    setItem: (key, value) => {
      lastKey = key;
      store.setItem(key, value);
    },
  };
}

const ACTIONS: readonly QuickAction[] = [
  {
    kind: "action",
    key: "action:newThread",
    actionId: "newThread",
    title: "New thread",
    shortcut: "gn",
    keywords: "start",
  },
  {
    kind: "action",
    key: "action:goIssues",
    actionId: "goIssues",
    title: "Issues",
    shortcut: "gi",
    keywords: "backlog",
  },
  {
    kind: "action",
    key: "action:goVerify",
    actionId: "goVerify",
    title: "Verify queue",
    shortcut: "gv",
    keywords: "review",
  },
];

describe("switcher catalog", () => {
  it("builds thread targets across machines, excluding archived projects", () => {
    const machines: Machine[] = [
      { id: env("local"), label: "photon", kind: "local", address: null },
      { id: env("ssh-1"), label: "neutron", kind: "ssh", address: "user@host" },
    ];
    const shells = new Map<EnvironmentId, ShellView>([
      [
        env("local"),
        {
          status: "live",
          projects: [
            { id: pid("p1"), title: "note-agent", workspaceRoot: "/dev/note-agent", archivedAt: null },
            { id: pid("p-arch"), title: "old", workspaceRoot: "/dev/old", archivedAt: "2026-01-01" },
          ] as unknown as ShellView["projects"],
          threads: [
            {
              id: tid("t1"),
              projectId: pid("p1"),
              title: "Fix switcher",
              status: "idle",
              latestRunRequestedAt: { epochMilliseconds: 200 },
            },
            {
              id: tid("t-arch"),
              projectId: pid("p-arch"),
              title: "Archived thread",
              status: "idle",
              latestRunRequestedAt: { epochMilliseconds: 500 },
            },
          ] as unknown as ShellView["threads"],
          archivedThreads: [],
          subagentPendingRequests: new Map(),
        },
      ],
      [
        env("ssh-1"),
        {
          status: "live",
          projects: [
            { id: pid("p2"), title: "canvas", workspaceRoot: "/srv/canvas", archivedAt: null },
          ] as unknown as ShellView["projects"],
          threads: [
            {
              id: tid("t2"),
              projectId: pid("p2"),
              title: "WASM renderer",
              status: "running",
              latestRunRequestedAt: { epochMilliseconds: 300 },
            },
          ] as unknown as ShellView["threads"],
          archivedThreads: [],
          subagentPendingRequests: new Map(),
        },
      ],
    ]);

    const targets = buildThreadTargets(machines, shells);
    expect(targets.map((t) => t.key)).toEqual([threadSwitchKey("ssh-1", "t2"), threadSwitchKey("local", "t1")]);
    expect(targets[0]).toMatchObject({ projectTitle: "canvas", machineLabel: "neutron", status: "running" });
    expect(targets[1]).toMatchObject({ projectTitle: "note-agent", machineLabel: "photon" });
  });

  it("omits machineLabel when only one machine exists", () => {
    const machines: Machine[] = [{ id: env("local"), label: "photon", kind: "local", address: null }];
    const shells = new Map<EnvironmentId, ShellView>([
      [
        env("local"),
        {
          status: "live",
          projects: [
            { id: pid("p1"), title: "note-agent", workspaceRoot: "/dev", archivedAt: null },
          ] as unknown as ShellView["projects"],
          threads: [
            { id: tid("t1"), projectId: pid("p1"), title: "Solo", status: "idle" },
            {
              id: tid("sub-1"),
              projectId: pid("p1"),
              title: "Hidden subagent",
              status: "running",
              lineage: { rootThreadId: tid("t1"), parentThreadId: tid("t1"), relationshipToParent: "subagent" },
            },
          ] as unknown as ShellView["threads"],
          archivedThreads: [],
          subagentPendingRequests: new Map(),
        },
      ],
    ]);
    const targets = buildThreadTargets(machines, shells);
    expect(targets[0]?.machineLabel).toBeNull();
  });

  it("orders pinned threads first and uses user-message fallback timestamps for activityMs", () => {
    const machines: Machine[] = [{ id: env("local"), label: "photon", kind: "local", address: null }];
    const shells = new Map<EnvironmentId, ShellView>([
      [
        env("local"),
        {
          status: "live",
          projects: [
            { id: pid("p1"), title: "note-agent", workspaceRoot: "/dev", archivedAt: null },
          ] as unknown as ShellView["projects"],
          threads: [
            {
              id: tid("t-imported"),
              projectId: pid("p1"),
              title: "Imported recent",
              status: "idle",
              latestUserAuthoredMessageAt: { epochMilliseconds: 500 },
            },
            {
              id: tid("t-blank"),
              projectId: pid("p1"),
              title: "Fresh blank",
              status: "idle",
              createdAt: { epochMilliseconds: 400 },
            },
            {
              id: tid("t-pinned"),
              projectId: pid("p1"),
              title: "Pinned older",
              status: "idle",
              pinnedAt: { epochMilliseconds: 100 },
              latestUserAuthoredMessageAt: { epochMilliseconds: 200 },
            },
          ] as unknown as ShellView["threads"],
          archivedThreads: [],
          subagentPendingRequests: new Map(),
        },
      ],
    ]);

    const targets = buildThreadTargets(machines, shells);
    expect(targets.map((t) => [t.threadId, t.activityMs])).toEqual([
      [tid("t-pinned"), 200],
      [tid("t-imported"), 500],
      [tid("t-blank"), 400],
    ]);
  });

  it("prioritizes verify, active, ready, blocked, later, and done issues with proper tabs", () => {
    const byId = new Map<string, Issue>([
      ["i-closed", makeIssue({ id: "i-closed", title: "Closed", status: "closed" })],
      ["i-open", makeIssue({ id: "i-open", title: "Ready one", status: "open" })],
      ["i-blocked", makeIssue({ id: "i-blocked", title: "Blocked one", status: "open", blockedBy: ["i-open"] })],
      ["i-verify", makeIssue({ id: "i-verify", title: "Verify one", status: "verify" })],
      ["i-wip", makeIssue({ id: "i-wip", title: "Active one", status: "in_progress" })],
      ["i-later", makeIssue({ id: "i-later", title: "Later one", status: "later" })],
    ]);
    const targets = buildIssueTargets(byId);
    expect(targets.map((t) => [t.issueId, t.tab])).toEqual([
      ["i-verify", "verify"],
      ["i-wip", "active"],
      ["i-open", "ready"],
      ["i-blocked", "blocked"],
      ["i-later", "later"],
      ["i-closed", "all"],
    ]);
  });

  it("derives switch keys from routes", () => {
    expect(routeSwitchKey({ view: "thread", environmentId: env("m1"), threadId: tid("t1") }, env("local"))).toBe(
      "thread:m1/t1",
    );
    expect(routeSwitchKey({ view: "thread", environmentId: null, threadId: tid("t1") }, env("local"))).toBe(
      "thread:local/t1",
    );
    expect(routeSwitchKey({ view: "issues", tab: "ready", issueId: "i-123" }, env("local"))).toBe("issue:i-123");
    expect(routeSwitchKey({ view: "issues", tab: "ready" }, env("local"))).toBeNull();
    expect(routeSwitchKey({ view: "new" }, env("local"))).toBeNull();
  });
});

describe("rankQuickItems", () => {
  const targets: SwitchTarget[] = [
    {
      kind: "thread",
      key: threadSwitchKey("local", "t1"),
      environmentId: env("local"),
      threadId: tid("t1"),
      title: "Fix sidebar layout",
      projectTitle: "note-agent",
      machineLabel: null,
      status: "idle",
      activityMs: 500,
    },
    {
      kind: "issue",
      key: issueSwitchKey("i-1e6cd3"),
      issueId: "i-1e6cd3",
      title: "Cmd K quick switcher",
      status: "in_progress",
      tab: "active",
      app: "agents",
      blocked: false,
      updatedAt: "2026-11-28T03:00:00.000Z",
    },
    {
      kind: "issue",
      key: issueSwitchKey("i-old"),
      issueId: "i-old",
      title: "Cmd K old archived idea",
      status: "closed",
      tab: "all",
      app: "agents",
      blocked: false,
      updatedAt: "2026-11-20T00:00:00.000Z",
    },
  ];

  it("groups recent, active issues, threads, and actions when query is empty", () => {
    const rows = rankQuickItems({
      targets,
      actions: ACTIONS,
      mruKeys: [issueSwitchKey("i-1e6cd3"), "issue:missing"],
      query: "",
    });
    expect(rows.map((r) => [r.section, r.item.key])).toEqual([
      ["recent", issueSwitchKey("i-1e6cd3")],
      ["threads", threadSwitchKey("local", "t1")],
      ["actions", "action:newThread"],
      ["actions", "action:goIssues"],
      ["actions", "action:goVerify"],
    ]);
  });

  it("pre-selects the previous item when browsing and the current item is first", () => {
    const rows = rankQuickItems({
      targets,
      actions: ACTIONS,
      mruKeys: [issueSwitchKey("i-1e6cd3"), threadSwitchKey("local", "t1")],
      query: "",
    });
    expect(initialQuickIndex(rows, "", issueSwitchKey("i-1e6cd3"))).toBe(1);
    expect(initialQuickIndex(rows, "cmd", issueSwitchKey("i-1e6cd3"))).toBe(0);
  });

  it("fuzzy searches issues by ID, title, and threads by project, ranking open over closed", () => {
    const byTitle = rankQuickItems({ targets, actions: ACTIONS, mruKeys: [], query: "cmdk" });
    expect(byTitle.map((r) => r.item.key)).toEqual([issueSwitchKey("i-1e6cd3"), issueSwitchKey("i-old")]);
    expect(byTitle[0]?.positions.length).toBeGreaterThan(0);

    const byId = rankQuickItems({ targets, actions: ACTIONS, mruKeys: [], query: "1e6cd3" });
    expect(byId[0]?.item.key).toBe(issueSwitchKey("i-1e6cd3"));

    const byProject = rankQuickItems({ targets, actions: ACTIONS, mruKeys: [], query: "note-agent" });
    expect(byProject[0]?.item.key).toBe(threadSwitchKey("local", "t1"));
  });

  it("splits highlight runs cleanly", () => {
    expect(highlightRuns("Quick Switch", [0, 1, 6])).toEqual([
      { text: "Qu", hit: true },
      { text: "ick ", hit: false },
      { text: "S", hit: true },
      { text: "witch", hit: false },
    ]);
  });
});

describe("MruSwitcherStore", () => {
  it("records visits in MRU order, deduplicates, and persists to storage", () => {
    const storage = makeMemoryStorage();
    const store = new MruSwitcherStore(storage);
    store.record("issue:i-1");
    store.record("thread:local/t-1");
    store.record("issue:i-1");
    expect(store.entries).toEqual(["issue:i-1", "thread:local/t-1"]);

    const reloaded = new MruSwitcherStore(storage);
    expect(reloaded.entries).toEqual(["issue:i-1", "thread:local/t-1"]);
  });

  it("ignores corrupt storage payloads and toggles quick switcher cleanly", () => {
    const store = new MruSwitcherStore(makeMemoryStorage("{not json"));
    expect(store.entries).toEqual([]);
    expect(store.mode).toBe("closed");
    store.toggleQuick();
    expect(store.mode).toBe("quick");
    store.toggleQuick();
    expect(store.mode).toBe("closed");
  });
});
