// Flat-projected 3-level sidebar outline tree (Task -> Item / Split view -> Split member / Closed item)
// and vim key-sequence bindings built on the shared `@context/ui/keys` engine.
import { EMPTY, keyToken, parseKeys, step, type KeySequenceBinding, type Pending } from "@context/ui/keys";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { buildTaskSidebarEntries, closedItemKey, listTaskClosedItems, type TaskSidebarItem } from "./task-items";
import type { TaskCardEntry, TaskClosedItem } from "./types";
import { tabWorkspaceKey } from "./workspace";

export type SidebarTreeRow =
  | {
      readonly kind: "task";
      readonly id: string;
      readonly depth: 0;
      readonly taskId: string;
      readonly entry: TaskCardEntry;
      readonly expanded: boolean;
      readonly itemCount: number;
      readonly hasChildren: boolean;
    }
  | {
      readonly kind: "split";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly taskId: string;
      readonly groupKey: string;
      readonly label?: string;
      readonly items: readonly TaskSidebarItem[];
      readonly expanded: boolean;
    }
  | {
      readonly kind: "item";
      readonly id: string;
      readonly depth: 1 | 2;
      readonly parentId: string;
      readonly taskId: string;
      readonly groupKey: string | null;
      readonly item: TaskSidebarItem;
    }
  | {
      readonly kind: "closed-toggle";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly taskId: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "closed-item";
      readonly id: string;
      readonly depth: 2;
      readonly parentId: string;
      readonly taskId: string;
      readonly item: TaskClosedItem;
    }
  | {
      readonly kind: "unassigned-header";
      readonly id: "unassigned";
      readonly depth: 0;
      readonly count: number;
      readonly expanded: boolean;
      readonly active: boolean;
    }
  | {
      readonly kind: "unassigned-tab";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: "unassigned";
      readonly tab: BrowserTabSummary;
      readonly key: string;
    };

export const taskRowId = (taskId: string): string => `task:${taskId}`;
export const splitRowId = (taskId: string, groupKey: string): string => `split:${taskId}:${groupKey}`;
export const itemRowId = (taskId: string, surfaceKey: string): string => `item:${taskId}:${surfaceKey}`;
export const closedToggleRowId = (taskId: string): string => `closed-toggle:${taskId}`;
export const closedItemRowId = (taskId: string, item: TaskClosedItem): string =>
  `closed-item:${taskId}:${closedItemKey(item)}`;
export const unassignedTabRowId = (tabUid: string): string => `unassigned:${tabWorkspaceKey(tabUid)}`;

export interface SidebarTreeProjectionInput {
  readonly taskCards: readonly TaskCardEntry[];
  readonly liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
  readonly liveTitlesByKey: ReadonlyMap<string, string>;
  readonly unassigned: readonly BrowserTabSummary[];
  readonly unassignedActive: boolean;
  readonly unassignedOpen: boolean;
  readonly collapsedTasks: ReadonlySet<string>;
  readonly collapsedSplits: ReadonlySet<string>;
  readonly expandedClosed: ReadonlySet<string>;
}

/** Project visible sidebar rows in screen order so vim cursor & rendering share one source of truth. */
export function buildSidebarTreeRows(input: SidebarTreeProjectionInput): readonly SidebarTreeRow[] {
  const rows: SidebarTreeRow[] = [];
  for (const entry of input.taskCards) {
    const task = entry.task;
    const tId = taskRowId(task.id);
    const expanded = !input.collapsedTasks.has(task.id);
    const sidebarEntries = buildTaskSidebarEntries(task, input.liveTabsByUid, input.liveTitlesByKey);
    const closedItems = listTaskClosedItems(task);
    const itemCount = sidebarEntries.reduce((n, e) => n + (e.kind === "single" ? 1 : e.items.length), 0);
    const hasChildren = itemCount > 0 || closedItems.length > 0;
    rows.push({ kind: "task", id: tId, depth: 0, taskId: task.id, entry, expanded, itemCount, hasChildren });
    if (!expanded) continue;

    for (const se of sidebarEntries) {
      if (se.kind === "single") {
        rows.push({
          kind: "item",
          id: itemRowId(task.id, se.item.key),
          depth: 1,
          parentId: tId,
          taskId: task.id,
          groupKey: null,
          item: se.item,
        });
      } else {
        const sId = splitRowId(task.id, se.groupKey);
        const splitExpanded = !input.collapsedSplits.has(sId);
        rows.push({
          kind: "split",
          id: sId,
          depth: 1,
          parentId: tId,
          taskId: task.id,
          groupKey: se.groupKey,
          ...(se.label ? { label: se.label } : {}),
          items: se.items,
          expanded: splitExpanded,
        });
        if (splitExpanded) {
          for (const member of se.items) {
            rows.push({
              kind: "item",
              id: itemRowId(task.id, member.key),
              depth: 2,
              parentId: sId,
              taskId: task.id,
              groupKey: se.groupKey,
              item: member,
            });
          }
        }
      }
    }

    if (closedItems.length > 0) {
      const cId = closedToggleRowId(task.id);
      const closedExpanded = input.expandedClosed.has(task.id);
      rows.push({
        kind: "closed-toggle",
        id: cId,
        depth: 1,
        parentId: tId,
        taskId: task.id,
        count: closedItems.length,
        expanded: closedExpanded,
      });
      if (closedExpanded) {
        for (const closed of closedItems) {
          rows.push({
            kind: "closed-item",
            id: closedItemRowId(task.id, closed),
            depth: 2,
            parentId: cId,
            taskId: task.id,
            item: closed,
          });
        }
      }
    }
  }

  if (input.unassigned.length > 0) {
    rows.push({
      kind: "unassigned-header",
      id: "unassigned",
      depth: 0,
      count: input.unassigned.length,
      expanded: input.unassignedOpen,
      active: input.unassignedActive,
    });
    if (input.unassignedOpen) {
      for (const tab of input.unassigned) {
        const key = tabWorkspaceKey(tab.uid);
        rows.push({
          kind: "unassigned-tab",
          id: unassignedTabRowId(tab.uid),
          depth: 1,
          parentId: "unassigned",
          tab,
          key,
        });
      }
    }
  }

  return rows;
}

