import { sanitizeTimelineState } from "./isolation";
import { parseWorkspaceLayout } from "./layout";
import {
  nextTaskColor,
  TASK_COLORS,
  taskLinkKey,
  type TaskAgentDefaults,
  type TaskAgentLink,
  type TaskAgentModelOption,
  type TaskCanvasLink,
  type TaskClosedLink,
  type TaskColorId,
  type TaskLinkRef,
  type TaskOutlinerLink,
  type TaskTabSnapshot,
  type TaskTerminalLink,
  type TimelineState,
  type TimelineTask,
  type WorkSession,
} from "./types";

export const EMPTY_TIMELINE: TimelineState = {
  version: 2,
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

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function parseTerminalLink(raw: unknown): TaskTerminalLink | null {
  if (!isRecord(raw)) return null;
  const environmentId = nonEmptyStr(raw.environmentId);
  const threadId = nonEmptyStr(raw.threadId);
  const terminalId = nonEmptyStr(raw.terminalId);
  if (!environmentId || !threadId || !terminalId) return null;
  const cwd = nonEmptyStr(raw.cwd);
  return {
    environmentId,
    threadId,
    terminalId,
    ...(cwd ? { cwd } : {}),
    title: nonEmptyStr(raw.title) ?? terminalId,
  };
}

function parseTaskLinkRef(raw: unknown): TaskLinkRef | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") return null;
  if (raw.kind === "browser") {
    const tabUid = nonEmptyStr(raw.tabUid);
    return tabUid ? { kind: "browser", tabUid } : null;
  }
  if (raw.kind === "agent") {
    const link = parseAgentLink(raw);
    return link ? { kind: "agent", ...link } : null;
  }
  if (raw.kind === "outliner") {
    const link = parseOutlinerLink(raw);
    return link ? { kind: "outliner", ...link } : null;
  }
  if (raw.kind === "canvas") {
    const link = parseCanvasLink(raw);
    return link ? { kind: "canvas", ...link } : null;
  }
  if (raw.kind === "terminal") {
    const link = parseTerminalLink(raw);
    return link ? { kind: "terminal", ...link } : null;
  }
  return null;
}

function dedupeItems(items: readonly TaskLinkRef[]): readonly TaskLinkRef[] {
  const seen = new Set<string>();
  const out: TaskLinkRef[] = [];
  for (const item of items) {
    const key = taskLinkKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Losslessly migrate a v1 task's 5 parallel surface arrays + `itemOrder` into canonical ordered `items`. */
function migrateV1TaskItems(raw: Record<string, unknown>): readonly TaskLinkRef[] {
  const outliners = parseArray(raw.outlinerThreads, parseOutlinerLink).map((link): TaskLinkRef => ({
    kind: "outliner",
    ...link,
  }));
  const agents = parseArray(raw.agentThreads, parseAgentLink).map((link): TaskLinkRef => ({ kind: "agent", ...link }));
  const canvases = parseArray(raw.canvasBoards, parseCanvasLink).map((link): TaskLinkRef => ({
    kind: "canvas",
    ...link,
  }));
  const terminals = parseArray(raw.terminals, parseTerminalLink).map((link): TaskLinkRef => ({
    kind: "terminal",
    ...link,
  }));
  const tabs = parseArray(raw.tabUids, (u) => (typeof u === "string" && u ? u : null)).map((tabUid): TaskLinkRef => ({
    kind: "browser",
    tabUid,
  }));
  const defaults = dedupeItems([...outliners, ...agents, ...canvases, ...terminals, ...tabs]);
  const legacyOrder = parseArray(raw.itemOrder, (k) => (typeof k === "string" ? k : null));
  if (legacyOrder.length === 0) return defaults;

  const byKey = new Map(defaults.map((item) => [taskLinkKey(item), item]));
  const ordered: TaskLinkRef[] = [];
  const seen = new Set<string>();
  for (const key of legacyOrder) {
    if (seen.has(key)) continue;
    const item = byKey.get(key);
    if (!item) continue;
    seen.add(key);
    ordered.push(item);
  }
  for (const item of defaults) {
    const key = taskLinkKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(item);
  }
  return ordered;
}

function parseClosedLink(raw: unknown): TaskClosedLink | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") return null;
  const closedAt = typeof raw.closedAt === "number" ? raw.closedAt : 0;
  if (raw.kind === "agent") {
    if (typeof raw.environmentId !== "string" || typeof raw.threadId !== "string") return null;
    if (!raw.environmentId || !raw.threadId) return null;
    return {
      kind: "agent",
      environmentId: raw.environmentId,
      threadId: raw.threadId,
      title: typeof raw.title === "string" ? raw.title : raw.threadId,
      closedAt,
    };
  }
  if (raw.kind === "outliner") {
    if (typeof raw.threadId !== "string" || !raw.threadId) return null;
    return {
      kind: "outliner",
      threadId: raw.threadId,
      title: typeof raw.title === "string" ? raw.title : raw.threadId,
      closedAt,
    };
  }
  if (raw.kind === "canvas") {
    if (typeof raw.boardId !== "string" || !raw.boardId) return null;
    return {
      kind: "canvas",
      boardId: raw.boardId,
      title: typeof raw.title === "string" ? raw.title : raw.boardId,
      closedAt,
    };
  }
  return null;
}

function parseAgentModelOption(raw: unknown): TaskAgentModelOption | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  if (typeof raw.value !== "string" && typeof raw.value !== "boolean") return null;
  return { id: raw.id, value: raw.value };
}

