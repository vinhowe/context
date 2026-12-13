import type {
  ExternalQuickItem,
  PaletteDestination,
  PaletteDestinationHost,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
} from "@context/agents";
import { classifyBrowserInput } from "$shared/browser-url";
import { isExactNameMatch } from "./privacy";
import type { TimelineStore } from "./store.svelte";
import { resolveDisplayTitle } from "./titles";
import {
  isTaskBrowserScoped,
  isTaskPrivate,
  nextTaskColor,
  taskDisplayLabel,
  taskDotClass,
  taskOutlinerLinks,
  taskTabUids,
  type OutlinerThreadOption,
  type TimelineTask,
} from "./types";

type LockedTarget =
  | { readonly kind: "active" }
  | { readonly kind: "unassigned" }
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "outliner"; readonly thread: OutlinerThreadOption }
  | { readonly kind: "new-task"; readonly name: string };

export interface TimelinePaletteDeps {
  readonly timeline: TimelineStore;
  readonly getOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getHiddenOutlinerThreads?: () => readonly OutlinerThreadOption[];
  readonly onCreateTask: (name: string) => TimelineTask | null;
  readonly onSwitchTask: (taskId: string) => void;
  readonly onPromoteOutlinerTask: (thread: OutlinerThreadOption) => void;
  readonly onOpenOutlinerNote: (threadId: string, split?: boolean) => void;
  readonly onOpenRawTab: (url?: string) => void;
  readonly onOpenUnassignedTab: (url?: string) => void;
  readonly onToggleTaskBrowserSession?: (taskId: string) => void;
  readonly onClearTaskBrowserData?: (taskId: string) => Promise<boolean>;
}

export interface TimelinePaletteBridge {
  readonly provider: SurfacePaletteProvider;
  readonly destinationHost: PaletteDestinationHost;
  readonly openTabForCurrentDestination: (url?: string) => void;
  readonly getDestinationLabel: () => string | null;
}

function hostNameFromUrl(url: string): string {
  try {
    const host = new URL(url).host.replace(/^www\./i, "");
    return host.length > 0 ? host : url;
  } catch {
    const first = url.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
    return first.length > 0 ? first : url;
  }
}

function resolveDestinationPill(timeline: TimelineStore, target: LockedTarget): PaletteDestination | null {
  if (target.kind === "unassigned") return null;
  if (target.kind === "active") {
    const active = timeline.activeTask;
    return active ? { label: active.name, dotClass: taskDotClass(active.color), isCustom: false } : null;
  }
  if (target.kind === "task") {
    const task = timeline.state.tasks.find((t) => t.id === target.taskId);
    return task ? { label: task.name, dotClass: taskDotClass(task.color), isCustom: true } : null;
  }
  if (target.kind === "outliner") {
    const color = nextTaskColor(timeline.state.tasks.length);
    return { label: target.thread.title, dotClass: taskDotClass(color), isCustom: true };
  }
  const color = nextTaskColor(timeline.state.tasks.length);
  return { label: target.name, dotClass: taskDotClass(color), isCustom: true };
}

function openUrlInTarget(deps: TimelinePaletteDeps, target: LockedTarget, url: string | undefined): void {
  const { timeline } = deps;
  if (target.kind === "unassigned") {
    deps.onOpenUnassignedTab(url);
    return;
  }
  if (target.kind === "task") {
    deps.onSwitchTask(target.taskId);
    if (url) timeline.expectOpenUrlForTask(target.taskId, url);
    deps.onOpenRawTab(url);
    return;
  }
  if (target.kind === "outliner") {
    deps.onPromoteOutlinerTask(target.thread);
    const taskId = timeline.state.activeTaskId;
    if (taskId && url) timeline.expectOpenUrlForTask(taskId, url);
    deps.onOpenRawTab(url);
    return;
  }
  if (target.kind === "new-task") {
    const created = deps.onCreateTask(target.name);
    if (created && url) timeline.expectOpenUrlForTask(created.id, url);
    deps.onOpenRawTab(url);
    return;
  }
  deps.onOpenRawTab(url);
}

