<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, afterFocusLoss, cn } from "@context/ui";
  import { hasBlockingModal, isForeignTarget } from "@context/ui/keys";
  import { computePaddedOverlayRect, ZERO_OVERLAY_INSET } from "$shared/context-overlay";
  import { onMount, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import type { VimMode } from "../editor";
  import GutterMark from "../GutterMark.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import { useContextOverlayClient } from "../overlay/client";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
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
    type SidebarTreeRow as TimelineTreeRow,
  } from "./sidebar-tree";
  import { sidebarItemLinkRef, sidebarItemSurface, type TaskSidebarItem } from "./task-items";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TaskLinkPicker from "./TaskLinkPicker.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import TimelineTaskCard from "./TimelineTaskCard.svelte";
  import { isSurfaceRenamable } from "./titles";
  import { tabWorkspaceKey } from "./workspace";
  import {
    isTaskPrivate,
    type PaneSurface,
    type StageDropRequest,
    type TaskClosedItem,
    type TaskLinkRef,
    type TimelineTask,
  } from "./types";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const ctrl = useWorkspaceController();
  const overlayClient = useContextOverlayClient();
  const drag = new TaskDragController();

  let treeEl = $state<HTMLDivElement | null>(null);

  // invariant-ignore: no-unreasoned-effect -- projects stage drop ghost tightly onto Layer 2 (#overlay) only when hovering a stage pane, never covering the sidebar during sidebar drags
  $effect(() => {
    if (!overlayClient) return;
    if (!drag.dragging || !drag.active || !drag.stageDrop) {
      overlayClient.setSlot("stage-drop", null);
      return;
    }
    const { zone, ghostRect } = drag.stageDrop;
    const { bounds } = computePaddedOverlayRect(
      {
        x: ghostRect.x,
        y: ghostRect.y,
        width: Math.max(24, ghostRect.width),
        height: Math.max(24, ghostRect.height),
      },
      ZERO_OVERLAY_INSET,
    );
    overlayClient.setSlot("stage-drop", {
      focus: false,
      bounds,
      surface: {
        kind: "stage-drop",
        state: { label: drag.active.label, zone },
      },
    });
  });

  function handleStageDrop(req: StageDropRequest): void {
    if (ctrl.dropSurfaceOnStagePane(req)) exitSidebarToStage();
  }
  let sidebarFocused = $state(false);
  let cursorRowId = $state<string | null>(null);
  let pendingKey = $state("");
  let editVimMode = $state<VimMode | null>(null);
  let lastFocusSeq = 0;

  let linkPickerTarget = $state<{
    readonly taskId: string;
    readonly tab: "tabs" | "outliner" | "agents" | "canvas" | "terminals";
  } | null>(null);
  let assignTarget = $state<{
    readonly ref: TaskLinkRef;
    readonly title: string;
    readonly closeTabUid?: string | undefined;
  } | null>(null);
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
      overlayClient?.setSlot("stage-drop", null);
    };
  });

  const liveTabsByUid = $derived(new Map(ctrl.liveTabs.map((t) => [t.uid, t])));
  const agentByKey = $derived(new Map(ctrl.agentThreads.map((t) => [t.key, t])));
  const liveTitlesByKey = $derived(ctrl.liveTitlesByKey);
  const unassigned = $derived(ctrl.timeline.unassignedTabs(ctrl.liveTabs));
  const unassignedActive = $derived(ctrl.timeline.state.activeTaskId === null);
  const extCount = $derived(ctrl.browserStore.snapshot.extensions.length);
  const linkPickerTask = $derived<TimelineTask | null>(
    linkPickerTarget ? (ctrl.timeline.state.tasks.find((t) => t.id === linkPickerTarget?.taskId) ?? null) : null,
  );

  const treeRows = $derived(
    buildSidebarTreeRows({
      taskCards: ctrl.timeline.taskCards,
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
    const fallback = defaultCursorRowId(treeRows, ctrl.timeline.state.activeTaskId, ctrl.focusedSurfaceKey);
    return fallback ? treeRows.findIndex((r) => r.id === fallback) : 0;
  });
  const cursorRow = $derived<TimelineTreeRow | null>(cursorIndex >= 0 ? (treeRows[cursorIndex] ?? null) : null);

  function focusTree(): void {
    treeEl?.focus({ preventScroll: true });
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
    const seq = ctrl.sidebarFocusSeq;
    if (seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    const initial = untrack(() =>
      defaultCursorRowId(treeRows, ctrl.timeline.state.activeTaskId, ctrl.focusedSurfaceKey),
    );
    cursorRowId = initial;
    void tick().then(() => {
      treeEl?.focus({ preventScroll: true });
      revealRow(initial);
    });
  });

  function toggleTaskExpand(taskId: string): void {
    const task = ctrl.timeline.state.tasks.find((t) => t.id === taskId);
    if (task && isTaskPrivate(task) && ctrl.timeline.state.activeTaskId !== taskId) {
      collapsedTasks.delete(taskId);
      ctrl.switchTaskAndRestore(taskId);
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

  function closeItemSoft(taskId: string, item: TaskSidebarItem): void {
    if (item.kind === "tab") {
      if (ctrl.timeline.tasksForSurface({ kind: "browser", tabUid: item.tab.uid }).length > 1) {
        ctrl.timeline.closeSharedTabInTask(taskId, item.tab);
        ctrl.pruneSlots();
      } else {
        ctrl.closeTab(item.tab.uid);
      }
      return;
    }
    if (item.kind === "terminal") {
      ctrl.timeline.toggleSurface(taskId, { kind: "terminal", ...item.link });
      ctrl.pruneSlots();
      return;
    }
    ctrl.timeline.closeTaskLink(
      taskId,
      item.kind === "agent"
        ? { kind: "agent", ...item.link }
        : item.kind === "canvas"
          ? { kind: "canvas", ...item.link }
          : { kind: "outliner", ...item.link },
    );
    ctrl.pruneSlots();
  }

  function removeItemHard(taskId: string, item: TaskSidebarItem): void {
    const ref = sidebarItemLinkRef(item);
    if (item.kind === "tab") {
      ctrl.timeline.removeTaskItemHard(taskId, ref, true, item.tab.url);
      ctrl.closeTab(item.tab.uid);
      ctrl.pruneSlots();
      return;
    }
    ctrl.timeline.removeTaskItemHard(taskId, ref, true);
    if (item.kind === "agent") ctrl.archiveAgent(item.link.environmentId, item.link.threadId);
    ctrl.pruneSlots();
  }

  function handleRestoreClosedItem(taskId: string, item: TaskClosedItem, split: boolean): void {
    if (item.kind === "tab") ctrl.reopenClosedTabForTask(taskId, item, split);
    else ctrl.restoreClosedLinkAndSync(taskId, item, split);
  }

  function handleDismissClosedItem(taskId: string, item: TaskClosedItem, archiveIfAgent = false): void {
    ctrl.timeline.dismissClosedItem(taskId, item);
    if (archiveIfAgent && item.kind === "agent") ctrl.archiveAgent(item.environmentId, item.threadId);
  }

  function commitEdit(text: string): void {
    const target = editingTarget;
    if (!target) return;
    editingTarget = null;
    editVimMode = null;
    if (target.kind === "task") {
      if (text.trim()) ctrl.timeline.renameTask(target.taskId, text);
    } else if (target.kind === "split") {
      ctrl.timeline.renameSplitGroup(target.taskId, target.groupKey, text);
    } else if (text.trim() || target.surface.kind === "terminal") {
      void ctrl.renameSurface(target.surface, text);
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
      const exactNode =
        ctrl.outlinerThreads.find((t) => isExactNameMatch(name, t.title)) ??
        ctrl.hiddenOutlinerThreads.find((t) => isExactNameMatch(name, t.title));
      if (exactNode) {
        ctrl.promoteOutlinerTask(exactNode);
      } else {
        const created = ctrl.timeline.createTaskRelative(spec.anchorTaskId, name, spec.position);
        if (created) {
          ctrl.pruneSlots();
          setCursor(taskRowId(created.id));
        }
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
    if (item.kind === "tab") ctrl.openBrowserTab(item.tab.uid, split, taskId);
    else if (item.kind === "agent") ctrl.openAgentThread(item.link.environmentId, item.link.threadId, split, taskId);
    else if (item.kind === "canvas") ctrl.openCanvasBoard(item.link.boardId, split, taskId);
    else if (item.kind === "terminal") {
      ctrl.openTerminal(
        {
          environmentId: item.link.environmentId,
          threadId: item.link.threadId,
          terminalId: item.link.terminalId,
          ...(item.link.cwd ? { cwd: item.link.cwd } : {}),
        },
        split,
        taskId,
      );
    } else ctrl.openOutlinerThread(item.link.threadId, split, taskId);
  }

  function exitSidebarToStage(): void {
    vimSeq.reset();
    treeEl?.blur();
    sidebarFocused = false;
    ctrl.returnFocusToStage();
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
        const target = treeRows[Math.max(0, Math.min(treeRows.length - 1, base + delta))];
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
        const target = treeRows[Math.max(0, Math.min(treeRows.length - 1, base + dir * 10))];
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
            if (isTaskPrivate(row.entry.task) && !row.entry.active) ctrl.switchTaskAndRestore(row.taskId);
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
        for (const c of ctrl.timeline.taskCards) collapsedTasks.add(c.task.id);
        expandedClosed.clear();
      },
      open: (split) => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          ctrl.switchTaskAndRestore(row.taskId);
          exitSidebarToStage();
        } else if (row.kind === "split") {
          ctrl.focusSplitGroupAndSync(row.taskId, row.groupKey);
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
          ctrl.pauseTaskAndRestore();
          exitSidebarToStage();
        } else {
          ctrl.openBrowserTab(row.tab.uid, split, null);
          exitSidebarToStage();
        }
      },
      splitNew: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item") {
          if (ctrl.timeline.state.activeTaskId !== row.taskId) ctrl.switchTaskAndRestore(row.taskId);
          ctrl.splitWithSurface(sidebarItemSurface(row.item));
          exitSidebarToStage();
        } else if (row.kind === "unassigned-tab") {
          ctrl.splitWithSurface({ kind: "browser", tabUid: row.tab.uid });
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
        if ("taskId" in row) linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
      },
      openAbove: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          inlineNewTask = { anchorTaskId: row.taskId, position: "before" };
          return;
        }
        if ("taskId" in row) linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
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
        ctrl.timeline.joinTaskItemWithAbove(row.taskId, row.item.key, liveTabsByUid);
        collapsedSplits.clear();
        if (row.taskId === ctrl.timeline.state.activeTaskId && row.item.kind === "tab" && row.item.tab.unloaded) {
          ctrl.browserStore.selectTab(row.item.tab.uid);
        }
        ctrl.pruneSlots();
        setCursor(itemRowId(row.taskId, row.item.key));
      },
      outdent: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item" && row.depth === 2) {
          ctrl.timeline.removeTaskItemFromSplit(row.taskId, row.item.key, "after");
          ctrl.pruneSlots();
          setCursor(itemRowId(row.taskId, row.item.key));
        } else if (row.kind === "split") {
          const firstKey = row.items[0]?.key;
          ctrl.unsplitGroupAndSync(row.taskId, row.groupKey);
          if (firstKey) setCursor(itemRowId(row.taskId, firstKey));
        }
      },
      reorder: (delta) => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "task") {
          ctrl.timeline.reorderTasks(row.taskId, delta);
          setCursor(row.id);
        } else if (row.kind === "item") {
          const nextTaskId = ctrl.timeline.stepTaskItem(
            row.taskId,
            row.item.key,
            delta,
            liveTabsByUid,
            row.depth === 2,
          );
          if (nextTaskId !== row.taskId) collapsedTasks.delete(nextTaskId);
          ctrl.pruneSlots();
          setCursor(itemRowId(nextTaskId, row.item.key));
        } else if (row.kind === "split") {
          const nextTaskId = ctrl.timeline.stepTaskItem(row.taskId, row.groupKey, delta, liveTabsByUid, false);
          if (nextTaskId !== row.taskId) collapsedTasks.delete(nextTaskId);
          ctrl.pruneSlots();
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
          ctrl.unsplitGroupAndSync(row.taskId, row.groupKey);
          if (firstKey) setCursor(itemRowId(row.taskId, firstKey));
        } else if (row.kind === "closed-item") {
          handleDismissClosedItem(row.taskId, row.item, false);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "task" && row.entry.active) {
          ctrl.pauseTaskAndRestore();
        } else if (row.kind === "unassigned-tab") {
          ctrl.closeTab(row.tab.uid);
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
          ctrl.deleteTaskAndSync(row.taskId);
          neighborCursorAfterRemove(idx);
        } else if (row.kind === "unassigned-tab") {
          ctrl.closeTab(row.tab.uid);
          neighborCursorAfterRemove(idx);
        }
      },
      assignTasks: () => {
        const row = cursorRow;
        if (!row) return;
        if (row.kind === "item") {
          const fallbackTitle = row.item.kind === "tab" ? row.item.tab.title || row.item.tab.url : row.item.link.title;
          assignTarget = {
            ref: sidebarItemLinkRef(row.item),
            title: liveTitlesByKey.get(row.item.key) ?? fallbackTitle,
            ...(row.item.kind === "tab" ? { closeTabUid: row.item.tab.uid } : {}),
          };
        } else if (row.kind === "unassigned-tab") {
          assignTarget = {
            ref: { kind: "browser", tabUid: row.tab.uid },
            title: row.tab.title || row.tab.url,
            closeTabUid: row.tab.uid,
          };
        } else if ("taskId" in row) {
          linkPickerTarget = { taskId: row.taskId, tab: "outliner" };
        }
      },
      undo: () => {
        if (ctrl.timeline.undo()) ctrl.pruneSlots();
      },
      redo: () => {
        if (ctrl.timeline.redo()) ctrl.pruneSlots();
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
      cursorRowId = defaultCursorRowId(treeRows, ctrl.timeline.state.activeTaskId, ctrl.focusedSurfaceKey);
    }
  }

  function handleTreeFocusOut(e: FocusEvent): void {
    afterFocusLoss(treeEl, e, () => {
      sidebarFocused = false;
      vimSeq.reset();
    });
  }
