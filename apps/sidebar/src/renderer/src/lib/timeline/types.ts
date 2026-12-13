export const TASK_COLORS = ["blue", "emerald", "amber", "violet", "rose", "cyan"] as const;
export type TaskColorId = (typeof TASK_COLORS)[number];
export type TaskBrowserSessionMode = "shared" | "scoped";

export interface TaskAgentModelOption {
  readonly id: string;
  readonly value: string | boolean;
}

export interface TaskAgentDefaults {
  readonly environmentId: string;
  readonly projectId: string;
  readonly instanceId: string;
  readonly model: string;
  readonly runtimeMode: string;
  readonly interactionMode?: string;
  readonly modelOptions?: readonly TaskAgentModelOption[];
  readonly workspaceMode?: string;
  readonly baseRef?: string;
}

export interface TaskTabSnapshot {
  readonly uid: string;
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
  readonly closedAt: number;
}

export type TaskClosedLink =
  | {
      readonly kind: "agent";
      readonly environmentId: string;
      readonly threadId: string;
      readonly title: string;
      readonly closedAt: number;
    }
  | { readonly kind: "outliner"; readonly threadId: string; readonly title: string; readonly closedAt: number }
  | { readonly kind: "canvas"; readonly boardId: string; readonly title: string; readonly closedAt: number };

export type TaskClosedItem = ({ readonly kind: "tab" } & TaskTabSnapshot) | TaskClosedLink;

export interface TaskOutlinerLink {
  readonly threadId: string;
  readonly title: string;
}

