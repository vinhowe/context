import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

import type { EnvironmentId, Project, ThreadId, ThreadShell } from "./t3";
import {
  archiveSectionKey,
  buildProjectGroups,
  buildSidebarNav,
  isArchiveSectionKey,
  threadNavKey,
  type SidebarMachineSection,
} from "./sidebarSections";

const ENV = "env-1" as EnvironmentId;
const ts = (ms: number) => DateTime.makeUnsafe(ms);

const makeProject = (id: string, archivedAt: DateTime.Utc | null = null): Project =>
  ({
    id: id as Project["id"],
    title: id,
    workspaceRoot: `/repo/${id}`,
    archivedAt,
  }) as unknown as Project;

const makeThread = (
  id: string,
  projectId: string,
  opts: { activeMs?: number; archivedMs?: number | null; updatedMs?: number } = {},
): ThreadShell =>
  ({
    id: id as ThreadId,
    projectId: projectId as Project["id"],
    title: `Thread ${id}`,
    status: "idle",
    latestRunRequestedAt: opts.activeMs ? ts(opts.activeMs) : null,
    latestRunStartedAt: null,
    archivedAt: opts.archivedMs ? ts(opts.archivedMs) : null,
    updatedAt: ts(opts.updatedMs ?? 1000),
  }) as unknown as ThreadShell;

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
    const toggleKey = archiveSectionKey(ENV, "p1" as Project["id"]);
    expect(isArchiveSectionKey(toggleKey)).toBe(true);
    expect(isArchiveSectionKey(threadNavKey(ENV, "t1" as ThreadId))).toBe(false);

    const collapsed = buildSidebarNav(sections, new Set());
    expect(collapsed.navIds).toEqual([threadNavKey(ENV, "t1" as ThreadId), toggleKey]);
    expect(collapsed.visibleThreads.map((e) => e.thread.id)).toEqual(["t1"]);
    expect(collapsed.archiveKeyByThread.get(threadNavKey(ENV, "a1" as ThreadId))).toBe(toggleKey);

    const expanded = buildSidebarNav(sections, new Set([toggleKey]));
    expect(expanded.navIds).toEqual([
      threadNavKey(ENV, "t1" as ThreadId),
      toggleKey,
      threadNavKey(ENV, "a1" as ThreadId),
    ]);
    expect(expanded.visibleThreads.map((e) => e.thread.id)).toEqual(["t1", "a1"]);
  });
});
