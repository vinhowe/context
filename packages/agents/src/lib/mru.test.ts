import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { MruSwitcherStore } from "./mru.svelte";
import { issueSwitchKey, orderMruTargets, threadSwitchKey, type SwitchTarget } from "./switcher";

const env = (value: string) => value as EnvironmentId;
const tid = (value: string) => value as ThreadId;

const THREAD_A: SwitchTarget = {
  kind: "thread",
  key: threadSwitchKey("local", "t-a"),
  environmentId: env("local"),
  threadId: tid("t-a"),
  title: "Thread A",
  projectTitle: "note-agent",
  machineLabel: null,
  status: "idle",
  activityMs: 1_700_000_000_000,
};

const THREAD_B: SwitchTarget = {
  kind: "thread",
  key: threadSwitchKey("local", "t-b"),
  environmentId: env("local"),
  threadId: tid("t-b"),
  title: "Thread B",
  projectTitle: "note-agent",
  machineLabel: null,
  status: "running",
  activityMs: 1_700_000_500_000,
};

const ISSUE_1: SwitchTarget = {
  kind: "issue",
  key: issueSwitchKey("i-111"),
  issueId: "i-111",
  title: "Control tab MRU switcher",
  status: "in_progress",
  tab: "active",
  app: "agents",
  blocked: false,
  updatedAt: "2026-11-28T03:00:00.000Z",
};

const ISSUE_CLOSED: SwitchTarget = {
  kind: "issue",
  key: issueSwitchKey("i-done"),
  issueId: "i-done",
  title: "Old closed issue",
  status: "closed",
  tab: "all",
  app: "agents",
  blocked: false,
  updatedAt: "2026-11-28T04:00:00.000Z",
};

const ALL_TARGETS: readonly SwitchTarget[] = [THREAD_A, THREAD_B, ISSUE_1, ISSUE_CLOSED];

describe("orderMruTargets", () => {
  it("puts current item first, then MRU history across threads and issues, then active backfill", () => {
    const ordered = orderMruTargets(ALL_TARGETS, [ISSUE_1.key, "thread:local/gone", THREAD_A.key], THREAD_B.key);
    expect(ordered.map((t) => t.key)).toEqual([THREAD_B.key, ISSUE_1.key, THREAD_A.key]);
  });

  it("backfills unvisited active threads and issues by recency while skipping unvisited closed issues", () => {
    const ordered = orderMruTargets(ALL_TARGETS, [], THREAD_A.key);
    expect(ordered.map((t) => t.key)).toEqual([THREAD_A.key, ISSUE_1.key, THREAD_B.key]);
  });

  it("keeps a closed issue in the list if it was explicitly visited in MRU", () => {
    const ordered = orderMruTargets(ALL_TARGETS, [ISSUE_CLOSED.key], THREAD_A.key);
    expect(ordered.map((t) => t.key)).toEqual([THREAD_A.key, ISSUE_CLOSED.key, ISSUE_1.key, THREAD_B.key]);
  });
});

describe("MruSwitcherStore Ctrl+Tab cycling", () => {
  const items = [THREAD_B, ISSUE_1, THREAD_A];

  it("opens on index 1 (previous item) on first forward Ctrl+Tab and wraps cleanly", () => {
    const store = new MruSwitcherStore(null);
    store.stepMru(items, 1);
    expect(store.mode).toBe("mru");
    expect(store.mruIndex).toBe(1);
    expect(store.mruItems[store.mruIndex]?.key).toBe(ISSUE_1.key);

    store.stepMru(items, 1);
    expect(store.mruIndex).toBe(2);

    store.stepMru(items, 1);
    expect(store.mruIndex).toBe(0);

    const chosen = store.commitMru();
    expect(chosen?.key).toBe(THREAD_B.key);
    expect(store.mode).toBe("closed");
    expect(store.mruItems).toEqual([]);
  });

  it("opens on the last item on Ctrl+Shift+Tab and steps backward", () => {
    const store = new MruSwitcherStore(null);
    store.stepMru(items, -1);
    expect(store.mode).toBe("mru");
    expect(store.mruIndex).toBe(2);

    store.stepMru(items, -1);
    expect(store.mruIndex).toBe(1);
    expect(store.commitMru()?.key).toBe(ISSUE_1.key);
  });

  it("handles empty and single-item lists, hover, cancel, and mode transitions", () => {
    const store = new MruSwitcherStore(null);
    store.stepMru([], 1);
    expect(store.mode).toBe("closed");

    store.stepMru([THREAD_A], 1);
    expect(store.mode).toBe("mru");
    expect(store.mruIndex).toBe(0);
    store.close();
    expect(store.commitMru()).toBeNull();

    store.stepMru(items, 1);
    store.hoverMru(2);
    expect(store.mruIndex).toBe(2);
    store.openQuick();
    expect(store.mode).toBe("quick");
    expect(store.mruItems).toEqual([]);
  });
});