function buildTaskItems(deps: TimelinePaletteDeps, lock: (target: LockedTarget) => void): SurfacePaletteItem[] {
  const { timeline } = deps;
  const outlinerTitles = new Map(deps.getOutlinerThreads().map((o) => [o.id, o.title]));
  return timeline.tasksMru.map((task) => {
    const isCurrent = task.id === timeline.state.activeTaskId;
    const isPrivate = isTaskPrivate(task);
    const hiddenPrivate = isPrivate && !isCurrent;
    const displayName = taskDisplayLabel(task, isCurrent);
    if (hiddenPrivate) {
      return {
        kind: "surface_item",
        key: `timeline:task:${task.id}`,
        title: displayName,
        subtitle: "Task workspace",
        badge: "Task",
        shortcut: "→ pill",
        icon: "task",
        dotClass: "border-[1.5px] border-muted-foreground/70 bg-transparent",
        isCurrent: false,
        keywords: `task workspace ${displayName}`,
        onLockDestination: () => lock({ kind: "task", taskId: task.id }),
        run: () => deps.onSwitchTask(task.id),
      };
    }
    const noteNames = taskOutlinerLinks(task).map((o) =>
      resolveDisplayTitle(outlinerTitles.get(o.threadId), o.title, "Note"),
    );
    const parts: string[] = [];
    const tabCount = taskTabUids(task).length;
    if (tabCount > 0) parts.push(`${tabCount} tabs`);
    if (noteNames[0]) parts.push(noteNames[0]);
    return {
      kind: "surface_item",
      key: `timeline:task:${task.id}`,
      title: displayName,
      subtitle: parts.length > 0 ? parts.join(", ") : "Task workspace",
      badge: "Task",
      shortcut: "→ pill",
      icon: "task",
      dotClass: isPrivate ? "border-[1.5px] border-foreground bg-transparent" : taskDotClass(task.color),
      isCurrent,
      keywords: `task workspace ${displayName} ${noteNames.join(" ")}`,
      onLockDestination: () => lock({ kind: "task", taskId: task.id }),
      run: () => deps.onSwitchTask(task.id),
    };
  });
}

function buildTaskSessionCommands(deps: TimelinePaletteDeps): SurfacePaletteCommand[] {
  const active = deps.timeline.activeTask;
  if (!active || !deps.onToggleTaskBrowserSession) return [];
  const scoped = isTaskBrowserScoped(active);
  const commands: SurfacePaletteCommand[] = [
    {
      kind: "command",
      key: `timeline:session-scope:${active.id}`,
      title: "Isolated browser session",
      subtitle: `${active.name}, separate cookies and logins`,
      surface: "Browser",
      category: "Browser",
      keywords: "isolated scoped browser session cookies logins partition private",
      check: { kind: "checkbox", checked: scoped },
      run: () => deps.onToggleTaskBrowserSession?.(active.id),
    },
  ];
  if (scoped && deps.onClearTaskBrowserData) {
    commands.push({
      kind: "command",
      key: `timeline:session-clear:${active.id}`,
      title: `Clear ${active.name} session data`,
      subtitle: "Wipes cookies and site storage for this task",
      surface: "Browser",
      category: "Browser",
      keywords: "clear cookies storage reset browser session data",
      run: () => void deps.onClearTaskBrowserData?.(active.id),
    });
  }
  return commands;
}

function buildExactPrivateQueryItems(
  deps: TimelinePaletteDeps,
  rawQuery: string,
  lock: (target: LockedTarget) => void,
): SurfacePaletteItem[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const out: SurfacePaletteItem[] = [];
  for (const task of deps.timeline.state.tasks) {
    if (!isTaskPrivate(task) || task.id === deps.timeline.state.activeTaskId) continue;
    if (!isExactNameMatch(trimmed, task.name)) continue;
    out.push({
      kind: "surface_item",
      key: `timeline:exact-task:${task.id}`,
      title: task.name,
      subtitle: "Task workspace",
      badge: "Task",
      shortcut: "→ pill",
      icon: "task",
      dotClass: "border-[1.5px] border-foreground bg-transparent",
      priority: "pin-top",
      onLockDestination: () => lock({ kind: "task", taskId: task.id }),
      run: () => deps.onSwitchTask(task.id),
    });
  }
  const linkedOutlinerIds = new Set(
    deps.timeline.state.tasks.flatMap((t) => taskOutlinerLinks(t).map((o) => o.threadId)),
  );
  for (const thread of deps.getHiddenOutlinerThreads?.() ?? []) {
    if (linkedOutlinerIds.has(thread.id) || !isExactNameMatch(trimmed, thread.title)) continue;
    out.push({
      kind: "surface_item",
      key: `timeline:node:${thread.id}`,
      title: thread.title,
      subtitle: "Outliner thread (⌘↵ start task)",
      badge: "Thread",
      shortcut: "→ pill",
      icon: "thread",
      priority: "pin-top",
      onLockDestination: () => lock({ kind: "outliner", thread }),
      onSplit: () => deps.onOpenOutlinerNote(thread.id, true),
      run: () => deps.onOpenOutlinerNote(thread.id),
    });
  }
  return out;
}