/** Pick the best initial cursor row id when entering the sidebar (active stage item -> active task -> first row). */
export function defaultCursorRowId(
  rows: readonly SidebarTreeRow[],
  activeTaskId: string | null,
  focusedSurfaceKey: string | null,
): string | null {
  if (focusedSurfaceKey) {
    if (activeTaskId) {
      const activeItem = rows.find(
        (r) => r.kind === "item" && r.taskId === activeTaskId && r.item.key === focusedSurfaceKey,
      );
      if (activeItem) return activeItem.id;
    } else {
      const unassignedItem = rows.find((r) => r.kind === "unassigned-tab" && r.key === focusedSurfaceKey);
      if (unassignedItem) return unassignedItem.id;
    }
  }
  if (activeTaskId) {
    const task = rows.find((r) => r.kind === "task" && r.taskId === activeTaskId);
    if (task) return task.id;
  }
  return rows[0]?.id ?? null;
}

export interface SidebarVimActions {
  readonly move: (delta: number) => void;
  readonly moveTop: () => void;
  readonly moveBottom: () => void;
  readonly halfPage: (dir: -1 | 1) => void;
  readonly collapseOrParent: () => void;
  readonly expandOrChild: () => void;
  readonly toggleFold: () => void;
  readonly expandAll: () => void;
  readonly collapseAll: () => void;
  readonly open: (split: boolean) => void;
  readonly splitNew: () => void;
  readonly openBelow: () => void;
  readonly openAbove: () => void;
  readonly rename: () => void;
  readonly indent: () => void;
  readonly outdent: () => void;
  readonly reorder: (delta: -1 | 1) => void;
  readonly closeSoft: () => void;
  readonly removeHard: () => void;
  readonly assignTasks: () => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly exitToStage: () => void;
}

interface SidebarBinding extends KeySequenceBinding {
  readonly run: () => void;
}

function makeBindings(actions: SidebarVimActions): readonly SidebarBinding[] {
  const entries: readonly [string, () => void][] = [
    ["j", () => actions.move(1)],
    ["<Down>", () => actions.move(1)],
    ["k", () => actions.move(-1)],
    ["<Up>", () => actions.move(-1)],
    ["gg", actions.moveTop],
    ["G", actions.moveBottom],
    ["<C-d>", () => actions.halfPage(1)],
    ["<C-u>", () => actions.halfPage(-1)],
    ["h", actions.collapseOrParent],
    ["<Left>", actions.collapseOrParent],
    ["zc", actions.collapseOrParent],
    ["l", actions.expandOrChild],
    ["<Right>", actions.expandOrChild],
    ["zo", actions.expandOrChild],
    ["za", actions.toggleFold],
    ["zR", actions.expandAll],
    ["zM", actions.collapseAll],
    ["<CR>", () => actions.open(false)],
    ["<S-CR>", () => actions.open(true)],
    ["s", actions.splitNew],
    ["v", actions.splitNew],
    ["o", actions.openBelow],
    ["O", actions.openAbove],
    ["r", actions.rename],
    ["i", actions.rename],
    ["a", actions.rename],
    ["<Tab>", actions.indent],
    [">>", actions.indent],
    ["<S-Tab>", actions.outdent],
    ["<<", actions.outdent],
    ["J", () => actions.reorder(1)],
    ["K", () => actions.reorder(-1)],
    ["dd", actions.closeSoft],
    ["D", actions.removeHard],
    ["f", actions.assignTasks],
    ["m", actions.assignTasks],
    ["u", actions.undo],
    ["<C-r>", actions.redo],
    ["<Esc>", actions.exitToStage],
    ["L", actions.exitToStage],
  ];
  return entries.map(([seq, run]) => ({ keys: parseKeys(seq), run }));
}

/** Stateful key-sequence runner for the sidebar outline (reuses `@context/ui/keys` `step`). */
export class SidebarVimKeySeq {
  private pending: Pending = EMPTY;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly bindings: readonly SidebarBinding[];

  constructor(
    actions: SidebarVimActions,
    private readonly onPending: (pending: string) => void = () => undefined,
  ) {
    this.bindings = makeBindings(actions);
  }

  feedEvent(e: KeyboardEvent): boolean {
    const tok = keyToken(e);
    if (!tok) return false;
    return this.feedToken(tok);
  }

  feedToken(tok: string): boolean {
    const result = step(this.bindings, this.pending, tok, false);
    this.clearTimer();
    if (result.kind === "run") {
      this.reset();
      result.binding.run();
      return true;
    }
    if (result.kind === "pending") {
      this.pending = result.pending;
      this.onPending(result.pending.keys.join(""));
      const exact = result.exact;
      this.timer = setTimeout(() => {
        this.reset();
        exact?.run();
      }, 900);
      return true;
    }
    const hadPrefix = this.pending.keys.length > 0;
    this.reset();
    return hadPrefix && tok === "<Esc>";
  }

  reset(): void {
    this.clearTimer();
    this.pending = EMPTY;
    this.onPending("");
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