function parseTaskAgentDefaults(raw: unknown): TaskAgentDefaults | undefined {
  if (!isRecord(raw)) return undefined;
  const environmentId = typeof raw.environmentId === "string" && raw.environmentId ? raw.environmentId : null;
  const projectId = typeof raw.projectId === "string" && raw.projectId ? raw.projectId : null;
  const instanceId = typeof raw.instanceId === "string" && raw.instanceId ? raw.instanceId : null;
  const model = typeof raw.model === "string" && raw.model ? raw.model : null;
  const runtimeMode = typeof raw.runtimeMode === "string" && raw.runtimeMode ? raw.runtimeMode : null;
  if (!environmentId || !projectId || !instanceId || !model || !runtimeMode) return undefined;
  const interactionMode =
    typeof raw.interactionMode === "string" && raw.interactionMode ? raw.interactionMode : undefined;
  const workspaceMode = typeof raw.workspaceMode === "string" && raw.workspaceMode ? raw.workspaceMode : undefined;
  const baseRef = typeof raw.baseRef === "string" && raw.baseRef ? raw.baseRef : undefined;
  const modelOptions = parseArray(raw.modelOptions, parseAgentModelOption);
  return {
    environmentId,
    projectId,
    instanceId,
    model,
    runtimeMode,
    ...(interactionMode ? { interactionMode } : {}),
    ...(modelOptions.length > 0 ? { modelOptions } : {}),
    ...(workspaceMode ? { workspaceMode } : {}),
    ...(baseRef ? { baseRef } : {}),
  };
}

function parseTaskExtras(
  raw: Record<string, unknown>,
): Pick<
  TimelineTask,
  | "closedLinks"
  | "itemMru"
  | "lastOutlinerThreadId"
  | "layout"
  | "splitGroups"
  | "private"
  | "privateLabel"
  | "browserSession"
  | "agentDefaults"
> {
  const closedLinks = parseArray(raw.closedLinks, parseClosedLink);
  const itemMru = parseArray(raw.itemMru, (k) => (typeof k === "string" ? k : null));
  const lastOutlinerThreadId =
    typeof raw.lastOutlinerThreadId === "string" && raw.lastOutlinerThreadId ? raw.lastOutlinerThreadId : undefined;
  const layout = parseWorkspaceLayout(raw.layout);
  const splitGroups = parseArray(raw.splitGroups, (g) => parseWorkspaceLayout(g) ?? null);
  const isPrivate = raw.private === true ? true : undefined;
  const privateLabel = typeof raw.privateLabel === "string" && raw.privateLabel ? raw.privateLabel : undefined;
  const browserSession =
    raw.browserSession === "scoped" || raw.browserSession === "shared" ? raw.browserSession : undefined;
  const agentDefaults = parseTaskAgentDefaults(raw.agentDefaults);
  return {
    ...(closedLinks.length > 0 ? { closedLinks } : {}),
    ...(itemMru.length > 0 ? { itemMru } : {}),
    ...(lastOutlinerThreadId ? { lastOutlinerThreadId } : {}),
    ...(layout ? { layout } : {}),
    ...(splitGroups.length > 0 ? { splitGroups } : {}),
    ...(isPrivate ? { private: true } : {}),
    ...(privateLabel ? { privateLabel } : {}),
    ...(browserSession ? { browserSession } : {}),
    ...(agentDefaults ? { agentDefaults } : {}),
  };
}