function buildNamedNodeItems(deps: TimelinePaletteDeps, lock: (target: LockedTarget) => void): SurfacePaletteItem[] {
  const linkedOutlinerIds = deps.timeline.state.tasks.flatMap((t) => taskOutlinerLinks(t).map((o) => o.threadId));
  const out: SurfacePaletteItem[] = [];
  for (const thread of deps.getOutlinerThreads()) {
    if (linkedOutlinerIds.includes(thread.id)) continue;
    out.push({
      kind: "surface_item",
      key: `timeline:node:${thread.id}`,
      title: thread.title,
      subtitle: "Outliner thread (⌘↵ start task)",
      badge: "Thread",
      shortcut: "→ pill",
      icon: "thread",
      keywords: `outliner thread node ${thread.title}`,
      onLockDestination: () => lock({ kind: "outliner", thread }),
      onSplit: () => deps.onOpenOutlinerNote(thread.id, true),
      run: () => deps.onOpenOutlinerNote(thread.id),
    });
  }
  return out;
}

function buildNewTaskQueryItem(
  deps: TimelinePaletteDeps,
  rawQuery: string,
  lock: (target: LockedTarget) => void,
): SurfacePaletteItem[] {
  const trimmed = rawQuery.trim();
  if (!trimmed || trimmed.length < 2) return [];
  if (classifyBrowserInput(trimmed).kind === "url") return [];
  const lower = trimmed.toLowerCase();
  if (deps.timeline.state.tasks.some((t) => t.name.toLowerCase() === lower)) return [];
  return [
    {
      kind: "surface_item",
      key: `timeline:new-task:${lower}`,
      title: `New task "${trimmed}"`,
      subtitle: "Start task session (→ lock as pill)",
      badge: "Task",
      shortcut: "→ pill",
      icon: "plus",
      priority: "fallback",
      onLockDestination: () => lock({ kind: "new-task", name: trimmed }),
      run: () => {
        deps.onCreateTask(trimmed);
      },
    },
  ];
}

function handleAltEnterAction(
  deps: TimelinePaletteDeps,
  query: string,
  kind: "unassigned" | "new-task",
  selectedItem: ExternalQuickItem | null,
): boolean {
  if (kind === "new-task" && selectedItem?.kind === "surface_item" && selectedItem.key.startsWith("timeline:node:")) {
    const id = selectedItem.key.slice("timeline:node:".length);
    const node =
      deps.getOutlinerThreads().find((t) => t.id === id) ?? deps.getHiddenOutlinerThreads?.().find((t) => t.id === id);
    if (!node) return false;
    deps.onPromoteOutlinerTask(node);
    return true;
  }
  const classified = classifyBrowserInput(query);
  if (classified.kind !== "url") return false;
  if (kind === "unassigned") {
    openUrlInTarget(deps, { kind: "unassigned" }, classified.url);
    return true;
  }
  openUrlInTarget(deps, { kind: "new-task", name: hostNameFromUrl(classified.url) }, classified.url);
  return true;
}

/**
 * Unified Cmd+T bridge for tasks, deduplicated named Outliner nodes, and the trailing task
 * destination pill (`1-Backspace` clear, `→`/`Ctrl+L` lock, `Shift+Enter`/`Cmd+Enter` overrides).
 */
export function createTimelinePaletteBridge(deps: TimelinePaletteDeps): TimelinePaletteBridge {
  let target = $state<LockedTarget>({ kind: "active" });

  const lock = (next: LockedTarget): void => {
    target = next;
  };

  const destinationHost: PaletteDestinationHost = {
    getCurrent: () => resolveDestinationPill(deps.timeline, target),
    clear: () => {
      target = { kind: "unassigned" };
    },
    restore: () => {
      target = { kind: "active" };
    },
    reset: () => {
      target = { kind: "active" };
    },
    onAltEnter: (query, kind, selectedItem) => handleAltEnterAction(deps, query, kind, selectedItem),
  };

  const provider: SurfacePaletteProvider = {
    id: "timeline",
    label: "Tasks",
    isActive: () => false,
    getCommands: () => buildTaskSessionCommands(deps),
    getItems: () => [...buildTaskItems(deps, lock), ...buildNamedNodeItems(deps, lock)],
    getQueryItems: (query) => [
      ...buildExactPrivateQueryItems(deps, query, lock),
      ...buildNewTaskQueryItem(deps, query, lock),
    ],
  };

  return {
    provider,
    destinationHost,
    openTabForCurrentDestination: (url) => openUrlInTarget(deps, target, url),
    getDestinationLabel: () => resolveDestinationPill(deps.timeline, target)?.label ?? null,
  };
}