</script>

{#snippet inlineNewTaskRow()}
  <SidebarTreeRow depth={0} selected focused>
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
  </SidebarTreeRow>
{/snippet}

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border" data-task-timeline>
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
    {#each ctrl.timeline.taskCards as entry (entry.task.id)}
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
        onToggleExpand={() => toggleTaskExpand(entry.task.id)}
        onToggleSplitExpand={toggleSplitExpand}
        onToggleClosedExpand={() => toggleClosedExpand(entry.task.id)}
        onAssignItem={(ref: TaskLinkRef, title: string, closeTabUid?: string) =>
          (assignTarget = { ref, title, closeTabUid })}
        onOpenLinkPicker={(tab: "tabs" | "outliner" | "agents" | "canvas" | "terminals") =>
          (linkPickerTarget = { taskId: entry.task.id, tab })}
        onAfterOpen={exitSidebarToStage}
        {drag}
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
          onclick={() => ctrl.timeline.seedSample(ctrl.liveTabs, ctrl.outlinerThreads, ctrl.agentThreads)}
        >
          <Icon name="play" class="size-3" />
          <Copy id="browser.timeline.seed_sample" />
        </Button>
      </div>
    {/each}

    {#if unassigned.length > 0 || drag.canDropOn(null)}
      {@const unassignedDropOver = drag.isOver(null)}
      {@const unassignedHasFocusedChild =
        ctrl.focusedSurfaceKey !== null &&
        unassigned.some((tab) => tabWorkspaceKey(tab.uid) === ctrl.focusedSurfaceKey)}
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
        <SidebarTreeRow rowId="unassigned" depth={0} selected={unassignedHeaderSelected} focused={unassignedIsCursor}>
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
              ctrl.pauseTaskAndRestore();
              exitSidebarToStage();
            }}
          >
            <span class="min-w-0 truncate"><Copy id="browser.timeline.unassigned" /></span>
            <span class="shrink-0 font-sans text-3xs font-normal text-muted-foreground/70 tabular-nums">
              {unassigned.length}
            </span>
          </button>
          {#snippet actions()}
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
          {/snippet}
        </SidebarTreeRow>
        {#if unassignedOpen && unassigned.length > 0}
          {#each unassigned as tab (tab.uid)}
            {@const key = tabWorkspaceKey(tab.uid)}
            {@const rowId = unassignedTabRowId(tab.uid)}
            {@const isCursor = sidebarFocused && cursorRow?.id === rowId}
            {@const stageFocused = unassignedActive && ctrl.focusedSurfaceKey === key}
            {@const stageVisible = unassignedActive && ctrl.visibleSurfaceKeys.has(key)}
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
                ctrl.openBrowserTab(tab.uid, e.shiftKey, null);
                exitSidebarToStage();
              }}
              onSplit={() => ctrl.splitWithSurface({ kind: "browser", tabUid: tab.uid })}
              onRemove={() => ctrl.closeTab(tab.uid)}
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
                  { onMove: ctrl.moveSurfaceAndSync, onPlace: ctrl.placeTaskItemAndSync, onStageDrop: handleStageDrop },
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
                    assignTarget = {
                      ref: { kind: "browser", tabUid: tab.uid },
                      title: tab.title || tab.url,
                      closeTabUid: tab.uid,
                    };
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
      onclick={() => ctrl.openNewBrowserTab()}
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
    {#if ctrl.timeline.state.tasks.length > 0}
      <Button
        variant="ghost"
        size="icon-sm"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.clear_all")}
        class="text-muted-foreground"
        onclick={() => ctrl.timeline.clearAll()}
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
        onclick={() => ctrl.timeline.seedSample(ctrl.liveTabs, ctrl.outlinerThreads, ctrl.agentThreads)}
      >
        <Icon name="play" class="size-3" />
      </Button>
    {/if}
    <Button
      variant={ctrl.extensionsRouteActive ? "secondary" : "ghost"}
      size={extCount > 0 ? "sm" : "icon-sm"}
      tabindex={-1}
      aria-current={ctrl.extensionsRouteActive ? "page" : undefined}
      aria-label={copyPlain("browser.sidebar.extensions")}
      class={cn("h-6 tabular-nums", !ctrl.extensionsRouteActive && "text-muted-foreground")}
      onclick={ctrl.openExtensions}
    >
      <Icon name="puzzle" class="size-3" />
      {#if extCount > 0}
        <span class="text-2xs text-muted-foreground">{extCount}</span>
      {/if}
    </Button>
  </div>
</div>

{#if drag.dragging && drag.active && !drag.stageDrop}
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
    initialTab={linkPickerTarget.tab}
    onClose={() => {
      linkPickerTarget = null;
      void tick().then(focusTree);
    }}
  />
{/if}

{#if assignTarget}
  {@const target = assignTarget}
  <TabTaskMenu
    item={target.ref}
    title={target.title}
    tasks={ctrl.timeline.state.tasks}
    activeTaskId={ctrl.timeline.state.activeTaskId}
    onToggleTask={(taskId: string) => {
      ctrl.timeline.toggleSurface(taskId, target.ref);
      ctrl.pruneSlots();
    }}
    onCloseTabEverywhere={target.closeTabUid
      ? () => {
          if (target.closeTabUid) ctrl.closeTab(target.closeTabUid);
          assignTarget = null;
          void tick().then(focusTree);
        }
      : undefined}
    onClose={() => {
      assignTarget = null;
      void tick().then(focusTree);
    }}
  />
{/if}