function parseTask(raw: unknown, index: number): TimelineTask | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  if (!raw.id || !raw.name) return null;
  const items = Array.isArray(raw.items)
    ? dedupeItems(parseArray(raw.items, parseTaskLinkRef))
    : migrateV1TaskItems(raw);
  return {
    id: raw.id,
    name: raw.name,
    color: isTaskColor(raw.color) ? raw.color : nextTaskColor(index),
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
    items,
    closedTabs: parseArray(raw.closedTabs, parseSnapshot),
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

function parseTerminalTitles(raw: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    const trimmedVal = typeof value === "string" ? value.trim() : "";
    if (!trimmedKey || !trimmedVal) continue;
    out[trimmedKey] = trimmedVal;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

export function parseTimelineState(raw: unknown): TimelineState {
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2)) return EMPTY_TIMELINE;
  const tasks = parseArray(raw.tasks, parseTask);
  const taskIds = new Set(tasks.map((t) => t.id));
  const sessions = parseArray(raw.sessions, (s) => parseSession(s, taskIds));
  const activeTaskId = typeof raw.activeTaskId === "string" && taskIds.has(raw.activeTaskId) ? raw.activeTaskId : null;
  const taskMru = parseArray(raw.taskMru, (id) => (typeof id === "string" && taskIds.has(id) ? id : null));
  const taskOrder = parseArray(raw.taskOrder, (id) => (typeof id === "string" && taskIds.has(id) ? id : null));
  const unassignedLayout = parseWorkspaceLayout(raw.unassignedLayout);
  const terminalTitles = parseTerminalTitles(raw.terminalTitles);
  return sanitizeTimelineState({
    version: 2,
    tasks,
    sessions,
    activeTaskId,
    ...(taskMru.length > 0 ? { taskMru } : {}),
    ...(taskOrder.length > 0 ? { taskOrder } : {}),
    ...(unassignedLayout ? { unassignedLayout } : {}),
    ...(terminalTitles ? { terminalTitles } : {}),
  });
}

const STATE_STORAGE_KEY = "context-task-timeline:v1";
const UI_STORAGE_KEY = "context-task-timeline:ui";

export type ContextSidebarMode = "timeline" | "all";

export function loadTimelineState(): TimelineState {
  try {
    const raw = localStorage.getItem(STATE_STORAGE_KEY);
    const loaded = raw ? parseTimelineState(JSON.parse(raw) as unknown) : EMPTY_TIMELINE;
    // Never auto-start into a private task on cold boot: pause cleanly into Unassigned while preserving its layout/tabs.
    if (loaded.activeTaskId) {
      const active = loaded.tasks.find((t) => t.id === loaded.activeTaskId);
      if (active?.private === true) {
        const now = Date.now();
        return {
          ...loaded,
          activeTaskId: null,
          sessions: loaded.sessions.map((s) => (s.endAt === null ? { ...s, endAt: Math.max(s.startAt, now) } : s)),
        };
      }
    }
    return loaded;
  } catch {
    return EMPTY_TIMELINE;
  }
}

export function saveTimelineState(state: TimelineState): void {
  try {
    localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

export function loadSidebarMode(): ContextSidebarMode {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY);
    if (!raw) return "timeline";
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed.sidebarMode === "all" ? "all" : "timeline";
  } catch {
    return "timeline";
  }
}

export function saveSidebarMode(sidebarMode: ContextSidebarMode): void {
  try {
    localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ sidebarMode }));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
