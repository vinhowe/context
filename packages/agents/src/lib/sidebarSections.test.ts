import { describe, expect, it } from "vitest";

import type { ThreadShell } from "./t3";
import { envId, makeProject, makeThread, projectId, threadId, ts } from "../test/fixtures";
import {
  archiveSectionKey,
  buildProjectGroups,
  buildSidebarNav,
  compareActiveThreads,
  isArchiveSectionKey,
  sortMachineSections,
  threadActivityMs,
  threadNavKey,
  type SidebarMachineSection,
} from "./sidebarSections";

const ENV = envId("env-1");

describe("sidebarSections", () => {
  it("groups active and archived threads per project, omitting archived projects", () => {
    const projects = [makeProject("p1"), makeProject("p2"), makeProject("p3", ts(500))];
    const active = [makeThread("t1", "p1", { activeMs: 100 }), makeThread("t2", "p1", { activeMs: 300 })];
    const archived = [
      makeThread("a1", "p1", { archivedMs: 200 }),
      makeThread("a2", "p1", { archivedMs: 500 }),
      // Duplicate of an active thread is ignored if still active.
      makeThread("t2", "p1", { archivedMs: 900 }),
    ];

    const groups = buildProjectGroups(ENV, projects, active, archived);
    expect(groups.map((g) => g.project.id)).toEqual(["p1", "p2"]);
    expect(groups[0]?.entries.map((e) => e.thread.id)).toEqual(["t2", "t1"]);
    expect(groups[0]?.archivedEntries.map((e) => e.thread.id)).toEqual(["a2", "a1"]);
    expect(groups[1]?.archivedEntries).toEqual([]);
  });

  it("includes archive toggle only for projects with archived threads and expands archived entries on demand", () => {
    const groups = buildProjectGroups(
      ENV,
      [makeProject("p1"), makeProject("p2")],
      [makeThread("t1", "p1", { activeMs: 100 })],
      [makeThread("a1", "p1", { archivedMs: 200 })],
    );
    const sections: SidebarMachineSection[] = [
      {
        machine: { id: ENV, label: "local", kind: "local", address: null },
        phase: "connected",
        status: "live",
        groups,
      },
    ];
    const toggleKey = archiveSectionKey(ENV, projectId("p1"));
    expect(isArchiveSectionKey(toggleKey)).toBe(true);
    expect(isArchiveSectionKey(threadNavKey(ENV, threadId("t1")))).toBe(false);

    const collapsed = buildSidebarNav(sections, new Set());
    expect(collapsed.navIds).toEqual([threadNavKey(ENV, threadId("t1")), toggleKey]);
    expect(collapsed.visibleThreads.map((e) => e.thread.id)).toEqual(["t1"]);
    expect(collapsed.archiveKeyByThread.get(threadNavKey(ENV, threadId("a1")))).toBe(toggleKey);

    const expanded = buildSidebarNav(sections, new Set([toggleKey]));
    expect(expanded.navIds).toEqual([threadNavKey(ENV, threadId("t1")), toggleKey, threadNavKey(ENV, threadId("a1"))]);
    expect(expanded.visibleThreads.map((e) => e.thread.id)).toEqual(["t1", "a1"]);
  });

  it("resolves threadActivityMs through the user-message fallback chain", () => {
    // User-authored message beats a later run request (e.g. background wake).
    expect(threadActivityMs(makeThread("t1", "p1", { userAuthoredMs: 400, activeMs: 900 }))).toBe(400);
    // Falls back to latestUserMessageAt, then run requested/started, visible message, and createdAt.
    expect(threadActivityMs(makeThread("t2", "p1", { userMs: 350, activeMs: 800 }))).toBe(350);
    expect(threadActivityMs(makeThread("t3", "p1", { activeMs: 300, startedMs: 250 }))).toBe(300);
    expect(threadActivityMs(makeThread("t4", "p1", { startedMs: 250, visibleMsgMs: 200 }))).toBe(250);
    expect(threadActivityMs(makeThread("t5", "p1", { visibleMsgMs: 200, createdMs: 100 }))).toBe(200);
    expect(threadActivityMs(makeThread("t6", "p1", { createdMs: 100 }))).toBe(100);
    expect(threadActivityMs(makeThread("t7", "p1"))).toBe(0);
  });

  it("sorts pinned threads first (respecting pinOrderKey), then by last user message with fallbacks", () => {
    const threads = [
      makeThread("unpinned-new", "p1", { userAuthoredMs: 900 }),
      makeThread("imported-mid", "p1", { userAuthoredMs: 500, updatedMs: 9999 }),
      makeThread("blank-new", "p1", { createdMs: 700 }),
      makeThread("pinned-unkeyed", "p1", { pinnedMs: 100, userAuthoredMs: 200 }),
      makeThread("pinned-b", "p1", { pinnedMs: 100, pinOrderKey: "b", userAuthoredMs: 800 }),
      makeThread("pinned-a", "p1", { pinnedMs: 100, pinOrderKey: "a", userAuthoredMs: 100 }),
      makeThread("old-wake", "p1", { userAuthoredMs: 300, activeMs: 950 }),
    ];

    const sorted = threads.toSorted(compareActiveThreads);
    expect(sorted.map((t) => t.id)).toEqual([
      "pinned-a",
      "pinned-b",
      "pinned-unkeyed",
      "unpinned-new",
      "blank-new",
      "imported-mid",
      "old-wake",
    ]);
  });

  it("sorts projects and machines by most recent active thread activity", () => {
    const pOld = makeProject("alpha");
    const pHot = makeProject("zeta");
    const pEmpty = makeProject("beta");
    const groupsA = buildProjectGroups(
      ENV,
      [pOld, pHot, pEmpty],
      [makeThread("t-old", "alpha", { userAuthoredMs: 100 }), makeThread("t-hot", "zeta", { userAuthoredMs: 500 })],
      [],
    );
    expect(groupsA.map((g) => g.project.id)).toEqual(["zeta", "alpha", "beta"]);

    const env2 = envId("env-2");
    const groupsB = buildProjectGroups(
      env2,
      [makeProject("gamma")],
      [makeThread("t-newest", "gamma", { userAuthoredMs: 900 })],
      [],
    );
    const sections: SidebarMachineSection[] = [
      {
        machine: { id: ENV, label: "photon", kind: "local", address: null },
        phase: "connected",
        status: "live",
        groups: groupsA,
      },
      {
        machine: { id: env2, label: "neutron", kind: "ssh", address: "neutron" },
        phase: "connected",
        status: "live",
        groups: groupsB,
      },
    ];
    expect(sortMachineSections(sections).map((s) => s.machine.label)).toEqual(["neutron", "photon"]);
  });

  it("excludes subagents, side chats, workflow steps, and delegated children whose parent is listed", () => {
    const parent = makeThread("parent", "p1", { userAuthoredMs: 100 });
    const subagent = makeThread("sub-1", "p1", {
      userAuthoredMs: 500,
      lineage: {
        rootThreadId: threadId("parent"),
        parentThreadId: threadId("parent"),
        relationshipToParent: "subagent",
      },
    });
    const sideChat = makeThread("side-1", "p1", {
      userAuthoredMs: 400,
      lineage: {
        rootThreadId: threadId("parent"),
        parentThreadId: threadId("parent"),
        relationshipToParent: "fork",
        sideChat: true,
      },
    });
    const workflowStep = makeThread("wf-1", "p1", {
      userAuthoredMs: 450,
      lineage: {
        rootThreadId: threadId("parent"),
        parentThreadId: threadId("parent"),
        relationshipToParent: null,
        workflowStep: true,
      },
    });
    const delegated = makeThread("del-1", "p1", {
      userAuthoredMs: 480,
      delegatedFrom: { environmentId: ENV, threadId: threadId("parent"), title: "Parent" },
    });
    const listedFork = makeThread("fork-1", "p1", {
      userAuthoredMs: 300,
      lineage: { rootThreadId: threadId("parent"), parentThreadId: threadId("parent"), relationshipToParent: "fork" },
    });

    const groups = buildProjectGroups(
      ENV,
      [makeProject("p1")],
      [parent, subagent, sideChat, workflowStep, delegated, listedFork],
      [],
    );
    expect(groups[0]?.entries.map((e) => e.thread.id)).toEqual(["fork-1", "parent"]);
  });

  it("hides departed handoff copies when their continuation is active and preserves pre-computed subagent request rollups", () => {
    const baseStatusFields = {
      pendingRuntimeRequest: null,
      pendingUserInputQuestions: [],
      modelSelection: { instanceId: "antigravity", model: "gemini" },
      runtimeMode: "full-access",
      interactionMode: "default",
      worktreePath: null,
      latestRunId: null,
      latestRunStatus: null,
      latestRunCompletedAt: null,
      latestRunStopRequested: false,
      latestRunBackgroundWake: false,
      activeBackgroundWork: null,
      lastVisitedAt: null,
      settledOverride: null,
      settledAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      deletedAt: null,
    };
    const movedCopy = {
      ...makeThread("copy-1", "p1", { userAuthoredMs: 300, createdMs: 50 }),
      ...baseStatusFields,
      handoff: {
        state: "departed",
        handoffId: "h1",
        environmentId: envId("env-remote"),
        label: "remote",
        threadId: threadId("cont-1"),
      },
    } as unknown as ThreadShell;
    const orphanCopy = {
      ...makeThread("copy-2", "p1", { userAuthoredMs: 250, createdMs: 50 }),
      ...baseStatusFields,
      handoff: {
        state: "departed",
        handoffId: "h2",
        environmentId: envId("env-offline"),
        label: "offline",
        threadId: threadId("missing-1"),
      },
    } as unknown as ThreadShell;
    const parent = {
      ...makeThread("parent", "p1", { userAuthoredMs: 100, createdMs: 50 }),
      ...baseStatusFields,
    } as unknown as ThreadShell;

    const groups = buildProjectGroups(ENV, [makeProject("p1")], [movedCopy, orphanCopy, parent], [], {
      allActiveThreadKeys: new Set([`${ENV}/copy-1`, `${ENV}/copy-2`, `${ENV}/parent`, "env-remote/cont-1"]),
      subagentPendingRequests: new Map([[threadId("parent"), "approval"]]),
    });
    expect(groups[0]?.entries.map((e) => e.thread.id)).toEqual(["copy-2", "parent"]);
    expect(groups[0]?.entries.find((e) => e.thread.id === "parent")?.status).toBe("approval");
  });
});
