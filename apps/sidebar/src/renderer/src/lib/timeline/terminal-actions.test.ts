import { describe, expect, it } from "vitest";
import type { AgentMachineSummary, AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import { singlePaneLayout, splitPane } from "./layout";
import { resolveTerminalLaunchPlan } from "./terminal-targets";
import type { TimelineTask } from "./types";

const MACHINES: readonly AgentMachineSummary[] = [
  { id: "env-local", label: "Local", kind: "local", address: null },
  { id: "env-neutron", label: "neutron", kind: "ssh", address: "vin@neutron" },
];

const AGENT_A: AgentThreadSummary = {
  key: "env-local/t-local",
  environmentId: "env-local",
  threadId: "t-local",
  title: "Local refactor",
  projectName: "note-agent",
  machineLabel: "Local",
  archived: false,
  cwd: "/Users/vin/dev/note-agent",
  worktreePath: null,
  branch: "main",
};

const AGENT_B: AgentThreadSummary = {
  key: "env-neutron/t-neutron",
  environmentId: "env-neutron",
  threadId: "t-neutron",
  title: "Terminal work",
  projectName: "note-agent",
  machineLabel: "neutron",
  archived: false,
  cwd: "/home/vin/.t3/worktrees/note-agent/wt-term",
  worktreePath: "/home/vin/.t3/worktrees/note-agent/wt-term",
  branch: "t3/terminal",
};

function makeTask(partial: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id: "task-1",
    name: "Workspace",
    color: "blue",
    createdAt: 1,
    items: [
      { kind: "browser", tabUid: "tab-1" },
      { kind: "agent", environmentId: AGENT_A.environmentId, threadId: AGENT_A.threadId, title: AGENT_A.title },
      { kind: "agent", environmentId: AGENT_B.environmentId, threadId: AGENT_B.threadId, title: AGENT_B.title },
    ],
    closedTabs: [],
    ...partial,
  };
}

describe("resolveTerminalLaunchPlan", () => {
  it("prefers the focused agent pane over task.agentThreads[0]", () => {
    const layout = singlePaneLayout({
      kind: "agent",
      environmentId: AGENT_B.environmentId,
      threadId: AGENT_B.threadId,
    });
    const task = makeTask({ layout });
    const plan = resolveTerminalLaunchPlan({
      task,
      agentThreads: [AGENT_A, AGENT_B],
      terminals: [],
      machines: MACHINES,
      defaultEnvironmentId: "env-local",
    });

    expect(plan.defaultTarget?.environmentId).toBe("env-neutron");
    expect(plan.defaultTarget?.threadId).toBe("t-neutron");
    expect(plan.defaultTarget?.worktreePath).toBe("/home/vin/.t3/worktrees/note-agent/wt-term");
    expect(plan.defaultTarget?.shortLabel).toBe("neutron, t3/terminal");
    expect(plan.targets.map((t) => t.key)).toEqual([
      "agent:env-neutron/t-neutron",
      "agent:env-local/t-local",
      "machine:env-local",
      "machine:env-neutron",
    ]);
  });

  it("inherits the split sibling agent when invoked from a Cmd+\\ picker pane", () => {
    const base = singlePaneLayout(
      { kind: "agent", environmentId: AGENT_B.environmentId, threadId: AGENT_B.threadId },
      "p-agent",
    );
    const split = splitPane(base, "p-agent", "row", { kind: "picker" });
    const task = makeTask({ layout: split, itemMru: ["agent:env-local/t-local"] });

    const plan = resolveTerminalLaunchPlan({
      task,
      paneId: split.focusedPaneId,
      agentThreads: [AGENT_A, AGENT_B],
      terminals: [],
      machines: MACHINES,
      defaultEnvironmentId: "env-local",
    });

    expect(plan.defaultTarget?.environmentId).toBe("env-neutron");
    expect(plan.defaultTarget?.threadId).toBe("t-neutron");
  });

  it("falls back to task.itemMru when focused on a browser tab", () => {
    const layout = singlePaneLayout({ kind: "browser", tabUid: "tab-1" });
    const task = makeTask({
      layout,
      itemMru: ["tab:tab-1", "agent:env-neutron/t-neutron", "agent:env-local/t-local"],
    });

    const plan = resolveTerminalLaunchPlan({
      task,
      agentThreads: [AGENT_A, AGENT_B],
      terminals: [],
      machines: MACHINES,
      defaultEnvironmentId: "env-local",
    });

    expect(plan.defaultTarget?.environmentId).toBe("env-neutron");
    expect(plan.defaultTarget?.threadId).toBe("t-neutron");
  });

  it("inherits a focused standalone terminal's machine and cwd", () => {
    const term: AgentTerminalSummary = {
      key: "env-neutron/task:task-1/term-1",
      environmentId: "env-neutron",
      threadId: "task:task-1",
      terminalId: "term-1",
      title: "zsh",
      cwd: "/home/vin/dev/note-agent",
      worktreePath: null,
      machineLabel: "neutron",
      status: "running",
      hasRunningSubprocess: false,
    };
    const layout = singlePaneLayout({
      kind: "terminal",
      environmentId: term.environmentId,
      threadId: term.threadId,
      terminalId: term.terminalId,
      cwd: term.cwd,
    });
    const task = makeTask({ layout, items: [{ kind: "browser", tabUid: "tab-1" }] });

    const plan = resolveTerminalLaunchPlan({
      task,
      agentThreads: [],
      terminals: [term],
      machines: MACHINES,
      defaultEnvironmentId: "env-local",
    });

    expect(plan.defaultTarget?.environmentId).toBe("env-neutron");
    expect(plan.defaultTarget?.threadId).toBe("task:task-1");
    expect(plan.defaultTarget?.cwd).toBe("/home/vin/dev/note-agent");
  });

  it("falls back to connected machines when the task has no agents or terminals", () => {
    const task = makeTask({ items: [], itemMru: [] });
    const plan = resolveTerminalLaunchPlan({
      task,
      agentThreads: [],
      terminals: [],
      machines: MACHINES,
      defaultEnvironmentId: "env-local",
      defaultCwdForEnv: (envId) => (envId === "env-neutron" ? "/home/vin/dev" : "/Users/vin/dev"),
    });

    expect(plan.defaultTarget?.environmentId).toBe("env-local");
    expect(plan.defaultTarget?.detail).toBe("Local, ~/dev");
    expect(plan.targets.map((t) => t.key)).toEqual(["machine:env-local", "machine:env-neutron"]);
  });
});
