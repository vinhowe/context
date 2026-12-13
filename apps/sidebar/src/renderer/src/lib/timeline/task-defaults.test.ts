import { describe, expect, it } from "vitest";
import type { AgentSidebarMachineSummary, AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import { singlePaneLayout } from "./layout";
import { resolveTaskAgentDefaults } from "./task-defaults";
import type { TimelineTask } from "./types";

function makeTask(overrides: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id: "task-1",
    name: "Note Agent",
    color: "blue",
    createdAt: 1000,
    tabUids: [],
    closedTabs: [],
    outlinerThreads: [],
    agentThreads: [],
    canvasBoards: [],
    ...overrides,
  };
}

function makeThread(overrides: Partial<AgentThreadSummary> = {}): AgentThreadSummary {
  return {
    key: "neutron/t-1",
    environmentId: "neutron",
    threadId: "t-1",
    title: "Refactor",
    projectId: "proj-note-agent",
    projectName: "note-agent",
    machineLabel: "neutron",
    archived: false,
    modelSelection: { instanceId: "agy", model: "gemini-4-neon", options: [{ id: "effort", value: "high" }] },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: "/home/vin/.worktrees/note-agent/feat",
    ...overrides,
  };
}

const SECTIONS: readonly AgentSidebarMachineSummary[] = [
  {
    environmentId: "neutron",
    label: "neutron",
    kind: "ssh",
    phase: "connected",
    note: null,
    activityMs: 1000,
    projects: [
      {
        key: "neutron/proj-note-agent",
        environmentId: "neutron",
        projectId: "proj-note-agent",
        title: "note-agent",
        workspaceRoot: "/home/vin/dev/note-agent",
        activityMs: 1000,
        threads: [],
        archivedThreads: [],
      },
    ],
  },
];

describe("resolveTaskAgentDefaults", () => {
  it("returns null when no active task or task has no defaults/surfaces", () => {
    expect(
      resolveTaskAgentDefaults({
        task: null,
        agentThreads: [makeThread()],
        terminals: [],
        agentSections: SECTIONS,
      }),
    ).toBeNull();
    expect(
      resolveTaskAgentDefaults({
        task: makeTask(),
        agentThreads: [makeThread()],
        terminals: [],
        agentSections: SECTIONS,
      }),
    ).toBeNull();
  });

  it("prefers persisted task.agentDefaults over inferred surfaces", () => {
    const task = makeTask({
      agentDefaults: {
        environmentId: "photon",
        projectId: "proj-other",
        instanceId: "claude",
        model: "claude-opus-4-6",
        runtimeMode: "auto",
        workspaceMode: "local",
      },
      agentThreads: [{ environmentId: "neutron", threadId: "t-1", title: "Refactor" }],
    });
    expect(
      resolveTaskAgentDefaults({
        task,
        layout: singlePaneLayout({ kind: "agent", environmentId: "neutron", threadId: "t-1" }),
        agentThreads: [makeThread()],
        terminals: [],
        agentSections: SECTIONS,
      }),
    ).toEqual(task.agentDefaults);
  });

  it("infers machine, project, model, options, modes, and worktree from the focused or MRU agent thread", () => {
    const t1 = makeThread({ threadId: "t-1", key: "neutron/t-1" });
    const t2 = makeThread({
      threadId: "t-2",
      key: "neutron/t-2",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      worktreePath: null,
    });
    const task = makeTask({
      agentThreads: [
        { environmentId: "neutron", threadId: "t-1", title: "A" },
        { environmentId: "neutron", threadId: "t-2", title: "B" },
      ],
      itemMru: ["agent:neutron/t-2", "agent:neutron/t-1"],
    });

    // Focused pane wins over itemMru.
    expect(
      resolveTaskAgentDefaults({
        task,
        layout: singlePaneLayout({ kind: "agent", environmentId: "neutron", threadId: "t-1" }),
        agentThreads: [t1, t2],
        terminals: [],
        agentSections: SECTIONS,
      }),
    ).toEqual({
      environmentId: "neutron",
      projectId: "proj-note-agent",
      instanceId: "agy",
      model: "gemini-4-neon",
      modelOptions: [{ id: "effort", value: "high" }],
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceMode: "worktree",
    });

    // When focused pane is a browser tab, falls back to itemMru (t-2).
    expect(
      resolveTaskAgentDefaults({
        task,
        layout: singlePaneLayout({ kind: "browser", tabUid: "tab-1" }),
        agentThreads: [t1, t2],
        terminals: [],
        agentSections: SECTIONS,
      }),
    ).toEqual({
      environmentId: "neutron",
      projectId: "proj-note-agent",
      instanceId: "codex",
      model: "gpt-5.4",
      runtimeMode: "full-access",
      interactionMode: "default",
    });
  });

  it("matches terminal cwd to a registered project when a task has terminals but no chats yet", () => {
    const term: AgentTerminalSummary = {
      key: "neutron/task:task-1/term-1",
      environmentId: "neutron",
      threadId: "task:task-1",
      terminalId: "term-1",
      title: "zsh",
      cwd: "/home/vin/dev/note-agent/apps/sidebar",
      worktreePath: null,
      machineLabel: "neutron",
      status: "running",
      hasRunningSubprocess: false,
    };
    const task = makeTask({
      terminals: [{ environmentId: "neutron", threadId: "task:task-1", terminalId: "term-1", title: "zsh" }],
    });
    expect(
      resolveTaskAgentDefaults({
        task,
        agentThreads: [],
        terminals: [term],
        agentSections: SECTIONS,
      }),
    ).toEqual({
      environmentId: "neutron",
      projectId: "proj-note-agent",
    });
  });
});
