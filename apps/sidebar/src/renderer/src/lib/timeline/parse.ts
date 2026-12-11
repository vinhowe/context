import { sanitizeTimelineState } from "./isolation";
import { parseWorkspaceLayout } from "./layout";
import {
  nextTaskColor,
  TASK_COLORS,
  type TaskAgentLink,
  type TaskCanvasLink,
  type TaskColorId,
  type TaskOutlinerLink,
  type TaskTabSnapshot,
  type TimelineState,
  type TimelineTask,
  type WorkSession,
} from "./types";

export const EMPTY_TIMELINE: TimelineState = {
  version: 1,
  tasks: [],
  sessions: [],
  activeTaskId: null,
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isTaskColor(v: unknown): v is TaskColorId {
  return typeof v === "string" && (TASK_COLORS as readonly string[]).includes(v);
}

function parseArray<T>(raw: unknown, map: (item: unknown, index: number) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = map(raw[i], i);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

function parseSnapshot(raw: unknown): TaskTabSnapshot | null {
  if (!isRecord(raw) || typeof raw.url !== "string" || !raw.url) return null;
  return {
    uid: typeof raw.uid === "string" ? raw.uid : raw.url,
    url: raw.url,
    title: typeof raw.title === "string" ? raw.title : raw.url,
    favicon: typeof raw.favicon === "string" ? raw.favicon : "",
    closedAt: typeof raw.closedAt === "number" ? raw.closedAt : 0,
  };
}

function parseOutlinerLink(raw: unknown): TaskOutlinerLink | null {
  if (!isRecord(raw) || typeof raw.threadId !== "string" || !raw.threadId) return null;
  return { threadId: raw.threadId, title: typeof raw.title === "string" ? raw.title : raw.threadId };
}

function parseAgentLink(raw: unknown): TaskAgentLink | null {
  if (!isRecord(raw) || typeof raw.environmentId !== "string" || typeof raw.threadId !== "string") return null;
  if (!raw.environmentId || !raw.threadId) return null;
  return {
    environmentId: raw.environmentId,
    threadId: raw.threadId,
    title: typeof raw.title === "string" ? raw.title : raw.threadId,
  };
}

function parseCanvasLink(raw: unknown): TaskCanvasLink | null {
  if (!isRecord(raw) || typeof raw.boardId !== "string" || !raw.boardId) return null;
  return { boardId: raw.boardId, title: typeof raw.title === "string" ? raw.title : raw.boardId };
}

function parseTaskExtras(
  raw: Record<string, unknown>,
): Pick<TimelineTask, "itemMru" | "lastOutlinerThreadId" | "layout"> {
  const itemMru = parseArray(raw.itemMru, (k) => (typeof k === "string" ? k : null));
  const lastOutlinerThreadId =
    typeof raw.lastOutlinerThreadId === "string" && raw.lastOutlinerThreadId ? raw.lastOutlinerThreadId : undefined;
  const layout = parseWorkspaceLayout(raw.layout);
  return {
    ...(itemMru.length > 0 ? { itemMru } : {}),
    ...(lastOutlinerThreadId ? { lastOutlinerThreadId } : {}),
    ...(layout ? { layout } : {}),
  };
}

function parseTask(raw: unknown, index: number): TimelineTask | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  if (!raw.id || !raw.name) return null;
  return {
    id: raw.id,
    name: raw.name,
    color: isTaskColor(raw.color) ? raw.color : nextTaskColor(index),
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
    tabUids: parseArray(raw.tabUids, (u) => (typeof u === "string" ? u : null)),
    closedTabs: parseArray(raw.closedTabs, parseSnapshot),
    outlinerThreads: parseArray(raw.outlinerThreads, parseOutlinerLink),
    agentThreads: parseArray(raw.agentThreads, parseAgentLink),
    canvasBoards: parseArray(raw.canvasBoards, parseCanvasLink),
    ...parseTaskExtras(raw),
  };
}

function parseSession(raw: unknown, taskIds: ReadonlySet<string>): WorkSession | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.taskId !== "string") return null;
  if (!taskIds.has(raw.taskId) || typeof raw.startAt !== "number") return null;
  return {
    id: raw.id,
    taskId: raw.taskId,
    startAt: raw.startAt,
    endAt: typeof raw.endAt === "number" ? raw.endAt : null,
  };
}

export function parseTimelineState(raw: unknown): TimelineState {
  if (!isRecord(raw) || raw.version !== 1) return EMPTY_TIMELINE;
  const tasks = parseArray(raw.tasks, parseTask);
  const taskIds = new Set(tasks.map((t) => t.id));
  const sessions = parseArray(raw.sessions, (s) => parseSession(s, taskIds));
  const activeTaskId = typeof raw.activeTaskId === "string" && taskIds.has(raw.activeTaskId) ? raw.activeTaskId : null;
  const taskMru = parseArray(raw.taskMru, (id) => (typeof id === "string" && taskIds.has(id) ? id : null));
  const unassignedLayout = parseWorkspaceLayout(raw.unassignedLayout);
  return sanitizeTimelineState({
    version: 1,
    tasks,
    sessions,
    activeTaskId,
    ...(taskMru.length > 0 ? { taskMru } : {}),
    ...(unassignedLayout ? { unassignedLayout } : {}),
  });
}