export interface TaskAgentLink {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

export interface TaskCanvasLink {
  readonly boardId: string;
  readonly title: string;
}

export interface TaskTerminalLink {
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd?: string;
  readonly title: string;
}

export type PaneAxis = "row" | "col";
export type PaneDirection = "left" | "right" | "up" | "down";

export type PaneSurface =
  | { readonly kind: "browser"; readonly tabUid: string }
  | { readonly kind: "agent"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "canvas"; readonly boardId: string }
  | { readonly kind: "outliner"; readonly threadId: string }
  | {
      readonly kind: "terminal";
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    }
  | { readonly kind: "picker" };

export interface LeafPaneNode {
  readonly kind: "leaf";
  readonly id: string;
  readonly surface: PaneSurface;
}

interface SplitPaneNode {
  readonly kind: "split";
  readonly id: string;
  readonly axis: PaneAxis;
  readonly ratio: number;
  readonly first: PaneNode;
  readonly second: PaneNode;
}

export type PaneNode = LeafPaneNode | SplitPaneNode;

export interface WorkspaceLayout {
  readonly root: PaneNode;
  readonly focusedPaneId: string;
  readonly zoomedPaneId: string | null;
  readonly label?: string;
}

export type TaskLinkRef =
  | { readonly kind: "browser"; readonly tabUid: string }
  | { readonly kind: "agent"; readonly environmentId: string; readonly threadId: string; readonly title: string }
  | { readonly kind: "canvas"; readonly boardId: string; readonly title: string }
  | { readonly kind: "outliner"; readonly threadId: string; readonly title: string }
  | {
      readonly kind: "terminal";
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
      readonly title: string;
    };

export interface MoveSurfaceRequest {
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly toTaskId: string | null;
  readonly copy?: boolean;
}

export interface ReorderTaskItemRequest {
  readonly taskId: string;
  readonly dragKey: string;
  readonly targetKey: string;
  readonly position: "before" | "after";
}

export type TaskDropPlacement =
  | { readonly kind: "root"; readonly targetKey: string; readonly position: "before" | "after" }
  | {
      readonly kind: "into-split";
      readonly groupKey: string;
      readonly memberKey?: string;
      readonly position?: "before" | "after";
    };

export interface PlaceTaskItemRequest {
  readonly item: TaskLinkRef;
  readonly dragKey: string;
  readonly fromTaskId: string | null;
  readonly toTaskId: string;
  readonly placement: TaskDropPlacement;
  readonly copy?: boolean;
  readonly dragWholeGroup?: boolean;
}

export type StageDropZone = "left" | "right" | "top" | "bottom" | "center";

export interface StageDropRequest {
  readonly item: TaskLinkRef;
  readonly fromTaskId: string | null;
  readonly paneId: string;
  readonly zone: StageDropZone;
}

export function taskLinkSurface(item: TaskLinkRef): PaneSurface {
  if (item.kind === "browser") return { kind: "browser", tabUid: item.tabUid };
  if (item.kind === "agent") return { kind: "agent", environmentId: item.environmentId, threadId: item.threadId };
  if (item.kind === "canvas") return { kind: "canvas", boardId: item.boardId };
  if (item.kind === "outliner") return { kind: "outliner", threadId: item.threadId };
  return {
    kind: "terminal",
    environmentId: item.environmentId,
    threadId: item.threadId,
    terminalId: item.terminalId,
    ...(item.cwd ? { cwd: item.cwd } : {}),
  };
}

export interface TimelineTask {
  readonly id: string;
  readonly name: string;
  readonly color: TaskColorId;
  readonly createdAt: number;
  readonly tabUids: readonly string[];
  readonly closedTabs: readonly TaskTabSnapshot[];
  readonly closedLinks?: readonly TaskClosedLink[];
  readonly outlinerThreads: readonly TaskOutlinerLink[];
  readonly agentThreads: readonly TaskAgentLink[];
  readonly canvasBoards: readonly TaskCanvasLink[];
  readonly terminals?: readonly TaskTerminalLink[];
  readonly itemMru?: readonly string[];
  readonly itemOrder?: readonly string[];
  readonly lastOutlinerThreadId?: string;
  readonly layout?: WorkspaceLayout;
  readonly splitGroups?: readonly WorkspaceLayout[];
  /** True when explicitly marked private or linked to a private Outliner thread (mirrored for sync cold-boot safety). */
  readonly private?: boolean;
  /** Cached discreet label (`Thread N`) mirrored from Outliner Model so cold boot never flashes the real title. */
  readonly privateLabel?: string;
  /** Per-task Chrome session isolation: private tasks default fail-closed to `"scoped"`. */
  readonly browserSession?: TaskBrowserSessionMode;
  /** Remembered `gn` agent launch defaults (machine, project, model, options, worktree) for this task. */
  readonly agentDefaults?: TaskAgentDefaults;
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
  readonly taskOrder?: readonly string[];
  readonly unassignedLayout?: WorkspaceLayout;
  /** User-assigned custom names for terminals, keyed by `terminalLinkKey(env, thread, terminalId)`. */
  readonly terminalTitles?: Readonly<Record<string, string>>;
}

export interface LiveTabRef {
  readonly uid: string;
  readonly url: string;
  readonly title: string;
  readonly favicon: string;
}

export interface OutlinerThreadOption {
  readonly id: string;
  readonly title: string;
  readonly updatedAtMs?: number;
}

export interface CanvasBoardOption {
  readonly id: string;
  readonly title: string;
  readonly updatedAtMs?: number;
}

export interface TaskCardEntry {
  readonly task: TimelineTask;
  readonly active: boolean;
  readonly durationMs: number;
}

const DOT_CLASSES: Readonly<Record<TaskColorId, string>> = {
  blue: "bg-blue-500",
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  violet: "bg-violet-500",
  rose: "bg-rose-500",
  cyan: "bg-cyan-500",
};

const MUTED_DOT_CLASSES: Readonly<Record<TaskColorId, string>> = {
  blue: "bg-blue-500/45",
  emerald: "bg-emerald-500/45",
  amber: "bg-amber-500/45",
  violet: "bg-violet-500/45",
  rose: "bg-rose-500/45",
  cyan: "bg-cyan-500/45",
};

export function taskDotClass(color: TaskColorId): string {
  return DOT_CLASSES[color];
}

export function taskMutedDotClass(color: TaskColorId): string {
  return MUTED_DOT_CLASSES[color];
}

export function nextTaskColor(count: number): TaskColorId {
  return TASK_COLORS[count % TASK_COLORS.length] ?? "blue";
}

export function agentLinkKey(environmentId: string, threadId: string): string {
  return `${environmentId}/${threadId}`;
}

export function terminalLinkKey(environmentId: string, threadId: string, terminalId: string): string {
  return `${environmentId}/${threadId}/${terminalId}`;
}

export function isTaskPrivate(task: TimelineTask): boolean {
  return task.private === true;
}

/** Whether tabs in `task` use an isolated persistent Chrome partition (`persist:context-task-<id>`).
 *  Private tasks fail closed to scoped unless the user explicitly chooses `"shared"`. */
export function isTaskBrowserScoped(task: TimelineTask): boolean {
  if (task.browserSession === "scoped") return true;
  if (task.browserSession === "shared") return false;
  return task.private === true;
}

/** Discreet label for a task row: real name when public or active, `Thread N` (or fallback) when inactive private. */
export function taskDisplayLabel(task: TimelineTask, active: boolean, fallbackOrdinal = 1): string {
  if (!isTaskPrivate(task) || active) return task.name;
  return task.privateLabel ?? `Task ${String(fallbackOrdinal)}`;
}
