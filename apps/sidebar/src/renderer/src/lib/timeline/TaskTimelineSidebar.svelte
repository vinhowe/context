<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { archiveAgentThread, type AgentTerminalSummary, type AgentThreadSummary } from "@context/agents";
  import { Button, Icon, cn } from "@context/ui";
  import { hasBlockingModal, isForeignTarget } from "@context/ui/keys";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { onMount, tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import type { VimMode } from "../editor";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain, draftPlaceholder } from "../copy";
  import { rowTint } from "../stance";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import type { BrowserStore } from "../browser/browser.svelte";
  import { TaskDragController, UNASSIGNED_DROP_ID } from "./drag.svelte";
  import { isExactNameMatch } from "./privacy";
  import {
    buildSidebarTreeRows,
    defaultCursorRowId,
    itemRowId,
    SidebarVimKeySeq,
    splitRowId,
    taskRowId,
    unassignedTabRowId,
    type SidebarTreeRow,
  } from "./sidebar-tree";
  import { sidebarItemLinkRef, sidebarItemSurface, type TaskSidebarItem } from "./task-items";
  import RowHoverActions from "./RowHoverActions.svelte";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TaskLinkPicker from "./TaskLinkPicker.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import TimelineTaskCard from "./TimelineTaskCard.svelte";
  import { buildLiveTitleMap, isSurfaceRenamable } from "./titles";
  import { tabWorkspaceKey } from "./workspace";
  import type { TimelineStore } from "./store.svelte";
  import type { TerminalLaunchTarget } from "./terminal-actions";
  import {
    isTaskPrivate,
    type CanvasBoardOption,
    type MoveSurfaceRequest,
    type OutlinerThreadOption,
    type PaneSurface,
    type ReorderTaskItemRequest,
    type TaskAgentLink,
    type TaskCanvasLink,
    type TaskClosedItem,
    type TaskClosedLink,
    type TaskOutlinerLink,
    type TaskTabSnapshot,
    type TaskTerminalLink,
    type TimelineTask,
  } from "./types";

  const {
    timeline,
    browserStore,
    extensionsActive,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    outlinerThreads,
    hiddenOutlinerThreads = [],
    agentThreads,
    canvasBoards,
    terminals = [],
    pickerLiveTabs,
    pickerAgentThreads,
    pickerCanvasBoards,
    pickerTerminals,
    focusSeq = 0,
    onToggleTaskBrowserSession,
    onSelectTab,
    onNewTab,
    onReopenClosedTab,
    onRestoreClosedLink,
    onCloseTab,
    onOpenExtensions,
    onOpenOutlinerThread,
    onCreateOutlinerThread,
    onCreateCanvasBoard,
    onCreateTerminal,
    onOpenAgentThread,
    onOpenCanvasBoard,
    onOpenTerminal,
    onSplitSurface,
    onCreateTask,
    onSwitchTask,
    onPauseTask,
    onDeleteTask,
    onMoveSurface,
    onUnsplitGroup,
    onFocusSplitGroup,
    onPromoteOutlinerTask,
    onRenameSurface,
    onPruneSlots,
    onExitToStage,
  }: {
    timeline: TimelineStore;
    browserStore: BrowserStore;
    extensionsActive: boolean;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    outlinerThreads: readonly OutlinerThreadOption[];
    hiddenOutlinerThreads?: readonly OutlinerThreadOption[];
    agentThreads: readonly AgentThreadSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    terminals?: readonly AgentTerminalSummary[];
    pickerLiveTabs?: readonly BrowserTabSummary[];
    pickerAgentThreads?: readonly AgentThreadSummary[];
    pickerCanvasBoards?: readonly CanvasBoardOption[];
    pickerTerminals?: readonly AgentTerminalSummary[];
    focusSeq?: number;
    onToggleTaskBrowserSession?: (taskId: string) => void;
    onSelectTab: (uid: string, split?: boolean, workspaceId?: string | null) => void;
    onNewTab: (url?: string) => void;
    onReopenClosedTab: (taskId: string, snap: TaskTabSnapshot, split?: boolean) => void;
    onRestoreClosedLink: (taskId: string, item: TaskClosedLink, split?: boolean) => void;
    onCloseTab: (uid: string) => void;
    onOpenExtensions: () => void;
    onOpenOutlinerThread: (threadId: string, split?: boolean, workspaceId?: string | null) => void;
    onCreateOutlinerThread: (taskId: string, name: string) => Promise<void>;
    onCreateCanvasBoard: (taskId: string, title: string) => Promise<void>;
    onCreateTerminal: (taskId: string, target?: TerminalLaunchTarget) => Promise<void>;
    onOpenAgentThread: (environmentId: string, threadId: string, split?: boolean, workspaceId?: string | null) => void;
    onOpenCanvasBoard: (boardId: string, split?: boolean, workspaceId?: string | null) => void;
    onOpenTerminal: (
      ref: {
        readonly environmentId: string;
        readonly threadId: string;
        readonly terminalId: string;
        readonly cwd?: string;
      },
      split?: boolean,
      workspaceId?: string | null,
    ) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onCreateTask: (name: string) => TimelineTask | null;
    onSwitchTask: (taskId: string) => void;
    onPauseTask: () => void;
    onDeleteTask: (taskId: string) => void;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
    onUnsplitGroup: (taskId: string, memberKey: string) => void;
    onFocusSplitGroup: (taskId: string, groupKey: string) => void;
    onPromoteOutlinerTask: (thread: OutlinerThreadOption) => void;
    onRenameSurface: (surface: PaneSurface, title: string) => Promise<void>;
    onPruneSlots: () => void;
    onExitToStage: () => void;
  } = $props();

  const drag = new TaskDragController();
  let treeEl = $state<HTMLDivElement | null>(null);
  let sidebarFocused = $state(false);
  let cursorRowId = $state<string | null>(null);
  let pendingKey = $state("");
  let editVimMode = $state<VimMode | null>(null);
  let lastFocusSeq = 0;

  let newTaskName = $state("");
  let linkPickerTarget = $state<{
    readonly taskId: string;
    readonly tab: "tabs" | "outliner" | "agents" | "canvas" | "terminals";
  } | null>(null);
  let assignTabTarget = $state<BrowserTabSummary | null>(null);
  let editingTarget = $state<
    | {
        readonly kind: "task";
        readonly rowId: string;
        readonly taskId: string;
        readonly doc: string;
        readonly insert: "start" | "end" | false;
      }
    | {
        readonly kind: "split";
        readonly rowId: string;
        readonly taskId: string;
        readonly groupKey: string;
        readonly doc: string;
        readonly insert: "start" | "end" | false;
      }
    | {
        readonly kind: "surface";
        readonly rowId: string;
        readonly surface: PaneSurface;
        readonly doc: string;
        readonly insert: "start" | "end" | false;
      }
    | null
  >(null);
  let inlineNewTask = $state<{ readonly anchorTaskId: string; readonly position: "before" | "after" } | null>(null);
  let unassignedOpen = $state(true);

  const collapsedTasks = new SvelteSet<string>();
  const collapsedSplits = new SvelteSet<string>();
  const expandedClosed = new SvelteSet<string>();

  onMount(() => {
    const onWindowBlur = (): void => {
      sidebarFocused = false;
      vimSeq.reset();
    };
    const onWindowFocus = (): void => {
      if (treeEl?.contains(document.activeElement)) sidebarFocused = true;
    };
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      drag.destroy();
    };
  });

  const liveTabs = $derived(browserStore.snapshot.tabs);
  const liveTabsByUid = $derived(new Map(liveTabs.map((t) => [t.uid, t])));
  const agentByKey = $derived(new Map(agentThreads.map((t) => [t.key, t])));
  const liveTitlesByKey = $derived(buildLiveTitleMap({ agentThreads, outlinerThreads, canvasBoards, terminals }));
  const unassigned = $derived(timeline.unassignedTabs(liveTabs));
  const unassignedActive = $derived(timeline.state.activeTaskId === null);
  const extCount = $derived(browserStore.snapshot.extensions.length);
  const linkPickerTask = $derived<TimelineTask | null>(
    linkPickerTarget ? (timeline.state.tasks.find((t) => t.id === linkPickerTarget?.taskId) ?? null) : null,
  );
  const taskQuery = $derived(newTaskName.trim().toLowerCase());
  const matchingOutlinerNodes = $derived.by(() => {
    if (!taskQuery) return [];
    const exactHidden = hiddenOutlinerThreads.filter((t) => isExactNameMatch(newTaskName, t.title));
    const visibleMatches = outlinerThreads.filter((t) => t.title.toLowerCase().includes(taskQuery));
    return [...exactHidden, ...visibleMatches].slice(0, 4);
  });

  const treeRows = $derived(
    buildSidebarTreeRows({
      taskCards: timeline.taskCards,
      liveTabsByUid,
      liveTitlesByKey,
      unassigned,
      unassignedActive,
      unassignedOpen,
      collapsedTasks,
      collapsedSplits,
      expandedClosed,
    }),
  );

  const cursorIndex = $derived.by(() => {
    if (treeRows.length === 0) return -1;
    if (cursorRowId) {
      const idx = treeRows.findIndex((r) => r.id === cursorRowId);
      if (idx >= 0) return idx;
    }
    const fallback = defaultCursorRowId(treeRows, timeline.state.activeTaskId, focusedSurfaceKey);
    return fallback ? treeRows.findIndex((r) => r.id === fallback) : 0;
  });
  const cursorRow = $derived<SidebarTreeRow | null>(cursorIndex >= 0 ? (treeRows[cursorIndex] ?? null) : null);

  function focusTree(): void {
    treeEl?.focus();
  }

  function revealRow(rowId: string | null): void {
    if (!rowId || !treeEl) return;
    const target = treeEl.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(rowId)}"]`);
    target?.scrollIntoView({ block: "nearest" });
  }

  function setCursor(rowId: string | null): void {
    cursorRowId = rowId;
    void tick().then(() => revealRow(rowId));
  }

  // invariant-ignore: no-unreasoned-effect -- focuses the sidebar vim tree when host focus shortcuts fire
  $effect(() => {
    if (focusSeq === lastFocusSeq) return;
    lastFocusSeq = focusSeq;
    const initial = defaultCursorRowId(treeRows, timeline.state.activeTaskId, focusedSurfaceKey);
    cursorRowId = initial;
    void tick().then(() => {
      treeEl?.focus();
      revealRow(initial);
    });
  });

  function toggleTaskExpand(taskId: string): void {
    const task = timeline.state.tasks.find((t) => t.id === taskId);
    if (task && isTaskPrivate(task) && timeline.state.activeTaskId !== taskId) {
      collapsedTasks.delete(taskId);
      onSwitchTask(taskId);
      return;
    }
    if (collapsedTasks.has(taskId)) collapsedTasks.delete(taskId);
    else collapsedTasks.add(taskId);
  }

  function toggleSplitExpand(splitId: string): void {
    if (collapsedSplits.has(splitId)) collapsedSplits.delete(splitId);
    else collapsedSplits.add(splitId);
  }

  function toggleClosedExpand(taskId: string): void {
    if (expandedClosed.has(taskId)) expandedClosed.delete(taskId);
    else expandedClosed.add(taskId);
  }

  function handleCreateTask(event: SubmitEvent): void {
    event.preventDefault();
    const exactNode =
      outlinerThreads.find((t) => t.title.trim().toLowerCase() === taskQuery) ??
      hiddenOutlinerThreads.find((t) => t.title.trim().toLowerCase() === taskQuery);
    if (exactNode) {
      onPromoteOutlinerTask(exactNode);
      newTaskName = "";
      return;
    }
    const created = onCreateTask(newTaskName);
    if (created) newTaskName = "";
  }

  function handleNewTabInTask(taskId: string): void {
    if (timeline.state.activeTaskId !== taskId) onSwitchTask(taskId);
    onNewTab();
  }

  function closeItemSoft(taskId: string, item: TaskSidebarItem): void {
    if (item.kind === "tab") {
      const owners = timeline.tasksForTab(item.tab.uid);
      if (owners.length > 1) {
        timeline.closeSharedTabInTask(taskId, item.tab);
        onPruneSlots();
      } else {
        onCloseTab(item.tab.uid);
      }
      return;
    }
    if (item.kind === "terminal") {
      timeline.toggleTerminal(taskId, item.link);
      onPruneSlots();
      return;
    }
    timeline.closeTaskLink(
      taskId,
      item.kind === "agent"
        ? { kind: "agent", ...item.link }
        : item.kind === "canvas"
          ? { kind: "canvas", ...item.link }
          : { kind: "outliner", ...item.link },
    );
    onPruneSlots();
  }

  function removeItemHard(taskId: string, item: TaskSidebarItem): void {
    const ref = sidebarItemLinkRef(item);
    if (item.kind === "tab") {
      timeline.removeTaskItemHard(taskId, ref, true, item.tab.url);
      onCloseTab(item.tab.uid);
      onPruneSlots();
      return;
    }
    timeline.removeTaskItemHard(taskId, ref, true);
    if (item.kind === "agent") {
      void archiveAgentThread(item.link.environmentId, item.link.threadId).catch(() => undefined);
    }
    onPruneSlots();
  }

  function handleRestoreClosedItem(taskId: string, item: TaskClosedItem, split: boolean): void {
    if (item.kind === "tab") onReopenClosedTab(taskId, item, split);
    else onRestoreClosedLink(taskId, item, split);
  }

  function handleDismissClosedItem(taskId: string, item: TaskClosedItem, archiveIfAgent = false): void {
    timeline.dismissClosedItem(taskId, item);
    if (archiveIfAgent && item.kind === "agent") {
      void archiveAgentThread(item.environmentId, item.threadId).catch(() => undefined);
    }
  }

  function commitEdit(text: string): void {
    const target = editingTarget;
    if (!target) return;
    editingTarget = null;
    editVimMode = null;
    if (target.kind === "task") {
      if (text.trim()) timeline.renameTask(target.taskId, text);
    } else if (target.kind === "split") {
      timeline.renameSplitGroup(target.taskId, target.groupKey, text);
    } else if (text.trim()) {
      void onRenameSurface(target.surface, text);
    }
    void tick().then(focusTree);
  }

  function cancelEdit(): void {
    editingTarget = null;
    editVimMode = null;
    void tick().then(focusTree);
  }

  function commitInlineNewTask(text: string): void {
    const spec = inlineNewTask;
    const name = text.trim();
    inlineNewTask = null;
    editVimMode = null;
    if (spec && name) {
      const created = timeline.createTaskRelative(spec.anchorTaskId, name, spec.position);
      if (created) {
        onPruneSlots();
        setCursor(taskRowId(created.id));
      }
    }
    void tick().then(focusTree);
  }

  function cancelInlineNewTask(): void {
    inlineNewTask = null;
    editVimMode = null;
    void tick().then(focusTree);
  }

  function openSidebarItemRow(taskId: string, item: TaskSidebarItem, split: boolean): void {
    if (item.kind === "tab") onSelectTab(item.tab.uid, split, taskId);
    else if (item.kind === "agent") onOpenAgentThread(item.link.environmentId, item.link.threadId, split, taskId);
    else if (item.kind === "canvas") onOpenCanvasBoard(item.link.boardId, split, taskId);
    else if (item.kind === "terminal") {
      onOpenTerminal(
        {
          environmentId: item.link.environmentId,
          threadId: item.link.threadId,
          terminalId: item.link.terminalId,
          ...(item.link.cwd ? { cwd: item.link.cwd } : {}),
        },
        split,
        taskId,
      );
    } else onOpenOutlinerThread(item.link.threadId, split, taskId);
  }

  function exitSidebarToStage(): void {
    vimSeq.reset();
    treeEl?.blur();
    sidebarFocused = false;
    onExitToStage();
  }

  function neighborCursorAfterRemove(idx: number): void {
    void tick().then(() => {
      const next = treeRows[Math.min(idx, treeRows.length - 1)] ?? null;
      if (next) setCursor(next.id);
    });
  }

  const vimSeq = new SidebarVimKeySeq(
    {
      move: (delta) => {
        if (treeRows.length === 0) return;
        const base = cursorIndex < 0 ? 0 : cursorIndex;
        const nextIdx = Math.max(0, Math.min(treeRows.length - 1, base + delta));
        const target = treeRows[nextIdx];
        if (target) setCursor(target.id);
      },
      moveTop: () => {
        const first = treeRows[0];
        if (first) setCursor(first.id);
      },
      moveBottom: () => {
        const last = treeRows.at(-1);
        if (last) setCursor(last.id);
      },
      halfPage: (dir) => {
        if (treeRows.length === 0) return;
        const base = cursorIndex < 0 ? 0 : cursorIndex;
        const nextIdx = Math.max(0, Math.min(treeRows.length - 1, base + dir * 10));
        const target = treeRows[nextIdx];
        if (target) setCursor(target.id);
      },
      collapseOrParent: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task" && row.expanded) {
          collapsedTasks.add(row.taskId);
          return;
        }
        if (row.kind === "split" && row.expanded) {
          collapsedSplits.add(row.id);
          return;
        }
        if (row.kind === "closed-toggle" && row.expanded) {
          expandedClosed.delete(row.taskId);
          return;
        }
        if (row.kind === "unassigned-header" && row.expanded) {
          unassignedOpen = false;
          return;
        }
        if ("parentId" in row) setCursor(row.parentId);
      },
      expandOrChild: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          if (!row.expanded) {
            collapsedTasks.delete(row.taskId);
            if (isTaskPrivate(row.entry.task) && !row.entry.active) onSwitchTask(row.taskId);
          } else if (treeRows[cursorIndex + 1]?.kind !== "task") setCursor(treeRows[cursorIndex + 1]?.id ?? row.id);
          return;
        }
        if (row.kind === "split") {
          if (!row.expanded) collapsedSplits.delete(row.id);
          else if (treeRows[cursorIndex + 1]?.kind === "item") setCursor(treeRows[cursorIndex + 1]?.id ?? row.id);
          return;
        }
        if (row.kind === "closed-toggle") {
          if (!row.expanded) expandedClosed.add(row.taskId);
          else if (treeRows[cursorIndex + 1]?.kind === "closed-item")
            setCursor(treeRows[cursorIndex + 1]?.id ?? row.id);
          return;
        }
        if (row.kind === "unassigned-header") {
          if (!row.expanded) unassignedOpen = true;
          else if (treeRows[cursorIndex + 1]?.kind === "unassigned-tab")
            setCursor(treeRows[cursorIndex + 1]?.id ?? row.id);
        }
      },
      toggleFold: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") toggleTaskExpand(row.taskId);
        else if (row.kind === "split") toggleSplitExpand(row.id);
        else if (row.kind === "closed-toggle") toggleClosedExpand(row.taskId);
        else if (row.kind === "unassigned-header") unassignedOpen = !unassignedOpen;
      },
      expandAll: () => {
        collapsedTasks.clear();
        collapsedSplits.clear();
        unassignedOpen = true;
      },
      collapseAll: () => {
        for (const c of timeline.taskCards) collapsedTasks.add(c.task.id);
        expandedClosed.clear();
      },
      open: (split) => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          onSwitchTask(row.taskId);
          exitSidebarToStage();
        } else if (row.kind === "split") {
          onFocusSplitGroup(row.taskId, row.groupKey);
          exitSidebarToStage();
        } else if (row.kind === "item") {
          openSidebarItemRow(row.taskId, row.item, split);
          exitSidebarToStage();
        } else if (row.kind === "closed-toggle") {
          toggleClosedExpand(row.taskId);
        } else if (row.kind === "closed-item") {
          handleRestoreClosedItem(row.taskId, row.item, split);
          exitSidebarToStage();
        } else if (row.kind === "unassigned-header") {
          onPauseTask();
          exitSidebarToStage();
        } else {
          onSelectTab(row.tab.uid, split, null);
          exitSidebarToStage();
        }
      },
      splitNew: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item") {
          if (timeline.state.activeTaskId !== row.taskId) onSwitchTask(row.taskId);
          onSplitSurface(sidebarItemSurface(row.item));
          exitSidebarToStage();
        } else if (row.kind === "unassigned-tab") {
          onSplitSurface({ kind: "browser", tabUid: row.tab.uid });
          exitSidebarToStage();
        }
      },
      openBelow: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          if (!row.expanded) {
            inlineNewTask = { anchorTaskId: row.taskId, position: "after" };
            return;
          }
          linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
          return;
        }
        if ("taskId" in row) {
          linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
        }
      },
      openAbove: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          inlineNewTask = { anchorTaskId: row.taskId, position: "before" };
          return;
        }
        if ("taskId" in row) {
          linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
        }
      },
      edit: (insert) => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          editingTarget = { kind: "task", rowId: row.id, taskId: row.taskId, doc: row.entry.task.name, insert };
        } else if (row.kind === "split") {
          editingTarget = {
            kind: "split",
            rowId: row.id,
            taskId: row.taskId,
            groupKey: row.groupKey,
            doc: row.label ?? "",
            insert,
          };
        } else if (row.kind === "item") {
          const surface = sidebarItemSurface(row.item);
          if (!isSurfaceRenamable(surface) || row.item.kind === "tab") return;
          editingTarget = {
            kind: "surface",
            rowId: row.id,
            surface,
            doc: row.item.link.title,
            insert,
          };
        }
      },
      indent: () => {
        const row = cursorRow;
        if (row?.kind !== "item" || row.depth !== 1) return;
        timeline.joinTaskItemWithAbove(row.taskId, row.item.key, liveTabsByUid);
        collapsedSplits.clear();
        if (row.taskId === timeline.state.activeTaskId && row.item.kind === "tab" && row.item.tab.unloaded) {
          browserStore.selectTab(row.item.tab.uid);
        }
        onPruneSlots();
        setCursor(itemRowId(row.taskId, row.item.key));
      },
      outdent: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item" && row.depth === 2) {
          timeline.removeTaskItemFromSplit(row.taskId, row.item.key, "after");
          onPruneSlots();
          setCursor(itemRowId(row.taskId, row.item.key));
        } else if (row.kind === "split") {
          const firstKey = row.items[0]?.key;
          onUnsplitGroup(row.taskId, row.groupKey);
          if (firstKey) setCursor(itemRowId(row.taskId, firstKey));
        }
      },
      reorder: (delta) => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          timeline.reorderTasks(row.taskId, delta);
          setCursor(row.id);
        } else if (row.kind === "item") {
          const nextTaskId = timeline.stepTaskItem(row.taskId, row.item.key, delta, liveTabsByUid, row.depth === 2);
          if (nextTaskId !== row.taskId) collapsedTasks.delete(nextTaskId);
          onPruneSlots();
          setCursor(itemRowId(nextTaskId, row.item.key));
        } else if (row.kind === "split") {
          const nextTaskId = timeline.stepTaskItem(row.taskId, row.groupKey, delta, liveTabsByUid, false);
          if (nextTaskId !== row.taskId) collapsedTasks.delete(nextTaskId);
          onPruneSlots();
          setCursor(splitRowId(nextTaskId, row.groupKey));
        }
      },
      closeSoft: () => {
        const row = cursorRow;
        const idx = cursorIndex;
        if (!row) return;
        if (row.kind === "item") {
          closeItemSoft(row.taskId, row.item);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "split") {
          const firstKey = row.items[0]?.key;
          onUnsplitGroup(row.taskId, row.groupKey);
          if (firstKey) setCursor(itemRowId(row.taskId, firstKey));
        } else if (row.kind === "closed-item") {
          handleDismissClosedItem(row.taskId, row.item, false);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "task" && row.entry.active) {
          onPauseTask();
        } else if (row.kind === "unassigned-tab") {
          onCloseTab(row.tab.uid);
          neighborCursorAfterRemove(idx);
        }
      },
      removeHard: () => {
        const row = cursorRow;
        const idx = cursorIndex;
        if (!row) return;
        if (row.kind === "item") {
          removeItemHard(row.taskId, row.item);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "split") {
          for (const member of row.items) closeItemSoft(row.taskId, member);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "closed-item") {
          handleDismissClosedItem(row.taskId, row.item, true);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "task") {
          onDeleteTask(row.taskId);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "unassigned-tab") {
          onCloseTab(row.tab.uid);
          neighborCursorAfterRemove(idx);
        }
      },
      assignTasks: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item" && row.item.kind === "tab") {
          assignTabTarget = row.item.tab;
        } else if (row.kind === "unassigned-tab") {
          assignTabTarget = row.tab;
        } else if ("taskId" in row) {
          linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
        }
      },
      undo: () => {
        if (timeline.undo()) onPruneSlots();
      },
      redo: () => {
        if (timeline.redo()) onPruneSlots();
      },
      exitToStage: exitSidebarToStage,
    },
    (p) => (pendingKey = p),
  );

  function handleTreeKeydown(e: KeyboardEvent): void {
    if (hasBlockingModal() || isForeignTarget(e.target)) return;
    if (e.metaKey) return;
    if (vimSeq.feedEvent(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function handleTreeFocusIn(): void {
    sidebarFocused = true;
    if (!cursorRowId || !treeRows.some((r) => r.id === cursorRowId)) {
      cursorRowId = defaultCursorRowId(treeRows, timeline.state.activeTaskId, focusedSurfaceKey);
    }
  }

  function handleTreeFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Node | null;
    if (!next || !treeEl?.contains(next)) {
      sidebarFocused = false;
      vimSeq.reset();
    }
  }
</script>

{#snippet inlineNewTaskRow()}
  <div class={cn("rounded-control px-1.5 py-0.5", rowTint(null, true, true))}>
    <GutterRow depth={0} selected>
      {#snippet mark()}
        <GutterMark font="font-sans">
          <span class="block size-1.5 shrink-0 rounded-full bg-muted-foreground/60"></span>
        </GutterMark>
      {/snippet}
      <InlineVimLine
        doc=""
        insert="end"
        placeholder={copyPlain("browser.timeline.new_task_placeholder")}
        emptyLeaveOnEsc
        onsave={commitInlineNewTask}
        oncancel={cancelInlineNewTask}
        onmode={(m: VimMode) => (editVimMode = m)}
      />
    </GutterRow>
  </div>
{/snippet}

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border" data-task-timeline>
  <form class="flex items-center gap-1 px-2 pt-2 pb-1.5" onsubmit={handleCreateTask}>
    <input
      bind:value={newTaskName}
      type="text"
      aria-label={copyPlain("browser.timeline.new_task_placeholder")}
      placeholder={copyPlain("browser.timeline.new_task_placeholder")}
      class={cn(
        "h-7 min-w-0 flex-1 rounded-control border border-sidebar-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/25",
        draftPlaceholder("browser.timeline.new_task_placeholder"),
      )}
    />
    <Button
      type="submit"
      variant="ghost"
      size="icon-sm"
      tabindex={-1}
      disabled={!newTaskName.trim()}
      aria-label={copyPlain("browser.timeline.start_task")}
      class="text-muted-foreground"
    >
      <Icon name="plus" />
    </Button>
  </form>

  {#if matchingOutlinerNodes.length > 0}
    <div class="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-control border border-sidebar-border bg-background p-1">
      {#each matchingOutlinerNodes as node (node.id)}
        <button
          type="button"
          tabindex={-1}
          class="flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-left text-xs text-foreground transition-colors hover:bg-sidebar-accent"
          onclick={() => {
            onPromoteOutlinerTask(node);
            newTaskName = "";
          }}
        >
          <Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{node.title}</span>
          <span class="shrink-0 text-2xs text-muted-foreground"><Copy id="browser.timeline.link_node_hint" /></span>
        </button>
      {/each}
    </div>
  {/if}

  <div
    bind:this={treeEl}
    role="tree"
    tabindex={-1}
    data-key-scope="exclusive"
    data-task-timeline-tree
    onmousedown={(e) => {
      if (e.target instanceof Element && !e.target.closest(".cm-editor")) e.preventDefault();
    }}
    onkeydown={handleTreeKeydown}
    onfocusin={handleTreeFocusIn}
    onfocusout={handleTreeFocusOut}
    class="scroll-quiet flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-1 pb-2 text-[13px]/[1.45] outline-none select-none"
  >
    {#each timeline.taskCards as entry (entry.task.id)}
      {#if inlineNewTask?.anchorTaskId === entry.task.id && inlineNewTask.position === "before"}
        {@render inlineNewTaskRow()}
      {/if}
      <TimelineTaskCard
        {entry}
        expanded={!collapsedTasks.has(entry.task.id)}
        {collapsedSplits}
        closedExpanded={expandedClosed.has(entry.task.id)}
        cursorRowId={cursorRow?.id ?? null}
        {sidebarFocused}
        editingRow={editingTarget
          ? { rowId: editingTarget.rowId, doc: editingTarget.doc, insert: editingTarget.insert }
          : null}
        onCommitEdit={commitEdit}
        onCancelEdit={cancelEdit}
        onEditMode={(m: VimMode) => (editVimMode = m)}
        {liveTabsByUid}
        {liveTitlesByKey}
        {agentByKey}
        {focusedSurfaceKey}
        {visibleSurfaceKeys}
        tasksForTab={(uid: string) => timeline.tasksForTab(uid)}
        tasksForOutliner={(id: string) => timeline.tasksForOutliner(id)}
        tasksForAgent={(envId: string, tid: string) => timeline.tasksForAgent(envId, tid)}
        tasksForCanvas={(boardId: string) => timeline.tasksForCanvas(boardId)}
        tasksForTerminal={(envId: string, tid: string, termId: string) => timeline.tasksForTerminal(envId, tid, termId)}
        onToggleExpand={() => toggleTaskExpand(entry.task.id)}
        onToggleSplitExpand={toggleSplitExpand}
        onToggleClosedExpand={() => toggleClosedExpand(entry.task.id)}
        onActivateTask={() => {
          onSwitchTask(entry.task.id);
          exitSidebarToStage();
        }}
        {onPauseTask}
        onDeleteTask={() => onDeleteTask(entry.task.id)}
        onFocusSplitGroup={(groupKey: string) => {
          onFocusSplitGroup(entry.task.id, groupKey);
          exitSidebarToStage();
        }}
        onSelectTab={(tab: BrowserTabSummary, split: boolean) => {
          onSelectTab(tab.uid, split, entry.task.id);
          exitSidebarToStage();
        }}
        onRemoveTabFromTask={(tab: BrowserTabSummary, shared: boolean) =>
          shared ? (timeline.closeSharedTabInTask(entry.task.id, tab), onPruneSlots()) : onCloseTab(tab.uid)}
        onAssignTab={(tab: BrowserTabSummary) => (assignTabTarget = tab)}
        onRestoreClosedItem={(item: TaskClosedItem, split: boolean) => {
          handleRestoreClosedItem(entry.task.id, item, split);
          exitSidebarToStage();
        }}
        onDismissClosedItem={(item: TaskClosedItem) => handleDismissClosedItem(entry.task.id, item, false)}
        onOpenOutliner={(link: TaskOutlinerLink, split: boolean) => {
          onOpenOutlinerThread(link.threadId, split, entry.task.id);
          exitSidebarToStage();
        }}
        onUnlinkOutliner={(link: TaskOutlinerLink) => {
          timeline.closeTaskLink(entry.task.id, { kind: "outliner", ...link });
          onPruneSlots();
        }}
        onOpenAgent={(link: TaskAgentLink, split: boolean) => {
          onOpenAgentThread(link.environmentId, link.threadId, split, entry.task.id);
          exitSidebarToStage();
        }}
        onUnlinkAgent={(link: TaskAgentLink) => {
          timeline.closeTaskLink(entry.task.id, { kind: "agent", ...link });
          onPruneSlots();
        }}
        onOpenCanvas={(link: TaskCanvasLink, split: boolean) => {
          onOpenCanvasBoard(link.boardId, split, entry.task.id);
          exitSidebarToStage();
        }}
        onUnlinkCanvas={(link: TaskCanvasLink) => {
          timeline.closeTaskLink(entry.task.id, { kind: "canvas", ...link });
          onPruneSlots();
        }}
        onOpenTerminal={(link: TaskTerminalLink, split: boolean) => {
          onOpenTerminal(
            {
              environmentId: link.environmentId,
              threadId: link.threadId,
              terminalId: link.terminalId,
              ...(link.cwd ? { cwd: link.cwd } : {}),
            },
            split,
            entry.task.id,
          );
          exitSidebarToStage();
        }}
        onUnlinkTerminal={(link: TaskTerminalLink) => {
          timeline.toggleTerminal(entry.task.id, link);
          onPruneSlots();
        }}
        {onSplitSurface}
        onUnsplitGroup={(memberKey: string) => onUnsplitGroup(entry.task.id, memberKey)}
        onReorderItem={(req: ReorderTaskItemRequest) => timeline.reorderTaskItem(req)}
        onOpenLinkPicker={(tab: "tabs" | "outliner" | "agents" | "canvas" | "terminals") =>
          (linkPickerTarget = { taskId: entry.task.id, tab })}
        onNewTabInTask={() => handleNewTabInTask(entry.task.id)}
        {drag}
        {onMoveSurface}
      />
      {#if inlineNewTask?.anchorTaskId === entry.task.id && inlineNewTask.position === "after"}
        {@render inlineNewTaskRow()}
      {/if}
    {:else}
      <div
        class="flex flex-col items-center gap-2 rounded-control border border-dashed border-sidebar-border px-3 py-5 text-center"
      >
        <Icon name="clock" class="size-4 text-muted-foreground" />
        <p class="text-xs text-muted-foreground">
          <Copy id="browser.timeline.empty_stream" />
        </p>
        <Button
          variant="outline"
          size="sm"
          tabindex={-1}
          onclick={() => timeline.seedSample(liveTabs, outlinerThreads, agentThreads)}
        >
          <Icon name="play" class="size-3" />
          <Copy id="browser.timeline.seed_sample" />
        </Button>
      </div>
    {/each}

    {#if unassigned.length > 0 || drag.canDropOn(null)}
      {@const unassignedDropOver = drag.isOver(null)}
      {@const unassignedHasFocusedChild =
        focusedSurfaceKey !== null && unassigned.some((tab) => tabWorkspaceKey(tab.uid) === focusedSurfaceKey)}
      {@const unassignedIsCursor = sidebarFocused && cursorRow?.id === "unassigned"}
      {@const unassignedHeaderSelected =
        unassignedIsCursor || (unassignedActive && (!unassignedOpen || !unassignedHasFocusedChild))}
      <div
        role="region"
        aria-label={copyPlain("browser.timeline.unassigned")}
        data-drop-workspace={UNASSIGNED_DROP_ID}
        data-drop-label={copyPlain("browser.timeline.unassigned")}
        class={cn(
          "mt-1 border-t border-sidebar-border/60 pt-1 transition-colors",
          unassignedDropOver && "rounded-control border-transparent bg-sidebar-accent/60 ring-2 ring-ring/40",
        )}
      >
        <div
          data-sidebar-row="unassigned"
          class={cn(
            "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, unassignedHeaderSelected, unassignedIsCursor),
          )}
        >
          <GutterRow depth={0} selected={unassignedHeaderSelected}>
            {#snippet mark()}
              <GutterMark font="font-sans">
                <Icon name="inbox" class="size-3 shrink-0 text-muted-foreground" />
              </GutterMark>
            {/snippet}
            <button
              type="button"
              tabindex={-1}
              class={cn(
                "flex w-full min-w-0 items-baseline gap-1.5 text-left font-sans tracking-tight transition-colors outline-none",
                unassignedActive ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              onclick={() => {
                onPauseTask();
                exitSidebarToStage();
              }}
            >
              <span class="min-w-0 truncate"><Copy id="browser.timeline.unassigned" /></span>
              <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
                {unassigned.length}
              </span>
            </button>
          </GutterRow>
          <RowHoverActions selected={unassignedHeaderSelected}>
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain(unassignedOpen ? "browser.timeline.collapse" : "browser.timeline.expand")}
              class="size-4 text-muted-foreground hover:text-foreground"
              onclick={() => (unassignedOpen = !unassignedOpen)}
            >
              <Icon name={unassignedOpen ? "chevron-down" : "chevron-right"} class="size-2.5" />
            </Button>
          </RowHoverActions>
        </div>
        {#if unassignedOpen && unassigned.length > 0}
          {#each unassigned as tab (tab.uid)}
            {@const key = tabWorkspaceKey(tab.uid)}
            {@const rowId = unassignedTabRowId(tab.uid)}
            {@const isCursor = sidebarFocused && cursorRow?.id === rowId}
            {@const stageFocused = unassignedActive && focusedSurfaceKey === key}
            {@const stageVisible = unassignedActive && visibleSurfaceKeys.has(key)}
            <TimelineItemRow
              {rowId}
              depth={1}
              title={tab.title || tab.url}
              selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
              focused={isCursor}
              visible={stageVisible}
              dragging={drag.dragging && drag.active?.key === `unassigned:${key}`}
              removeLabel={copyPlain("browser.sidebar.close_tab")}
              onOpen={(e: MouseEvent) => {
                onSelectTab(tab.uid, e.shiftKey, null);
                exitSidebarToStage();
              }}
              onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
              onRemove={() => onCloseTab(tab.uid)}
              onPointerDown={(e: PointerEvent) =>
                drag.begin(
                  e,
                  {
                    key: `unassigned:${key}`,
                    surfaceKey: key,
                    item: { kind: "browser", tabUid: tab.uid },
                    fromTaskId: null,
                    label: tab.title || tab.url,
                  },
                  { onMove: onMoveSurface },
                )}
            >
              {#snippet leading()}
                {#if tab.loading}
                  <Icon
                    name="loader"
                    class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                  />
                {:else if tab.favicon}
                  <BrowserTabFavicon src={tab.favicon} class="size-3" />
                {:else}
                  <Icon name="globe" class="size-3 shrink-0 text-muted-foreground" />
                {/if}
              {/snippet}
              {#snippet extraAction()}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  tabindex={-1}
                  aria-label={copyPlain("browser.timeline.assign_tasks")}
                  class="size-4 text-muted-foreground hover:text-foreground"
                  onclick={(e: MouseEvent) => {
                    e.stopPropagation();
                    assignTabTarget = tab;
                  }}
                >
                  <Icon name="tag" class="size-2.5" />
                </Button>
              {/snippet}
            </TimelineItemRow>
          {/each}
        {/if}
      </div>
    {/if}
  </div>

  <div class="flex items-center gap-1 border-t border-sidebar-border px-2 py-1.5">
    <Button
      variant="ghost"
      size="sm"
      tabindex={-1}
      class="h-6 min-w-0 flex-1 justify-start text-muted-foreground"
      onclick={() => onNewTab()}
    >
      <Icon name="plus" class="size-3" />
      <span class="truncate"><Copy id="browser.sidebar.new_tab" /></span>
    </Button>
    {#if editVimMode}
      <span class="shrink-0 rounded-xs bg-muted px-1 font-sans text-3xs font-medium uppercase text-muted-foreground">
        {editVimMode}
      </span>
    {/if}
    {#if pendingKey}
      <span class="shrink-0 rounded-xs bg-muted px-1 font-mono text-2xs text-foreground">{pendingKey}</span>
    {/if}
    {#if timeline.state.tasks.length > 0}
      <Button
        variant="ghost"
        size="icon-sm"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.clear_all")}
        class="text-muted-foreground"
        onclick={() => timeline.clearAll()}
      >
        <Icon name="trash" class="size-3" />
      </Button>
    {:else}
      <Button
        variant="ghost"
        size="icon-sm"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.seed_sample")}
        class="text-muted-foreground"
        onclick={() => timeline.seedSample(liveTabs, outlinerThreads, agentThreads)}
      >
        <Icon name="play" class="size-3" />
      </Button>
    {/if}
    <Button
      variant={extensionsActive ? "secondary" : "ghost"}
      size={extCount > 0 ? "sm" : "icon-sm"}
      tabindex={-1}
      aria-current={extensionsActive ? "page" : undefined}
      aria-label={copyPlain("browser.sidebar.extensions")}
      class={cn("h-6 tabular-nums", !extensionsActive && "text-muted-foreground")}
      onclick={onOpenExtensions}
    >
      <Icon name="puzzle" class="size-3" />
      {#if extCount > 0}
        <span class="text-2xs text-muted-foreground">{extCount}</span>
      {/if}
    </Button>
  </div>
</div>

{#if drag.dragging && drag.active}
  <div
    class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-control border border-ring bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
    style={`left: ${drag.x + 12}px; top: ${drag.y + 12}px;`}
  >
    <span class="min-w-0 flex-1 truncate font-medium">{drag.active.label}</span>
    {#if drag.overLabel}
      <span
        class="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-secondary px-1 py-0.5 text-2xs text-secondary-foreground"
      >
        <Icon name={drag.copyMode ? "plus" : "arrow-right"} class="size-2.5 shrink-0" />
        <span>{drag.overLabel}</span>
      </span>
    {/if}
  </div>
{/if}

{#if linkPickerTask && linkPickerTarget}
  <TaskLinkPicker
    task={linkPickerTask}
    liveTabs={pickerLiveTabs ?? liveTabs}
    {outlinerThreads}
    {hiddenOutlinerThreads}
    agentThreads={pickerAgentThreads ?? agentThreads}
    canvasBoards={pickerCanvasBoards ?? canvasBoards}
    terminals={pickerTerminals ?? terminals}
    initialTab={linkPickerTarget.tab}
    onToggleTab={(uid: string) => timeline.toggleTabTask(linkPickerTask.id, uid)}
    onToggleBrowserSession={onToggleTaskBrowserSession
      ? () => onToggleTaskBrowserSession(linkPickerTask.id)
      : undefined}
    onToggleOutliner={(thread: OutlinerThreadOption) =>
      timeline.toggleOutlinerThread(linkPickerTask.id, { threadId: thread.id, title: thread.title })}
    onToggleAgent={(agent: AgentThreadSummary) =>
      timeline.toggleAgentThread(linkPickerTask.id, {
        environmentId: agent.environmentId,
        threadId: agent.threadId,
        title: agent.title,
      })}
    onToggleCanvas={(board: CanvasBoardOption) =>
      timeline.toggleCanvasBoard(linkPickerTask.id, { boardId: board.id, title: board.title })}
    onToggleTerminal={(term: AgentTerminalSummary) =>
      timeline.toggleTerminal(linkPickerTask.id, {
        environmentId: term.environmentId,
        threadId: term.threadId,
        terminalId: term.terminalId,
        cwd: term.cwd,
        title: term.title,
      })}
    onCreateOutlinerThread={(name: string) => onCreateOutlinerThread(linkPickerTask.id, name)}
    onCreateCanvasBoard={(title: string) => onCreateCanvasBoard(linkPickerTask.id, title)}
    onCreateTerminal={(target?: TerminalLaunchTarget) => onCreateTerminal(linkPickerTask.id, target)}
    onOpenNewTab={() => handleNewTabInTask(linkPickerTask.id)}
    onClose={() => {
      linkPickerTarget = null;
      void tick().then(focusTree);
    }}
  />
{/if}

{#if assignTabTarget}
  {@const tabTarget = assignTabTarget}
  <TabTaskMenu
    tab={tabTarget}
    tasks={timeline.state.tasks}
    activeTaskId={timeline.state.activeTaskId}
    onToggleTask={(taskId: string) => timeline.toggleTabTask(taskId, tabTarget.uid)}
    onCloseTabEverywhere={() => {
      onCloseTab(tabTarget.uid);
      assignTabTarget = null;
      void tick().then(focusTree);
    }}
    onClose={() => {
      assignTabTarget = null;
      void tick().then(focusTree);
    }}
  />
{/if}
