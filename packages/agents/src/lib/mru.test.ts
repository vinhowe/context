import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { MruSwitcherStore } from "./mru.svelte";
import { describeMruPending, EMPTY_MRU_STATE, MRU_HALF_PAGE, stepMruKey, type MruKeyInput } from "./mruVim";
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

  it("supports clamped half-page moves and top/bottom/index jumps", () => {
    const store = new MruSwitcherStore(null);
    store.stepMru(ALL_TARGETS, 1);
    expect(store.mruIndex).toBe(1);

    store.moveMru(MRU_HALF_PAGE, false);
    expect(store.mruIndex).toBe(ALL_TARGETS.length - 1);

    store.moveMru(-MRU_HALF_PAGE, false);
    expect(store.mruIndex).toBe(0);

    store.jumpMru("bottom");
    expect(store.mruIndex).toBe(ALL_TARGETS.length - 1);

    store.jumpMru("top");
    expect(store.mruIndex).toBe(0);

    store.jumpMru(2);
    expect(store.mruIndex).toBe(2);
  });
});

describe("mruVim key bindings", () => {
  const key = (k: string, mods: Partial<MruKeyInput> = {}): MruKeyInput => ({
    key: k,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    repeat: false,
    ...mods,
  });

  it("navigates with Ctrl+J/K, Ctrl+N/P, Ctrl+Down/Up, Ctrl+D/U, Ctrl+g/gg, and Ctrl+Shift+G while holding Ctrl", () => {
    expect(stepMruKey(EMPTY_MRU_STATE, key("j", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: 1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("k", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: -1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("n", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: 1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("p", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: -1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("ArrowDown", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: 1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("ArrowUp", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: -1,
      wrap: true,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("d", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: MRU_HALF_PAGE,
      wrap: false,
    });
    expect(stepMruKey(EMPTY_MRU_STATE, key("u", { ctrlKey: true }))).toMatchObject({
      kind: "move",
      delta: -MRU_HALF_PAGE,
      wrap: false,
    });

    const firstG = stepMruKey(EMPTY_MRU_STATE, key("g", { ctrlKey: true }));
    expect(firstG.kind).toBe("pending");
    if (firstG.kind === "pending") {
      expect(describeMruPending(firstG.state)).toBe("g");
      expect(stepMruKey(firstG.state, key("g", { ctrlKey: true }))).toMatchObject({ kind: "jump", target: "top" });
    }
    expect(stepMruKey(EMPTY_MRU_STATE, key("G", { ctrlKey: true, shiftKey: true }))).toMatchObject({
      kind: "jump",
      target: "bottom",
    });
  });

  it("commits on Ctrl+L/Ctrl+M/Enter and cancels on Esc/Ctrl+C/Ctrl+[", () => {
    expect(stepMruKey(EMPTY_MRU_STATE, key("l", { ctrlKey: true }))).toEqual({ kind: "commit" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("m", { ctrlKey: true }))).toEqual({ kind: "commit" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("Enter", { ctrlKey: true }))).toEqual({ kind: "commit" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("c", { ctrlKey: true }))).toEqual({ kind: "cancel" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("[", { ctrlKey: true }))).toEqual({ kind: "cancel" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("Escape", { ctrlKey: true }))).toEqual({ kind: "cancel" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("Control", { ctrlKey: true }))).toEqual({ kind: "pass" });
  });

  it("supports plain vim j/k, counts, gg/G, l/o commit, and q/Esc cancel", () => {
    expect(stepMruKey(EMPTY_MRU_STATE, key("j"))).toMatchObject({ kind: "move", delta: 1, wrap: true });
    expect(stepMruKey(EMPTY_MRU_STATE, key("k"))).toMatchObject({ kind: "move", delta: -1, wrap: true });

    const c3 = stepMruKey(EMPTY_MRU_STATE, key("3"));
    expect(c3.kind).toBe("pending");
    if (c3.kind === "pending") {
      expect(describeMruPending(c3.state)).toBe("3");
      expect(stepMruKey(c3.state, key("j"))).toMatchObject({ kind: "move", delta: 3, wrap: false });
      expect(stepMruKey(c3.state, key("G", { shiftKey: true }))).toMatchObject({ kind: "jump", target: 2 });
      expect(stepMruKey(c3.state, key("Escape"))).toEqual({ kind: "pending", state: EMPTY_MRU_STATE });
    }

    const g1 = stepMruKey(EMPTY_MRU_STATE, key("g"));
    if (g1.kind === "pending") {
      expect(stepMruKey(g1.state, key("g"))).toMatchObject({ kind: "jump", target: "top" });
    }
    expect(stepMruKey(EMPTY_MRU_STATE, key("G", { shiftKey: true }))).toMatchObject({ kind: "jump", target: "bottom" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("l"))).toEqual({ kind: "commit" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("o"))).toEqual({ kind: "commit" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("q"))).toEqual({ kind: "cancel" });
    expect(stepMruKey(EMPTY_MRU_STATE, key("Escape"))).toEqual({ kind: "cancel" });
  });
});
