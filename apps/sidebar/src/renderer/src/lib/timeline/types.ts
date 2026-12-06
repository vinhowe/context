export const TASK_COLORS = ["blue", "emerald", "amber", "violet", "rose", "cyan"] as const;
export type TaskColorId = (typeof TASK_COLORS)[number];

export interface TaskTabSnapshot {
  readonly uid: string;
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
  readonly closedAt: number;
}

export interface TaskOutlinerLink {
  readonly threadId: string;
  readonly title: string;
}

export interface TaskAgentLink {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

export interface TimelineTask {
  readonly id: string;
  readonly name: string;
  readonly color: TaskColorId;
  readonly createdAt: number;
  readonly tabUids: readonly string[];
  readonly closedTabs: readonly TaskTabSnapshot[];
  readonly outlinerThreads: readonly TaskOutlinerLink[];
  readonly agentThreads: readonly TaskAgentLink[];
  readonly itemMru?: readonly string[];
  readonly lastOutlinerThreadId?: string;
}

export interface WorkSession {
  readonly id: string;
  readonly taskId: string;
  readonly startAt: number;
  readonly endAt: number | null;
}

export interface TimelineState {
  readonly version: 1;
  readonly tasks: readonly TimelineTask[];
  readonly sessions: readonly WorkSession[];
  readonly activeTaskId: string | null;
  readonly taskMru?: readonly string[];
}

export interface LiveTabRef {
  readonly id: number;
  readonly uid: string;
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
}

export interface OutlinerThreadOption {
  readonly id: string;
  readonly title: string;
}

export interface SessionFeedEntry {
  readonly session: WorkSession;
  readonly task: TimelineTask;
  readonly active: boolean;
  readonly durationMs: number;
  /** Non-null when there is an idle gap >= 15m immediately after this session (visually above it in newest-first order). */
  readonly gapAboveMs: number | null;
}

const DOT_CLASSES: Readonly<Record<TaskColorId, string>> = {
  blue: "bg-blue-500",
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  violet: "bg-violet-500",
  rose: "bg-rose-500",
  cyan: "bg-cyan-500",
};

const RAIL_CLASSES: Readonly<Record<TaskColorId, string>> = {
  blue: "border-blue-500/40",
  emerald: "border-emerald-500/40",
  amber: "border-amber-500/40",
  violet: "border-violet-500/40",
  rose: "border-rose-500/40",
  cyan: "border-cyan-500/40",
};

export function taskDotClass(color: TaskColorId): string {
  return DOT_CLASSES[color];
}

export function taskRailClass(color: TaskColorId): string {
  return RAIL_CLASSES[color];
}

export function nextTaskColor(count: number): TaskColorId {
  return TASK_COLORS[count % TASK_COLORS.length] ?? "blue";
}

export function agentLinkKey(environmentId: string, threadId: string): string {
  return `${environmentId}/${threadId}`;
}
