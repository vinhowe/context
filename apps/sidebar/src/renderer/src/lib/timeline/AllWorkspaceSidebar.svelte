<script lang="ts">
  // Outliner-style "All" sidebar: unified GutterRow + vim tree spanning live tabs, recency-sorted
  // agent machines -> projects -> threads (with per-project N-more cap & manual collapse persistence),
  // live terminals, and in-play Canvas boards & Outliner notes.
  import { tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { Copy } from "@context/dev-review";
  import {
    AgentStatusDot,
    agentStatusVisual,
    type AgentSidebarMachineSummary,
    type AgentTerminalSummary,
    type AgentThreadStatus,
  } from "@context/agents";
  import { Button, Icon, Tooltip, afterFocusLoss, cn } from "@context/ui";
  import { hasBlockingModal, isEditingTarget } from "@context/ui/keys";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import Bullet from "../Bullet.svelte";
  import type { VimMode } from "../editor";
  import GutterMark from "../GutterMark.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import {
    allMachineRowId,
    allProjectRowId,
    allSectionRowId,
    buildAllSidebarRows,
    defaultAllCursorRowId,
    loadCollapsedAllNodes,
    saveCollapsedAllNodes,
    type AllSectionKind,
    type AllSidebarRow,
  } from "./all-tree";
  import { SidebarVimKeySeq } from "./sidebar-tree";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import type { SurfaceCloseTarget } from "./surface-adapters";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import { SidebarTreeSelection } from "./tree-selection-state.svelte";
  import {
    taskDotClass,
    type CanvasBoardOption,
    type ConcretePaneSurface,
    type OutlinerThreadOption,
    type PaneSurface,
    type TaskLinkRef,
  } from "./types";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const SECTION_COPY_ID: Readonly<Record<AllSectionKind, string>> = {
    tabs: "browser.timeline.all_section_tabs",
    agents: "browser.timeline.all_section_agents",
    terminals: "browser.timeline.all_section_terminals",
    canvas: "browser.timeline.all_section_canvas",
    notes: "browser.timeline.all_section_notes",
  };

  // Filtered surface lists stay explicit props so privacy boundaries remain auditable at the call site.
  const {
    visibleTabs,
    agentSections,
    terminals,
    canvasBoards,
    outlinerThreads,
  }: {
    visibleTabs: readonly BrowserTabSummary[];
    agentSections: readonly AgentSidebarMachineSummary[];
    terminals: readonly AgentTerminalSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    outlinerThreads: readonly OutlinerThreadOption[];
  } = $props();

  const ctrl = useWorkspaceController();

  const collapsedNodes = new SvelteSet<string>(loadCollapsedAllNodes());
  const expandedMoreProjects = new SvelteSet<string>();
  const expandedArchivedProjects = new SvelteSet<string>();
  const expandedMoreSections = new SvelteSet<"canvas" | "notes">();

  let treeEl = $state<HTMLDivElement | null>(null);
  let sidebarFocused = $state(false);
  let pendingKey = $state("");
  let editVimMode = $state<VimMode | null>(null);
  let editingTarget = $state<{
    readonly rowId: string;
    readonly surface: PaneSurface;
    readonly doc: string;
    readonly insert: "start" | "end" | false;
  } | null>(null);
  let assignItemsTarget = $state<{
    readonly label: string;
    readonly items: readonly TaskLinkRef[];
    readonly onCloseEverywhere?: () => void;
  } | null>(null);

  const extCount = $derived(ctrl.browserStore.snapshot.extensions.length);

  const treeRows = $derived<readonly AllSidebarRow[]>(
    buildAllSidebarRows({
      liveTabs: visibleTabs,
      agentSections,
      terminals,
      canvasBoards,
      outlinerThreads,
      tasks: ctrl.timeline.state.tasks,
      visibleSurfaceKeys: ctrl.visibleSurfaceKeys,
      now: ctrl.timeline.now,
      collapsedNodes,
      expandedMoreProjects,
      expandedArchivedProjects,
      expandedMoreSections,
    }),
  );

  function revealRow(rowId: string | null): void {
    if (!rowId) return;
    void tick().then(() => {
      treeEl?.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(rowId)}"]`)?.scrollIntoView({
        block: "nearest",
      });
    });
  }

  const treeSel = new SidebarTreeSelection<AllSidebarRow>({
    getRows: () => treeRows,
    keyOf: (row) => row.id,
    parentKeyOf: (row) => ("parentId" in row ? row.parentId : null),
    isSelectable: (row) =>
      row.kind === "tab" ||
      row.kind === "agent-thread" ||
      row.kind === "terminal" ||
      row.kind === "canvas" ||
      row.kind === "outliner" ||
      row.kind === "agent-project" ||
      row.kind === "agent-machine",
    getFallbackRowId: (rows) => defaultAllCursorRowId(rows, ctrl.focusedSurfaceKey),
    onRevealRow: revealRow,
  });

  const cursorIndex = $derived(treeSel.cursorIndex);
  const cursorRow = $derived<AllSidebarRow | null>(treeSel.cursorRow);

  function toggleSet<T>(set: SvelteSet<T>, key: T): void {
    if (set.has(key)) set.delete(key);
    else set.add(key);
  }

  function toggleCollapsed(id: string): void {
    toggleSet(collapsedNodes, id);
    saveCollapsedAllNodes(collapsedNodes);
  }

  function setCollapsed(id: string, collapsed: boolean): void {
    if (collapsed) collapsedNodes.add(id);
    else collapsedNodes.delete(id);
    saveCollapsedAllNodes(collapsedNodes);
  }

  function setCursor(rowId: string | null): void {
    treeSel.setCursor(rowId);
  }

  function focusTree(preferFocusedSurface = false): void {
    sidebarFocused = true;
    if (preferFocusedSurface || !treeSel.cursorRowId || !treeRows.some((r) => r.id === treeSel.cursorRowId)) {
      treeSel.clearMulti();
      setCursor(defaultAllCursorRowId(treeRows, ctrl.focusedSurfaceKey));
    }
    treeEl?.focus({ preventScroll: true });
  }

  function exitSidebarToStage(): void {
    editingTarget = null;
    editVimMode = null;
    sidebarFocused = false;
    treeSel.clearMulti();
    vimKeys.reset();
    ctrl.returnFocusToStage();
  }

  function handlePointerSelect(rowId: string, event: MouseEvent): boolean {
    const consumed = treeSel.handlePointerClick(rowId, event);
    if (consumed) {
      sidebarFocused = true;
      treeEl?.focus({ preventScroll: true });
    }
    return consumed;
  }

  function rowConcreteSurface(row: AllSidebarRow): ConcretePaneSurface | null {
    if (row.kind === "tab") return { kind: "browser", tabUid: row.tab.uid };
    if (row.kind === "agent-thread") {
      return { kind: "agent", environmentId: row.thread.environmentId, threadId: row.thread.threadId };
    }
    if (row.kind === "terminal") {
      return {
        kind: "terminal",
        environmentId: row.terminal.environmentId,
        threadId: row.terminal.threadId,
        terminalId: row.terminal.terminalId,
        cwd: row.terminal.cwd,
      };
    }
    if (row.kind === "canvas") return { kind: "canvas", boardId: row.board.id };
    if (row.kind === "outliner") return { kind: "outliner", threadId: row.thread.id };
    return null;
  }

  function rowLinkRef(row: AllSidebarRow): TaskLinkRef | null {
    if (row.kind === "tab") return { kind: "browser", tabUid: row.tab.uid };
    if (row.kind === "agent-thread") {
      return {
        kind: "agent",
        environmentId: row.thread.environmentId,
        threadId: row.thread.threadId,
        title: row.thread.title,
      };
    }
    if (row.kind === "terminal") {
      return {
        kind: "terminal",
        environmentId: row.terminal.environmentId,
        threadId: row.terminal.threadId,
        terminalId: row.terminal.terminalId,
        cwd: row.terminal.cwd,
        title: row.terminal.title,
      };
    }
    if (row.kind === "canvas") return { kind: "canvas", boardId: row.board.id, title: row.board.title };
    if (row.kind === "outliner") return { kind: "outliner", threadId: row.thread.id, title: row.thread.title };
    return null;
  }

  function rowDisplayLabel(row: AllSidebarRow): string {
    if (row.kind === "tab") return row.tab.title || row.tab.url;
    if (row.kind === "agent-thread") return row.thread.title;
    if (row.kind === "terminal") return row.terminal.title;
    if (row.kind === "canvas") return row.board.title;
    if (row.kind === "outliner") return row.thread.title;
    return "";
  }

  function collectAllBatchEntries(roots: readonly AllSidebarRow[]): {
    readonly closeTargets: SurfaceCloseTarget[];
    readonly linkRefs: TaskLinkRef[];
    readonly surfaces: ConcretePaneSurface[];
    readonly firstLabel: string;
  } {
    const closeTargets: SurfaceCloseTarget[] = [];
    const linkRefs: TaskLinkRef[] = [];
    const surfaces: ConcretePaneSurface[] = [];
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral dedupe set inside batch helper
    const seen = new Set<string>();
    let firstLabel = "";

    const pushLeaf = (row: AllSidebarRow): void => {
      const surface = rowConcreteSurface(row);
      const linkRef = rowLinkRef(row);
      if (!surface || !linkRef || !("surfaceKey" in row)) return;
      if (seen.has(row.surfaceKey)) return;
      seen.add(row.surfaceKey);
      if (!firstLabel) firstLabel = rowDisplayLabel(row);
      closeTargets.push({
        taskId: null,
        surface,
        ...(row.kind === "agent-thread" ? { archived: row.thread.archived } : {}),
      });
      linkRefs.push(linkRef);
      surfaces.push(surface);
    };

    for (const root of roots) {
      if (root.kind === "agent-project" || root.kind === "agent-machine") {
        for (const candidate of treeRows) {
          if (candidate.kind === "agent-thread" && treeSel.adapter.isDescendant(candidate, root)) {
            pushLeaf(candidate);
          }
        }
      } else {
        pushLeaf(root);
      }
    }
    return { closeTargets, linkRefs, surfaces, firstLabel };
  }

  function openAssignForTab(tab: BrowserTabSummary): void {
    assignItemsTarget = {
      label: tab.title || tab.url,
      items: [{ kind: "browser", tabUid: tab.uid }],
      onCloseEverywhere: () => {
        ctrl.closeTab(tab.uid);
        assignItemsTarget = null;
        void tick().then(() => focusTree());
      },
    };
  }

  let handledFocusSeq = untrack(() => ctrl.sidebarFocusSeq);
  // invariant-ignore: no-unreasoned-effect -- focuses the All sidebar tree whenever the host bumps focusSeq (H / Cmd+Shift+E)
  $effect(() => {
    const seq = ctrl.sidebarFocusSeq;
    if (seq === handledFocusSeq) return;
    handledFocusSeq = seq;
    untrack(() => focusTree(true));
  });

  function isRowExpanded(row: AllSidebarRow): boolean | null {
    switch (row.kind) {
      case "section":
      case "agent-machine":
      case "agent-project":
      case "agent-more":
      case "agent-archived-toggle":
      case "section-more":
        return row.expanded;
      case "tab":
      case "agent-thread":
      case "terminal":
      case "canvas":
      case "outliner":
        return null;
    }
  }

  function setRowExpanded(row: AllSidebarRow, expanded: boolean): void {
    switch (row.kind) {
      case "section":
      case "agent-machine":
      case "agent-project":
        setCollapsed(row.id, !expanded);
        return;
      case "agent-more":
        if (expanded) expandedMoreProjects.add(row.projectKey);
        else expandedMoreProjects.delete(row.projectKey);
        return;
      case "agent-archived-toggle":
        if (expanded) expandedArchivedProjects.add(row.projectKey);
        else expandedArchivedProjects.delete(row.projectKey);
        return;
      case "section-more":
        if (expanded) expandedMoreSections.add(row.section);
        else expandedMoreSections.delete(row.section);
        return;
      case "tab":
      case "agent-thread":
      case "terminal":
      case "canvas":
      case "outliner":
        return;
    }
  }

  function openRow(row: AllSidebarRow, split: boolean): void {
    switch (row.kind) {
      case "section":
      case "agent-machine":
      case "agent-project":
        toggleCollapsed(row.id);
        return;
      case "agent-more":
        toggleSet(expandedMoreProjects, row.projectKey);
        return;
      case "agent-archived-toggle":
        toggleSet(expandedArchivedProjects, row.projectKey);
        return;
      case "section-more":
        toggleSet(expandedMoreSections, row.section);
        return;
      case "tab":
        ctrl.openBrowserTab(row.tab.uid, split);
        exitSidebarToStage();
        return;
      case "agent-thread":
        ctrl.openAgentThread(row.thread.environmentId, row.thread.threadId, split);
        exitSidebarToStage();
        return;
      case "terminal":
        ctrl.openTerminal(
          {
            environmentId: row.terminal.environmentId,
            threadId: row.terminal.threadId,
            terminalId: row.terminal.terminalId,
            cwd: row.terminal.cwd,
          },
          split,
        );
        exitSidebarToStage();
        return;
      case "canvas":
        ctrl.openCanvasBoard(row.board.id, split);
        exitSidebarToStage();
        return;
      case "outliner":
        ctrl.openOutlinerThread(row.thread.id, split);
        exitSidebarToStage();
        return;
    }
  }

  function startEditRow(row: AllSidebarRow, insert: "start" | "end" | false): void {
    if (row.kind === "agent-thread") {
      editingTarget = {
        rowId: row.id,
        surface: { kind: "agent", environmentId: row.thread.environmentId, threadId: row.thread.threadId },
        doc: row.thread.title,
        insert,
      };
      return;
    }
    if (row.kind === "terminal") {
      editingTarget = {
        rowId: row.id,
        surface: {
          kind: "terminal",
          environmentId: row.terminal.environmentId,
          threadId: row.terminal.threadId,
          terminalId: row.terminal.terminalId,
          cwd: row.terminal.cwd,
        },
        doc: row.terminal.title,
        insert,
      };
      return;
    }
    if (row.kind === "canvas") {
      editingTarget = {
        rowId: row.id,
        surface: { kind: "canvas", boardId: row.board.id },
        doc: row.board.title,
        insert,
      };
      return;
    }
    if (row.kind === "outliner") {
      editingTarget = {
        rowId: row.id,
        surface: { kind: "outliner", threadId: row.thread.id },
        doc: row.thread.title,
        insert,
      };
    }
  }

  function commitEdit(raw: string): void {
    const target = editingTarget;
    editingTarget = null;
    editVimMode = null;
    const trimmed = raw.trim();
    if (target && (trimmed || target.surface.kind === "terminal") && trimmed !== target.doc) {
      void ctrl.renameSurface(target.surface, trimmed);
    }
    void tick().then(() => treeEl?.focus({ preventScroll: true }));
  }

  function cancelEdit(): void {
    editingTarget = null;
    editVimMode = null;
    void tick().then(() => treeEl?.focus({ preventScroll: true }));
  }

  function closeOrArchiveRow(row: AllSidebarRow): void {
    const idx = treeRows.findIndex((r) => r.id === row.id);
    const nextFallback = treeRows[idx + 1]?.id ?? treeRows[idx - 1]?.id ?? null;
    switch (row.kind) {
      case "tab":
        ctrl.closeTab(row.tab.uid);
        if (nextFallback) setCursor(nextFallback);
        return;
      case "agent-thread":
        if (row.thread.archived) ctrl.unarchiveAgent(row.thread.environmentId, row.thread.threadId);
        else ctrl.archiveAgent(row.thread.environmentId, row.thread.threadId);
        if (nextFallback) setCursor(nextFallback);
        return;
      case "terminal":
        ctrl.closeTerminal(row.terminal);
        if (nextFallback) setCursor(nextFallback);
        return;
      case "section":
      case "agent-machine":
      case "agent-project":
      case "agent-more":
      case "agent-archived-toggle":
      case "canvas":
      case "outliner":
      case "section-more":
        return;
    }
  }

  function neighborCursorAfterRemove(idx: number): void {
    void tick().then(() => {
      const next = treeRows[Math.min(idx, treeRows.length - 1)] ?? null;
      if (next) setCursor(next.id);
    });
  }

  const vimKeys = new SidebarVimKeySeq(
    {
      move: (delta) => {
        if (treeRows.length === 0) return;
        const base = cursorIndex >= 0 ? cursorIndex : 0;
        const next = Math.max(0, Math.min(treeRows.length - 1, base + delta));
        setCursor(treeRows[next]?.id ?? null);
      },
      moveVisual: (dir) => treeSel.stepVisual(dir),
      toggleVisual: () => treeSel.toggleVisual(),
      swapVisualEnd: () => treeSel.swapVisualEnd(),
      clearSelection: () => treeSel.clearMulti(),
      moveTop: () => setCursor(treeRows[0]?.id ?? null),
      moveBottom: () => setCursor(treeRows[treeRows.length - 1]?.id ?? null),
      halfPage: (dir) => {
        if (treeRows.length === 0) return;
        const step = Math.max(4, Math.floor((treeEl?.clientHeight ?? 320) / 56));
        const base = cursorIndex >= 0 ? cursorIndex : 0;
        const next = Math.max(0, Math.min(treeRows.length - 1, base + dir * step));
        setCursor(treeRows[next]?.id ?? null);
      },
      collapseOrParent: () => {
        const row = cursorRow;
        if (!row) return;
        const expanded = isRowExpanded(row);
        const hasChildren = "hasChildren" in row ? row.hasChildren : true;
        if (expanded === true && hasChildren) {
          setRowExpanded(row, false);
          return;
        }
        if ("parentId" in row) setCursor(row.parentId);
      },
      expandOrChild: () => {
        const row = cursorRow;
        if (!row) return;
        const expanded = isRowExpanded(row);
        const hasChildren = "hasChildren" in row ? row.hasChildren : true;
        if (expanded === false && hasChildren) {
          setRowExpanded(row, true);
          return;
        }
        const next = treeRows[cursorIndex + 1];
        if (next && "parentId" in next && next.parentId === row.id) setCursor(next.id);
      },
      toggleFold: () => {
        const row = cursorRow;
        if (!row) return;
        const expanded = isRowExpanded(row);
        if (expanded !== null) setRowExpanded(row, !expanded);
      },
      expandAll: () => {
        collapsedNodes.clear();
        saveCollapsedAllNodes(collapsedNodes);
      },
      collapseAll: () => {
        for (const section of ["tabs", "agents", "terminals", "canvas", "notes"] as const) {
          collapsedNodes.add(allSectionRowId(section));
        }
        for (const m of agentSections) {
          collapsedNodes.add(allMachineRowId(m.environmentId));
          for (const p of m.projects) collapsedNodes.add(allProjectRowId(p.key));
        }
        saveCollapsedAllNodes(collapsedNodes);
      },
      open: (split) => {
        if (treeSel.hasMultiSelect) {
          const batch = collectAllBatchEntries(treeSel.selectedRoots);
          treeSel.clearMulti();
          if (batch.surfaces.length > 0) {
            ctrl.openSurfaces(batch.surfaces, { split });
            exitSidebarToStage();
          }
          return;
        }
        if (cursorRow) openRow(cursorRow, split);
      },
      splitNew: () => {
        if (treeSel.hasMultiSelect) {
          const batch = collectAllBatchEntries(treeSel.selectedRoots);
          treeSel.clearMulti();
          if (batch.surfaces.length > 0) {
            ctrl.openSurfaces(batch.surfaces, { split: true });
            exitSidebarToStage();
          }
          return;
        }
        if (cursorRow) openRow(cursorRow, true);
      },
      openBelow: () => {
        if (cursorRow?.kind === "tab" || cursorRow?.kind === "section") ctrl.openNewBrowserTab();
      },
      openAbove: () => undefined,
      edit: (insert) => {
        if (cursorRow) startEditRow(cursorRow, insert);
      },
      indent: () => undefined,
      outdent: () => undefined,
      reorder: () => undefined,
      closeSoft: () => {
        const idx = cursorIndex;
        if (treeSel.hasMultiSelect) {
          const batch = collectAllBatchEntries(treeSel.selectedRoots);
          treeSel.clearMulti();
          if (batch.closeTargets.length > 0) {
            ctrl.closeSurfaces(batch.closeTargets, "soft");
            neighborCursorAfterRemove(idx);
          }
          return;
        }
        if (cursorRow) closeOrArchiveRow(cursorRow);
      },
      removeHard: () => {
        const idx = cursorIndex;
        if (treeSel.hasMultiSelect) {
          const batch = collectAllBatchEntries(treeSel.selectedRoots);
          treeSel.clearMulti();
          if (batch.closeTargets.length > 0) {
            ctrl.closeSurfaces(batch.closeTargets, "hard");
            neighborCursorAfterRemove(idx);
          }
          return;
        }
        if (cursorRow) closeOrArchiveRow(cursorRow);
      },
      assignTasks: () => {
        if (treeSel.hasMultiSelect) {
          const batch = collectAllBatchEntries(treeSel.selectedRoots);
          if (batch.linkRefs.length > 0) {
            const allTabs = batch.linkRefs.every((r) => r.kind === "browser");
            assignItemsTarget = {
              label: batch.linkRefs.length === 1 ? batch.firstLabel : `${batch.linkRefs.length} items`,
              items: batch.linkRefs,
              ...(allTabs
                ? {
                    onCloseEverywhere: () => {
                      ctrl.closeSurfaces(batch.closeTargets, "hard");
                      treeSel.clearMulti();
                      assignItemsTarget = null;
                      void tick().then(() => focusTree());
                    },
                  }
                : {}),
            };
          }
          return;
        }
        if (!cursorRow) return;
        if (cursorRow.kind === "tab") {
          openAssignForTab(cursorRow.tab);
          return;
        }
        const ref = rowLinkRef(cursorRow);
        if (ref) {
          assignItemsTarget = {
            label: rowDisplayLabel(cursorRow),
            items: [ref],
          };
        }
      },
      undo: () => undefined,
      redo: () => undefined,
      exitToStage: () => {
        if (treeSel.hasMultiSelect) {
          treeSel.clearMulti();
          return;
        }
        exitSidebarToStage();
      },
    },
    (p) => (pendingKey = p),
    () => treeSel.inVisual,
  );

  function handleTreeKeydown(e: KeyboardEvent): void {
    if (hasBlockingModal() || assignItemsTarget || isEditingTarget(e.target instanceof Element ? e.target : null))
      return;
    if (editingTarget) return;
    if (vimKeys.feedEvent(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function handleTreeFocusIn(): void {
    sidebarFocused = true;
    if (!treeSel.cursorRowId || !treeRows.some((r) => r.id === treeSel.cursorRowId)) {
      setCursor(defaultAllCursorRowId(treeRows, ctrl.focusedSurfaceKey));
    }
  }

  function handleTreeFocusOut(e: FocusEvent): void {
    afterFocusLoss(treeEl, e, () => {
      sidebarFocused = false;
      vimKeys.reset();
    });
  }

  function machineDotClass(phase: string, folded: boolean): string {
    if (phase === "connected") {
      return cn("size-1.5 rounded-full bg-success", folded && "ring-2 ring-success/25");
    }
    return cn(
      "size-1.5 rounded-full bg-warning animate-pulse motion-reduce:animate-none",
      folded && "ring-2 ring-warning/25",
    );
  }

  function showStatusGlyph(status: AgentThreadStatus, archived: boolean): boolean {
    return !archived && status !== "idle";
  }
</script>

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border" data-all-sidebar>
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
    class="scroll-quiet flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-1.5 pb-2 text-[13px]/[1.45] outline-none select-none"
  >
    {#each treeRows as row, idx (row.id)}
      {@const isCursor = sidebarFocused && cursorRow?.id === row.id}
      {@const inRange = treeSel.rangeKeys.has(row.id)}
      {@const rowRadius = treeSel.radiusFor(row.id)}

      {#if row.kind === "section"}
        {@const sectionRow = row}
        {@const rowSelected = isCursor}
        {#snippet sectionCount()}
          <span class="rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums">
            {sectionRow.count}
          </span>
        {/snippet}
        {#snippet tabsSectionActions()}
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.sidebar.new_tab")}
            class="size-4 text-muted-foreground hover:text-foreground"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              ctrl.openNewBrowserTab();
            }}
          >
            <Icon name="plus" class="size-2.5" />
          </Button>
        {/snippet}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={sectionRow.hasChildren ? sectionRow.expanded : undefined}
          rowId={sectionRow.id}
          depth={0}
          selected={rowSelected}
          focused={isCursor}
          trailing={!sectionRow.expanded && sectionRow.count > 0 ? sectionCount : undefined}
          actions={sectionRow.section === "tabs" ? tabsSectionActions : undefined}
          class={idx > 0 ? "mt-1.5" : undefined}
        >
          {#snippet mark()}
            <Bullet
              plain
              folded={sectionRow.hasChildren && !sectionRow.expanded}
              mark={isCursor ? "focused" : undefined}
              ontoggle={sectionRow.hasChildren ? () => toggleCollapsed(sectionRow.id) : undefined}
            />
          {/snippet}
          <button
            type="button"
            tabindex={-1}
            class="block w-full truncate text-left font-sans font-medium tracking-tight text-foreground outline-none"
            onclick={() => toggleCollapsed(sectionRow.id)}
          >
            <Copy id={SECTION_COPY_ID[sectionRow.section]} />
          </button>
        </SidebarTreeRow>
      {:else if row.kind === "tab"}
        {@const tab = row.tab}
        {@const stageFocused = ctrl.focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = ctrl.visibleSurfaceKeys.has(row.surfaceKey)}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          title={tab.title || tab.url}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visual={inRange}
          radius={rowRadius}
          visible={stageVisible}
          otherTasks={ctrl.timeline.tasksForSurface({ kind: "browser", tabUid: tab.uid })}
          removeLabel={copyPlain("browser.sidebar.close_tab")}
          onOpen={(e: MouseEvent) => {
            if (handlePointerSelect(row.id, e)) return;
            ctrl.openBrowserTab(tab.uid, e.altKey);
            exitSidebarToStage();
          }}
          onSplit={() => ctrl.splitWithSurface({ kind: "browser", tabUid: tab.uid })}
          onRemove={() => ctrl.closeTab(tab.uid)}
        >
          {#snippet leading()}
            {#if tab.loading}
              <Icon
                name="loader"
                class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
              />
            {:else}
              <BrowserTabFavicon src={tab.favicon} class="size-3" />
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
                openAssignForTab(tab);
              }}
            >
              <Icon name="tag" class="size-2.5" />
            </Button>
          {/snippet}
        </TimelineItemRow>
      {:else if row.kind === "agent-machine"}
        {@const machine = row.machine}
        {@const machineExpanded = row.expanded}
        {@const machineHasChildren = row.hasChildren}
        {@const machineRowId = row.id}
        {@const machineThreadCount = row.threadCount}
        {@const machineTooltip = [machine.label, machine.note, machine.phase].filter(Boolean).join(", ")}
        {@const rowSelected = isCursor || inRange}
        {#snippet machineCount()}
          <span class="rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums">
            {machineThreadCount}
          </span>
        {/snippet}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={machineHasChildren ? machineExpanded : undefined}
          rowId={machineRowId}
          data-machine={machine.environmentId}
          depth={1}
          selected={rowSelected}
          focused={isCursor}
          visual={inRange}
          radius={rowRadius}
          trailing={!machineExpanded && machineThreadCount > 0 ? machineCount : undefined}
        >
          {#snippet mark()}
            <GutterMark
              font="font-sans"
              tooltip={machineTooltip}
              onclick={machineHasChildren
                ? (e: MouseEvent) => {
                    e.stopPropagation();
                    toggleCollapsed(machineRowId);
                  }
                : undefined}
            >
              <span
                class={cn(
                  "block transition-colors",
                  machineDotClass(machine.phase, machineHasChildren && !machineExpanded),
                )}
              ></span>
            </GutterMark>
          {/snippet}
          <Tooltip label={machineTooltip} side="bottom" align="start" class="block w-full min-w-0">
            <button
              type="button"
              tabindex={-1}
              class="block w-full truncate text-left font-sans font-medium tracking-tight text-sidebar-foreground outline-none hover:text-foreground"
              onclick={(e: MouseEvent) => {
                if (handlePointerSelect(machineRowId, e)) return;
                toggleCollapsed(machineRowId);
              }}
            >
              {machine.label}
            </button>
          </Tooltip>
          {#snippet actions()}
            <Tooltip label={copyPlain("browser.timeline.all_machine_settings")} side="top">
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.timeline.all_machine_settings")}
                class="size-4 text-muted-foreground hover:text-foreground"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  ctrl.openMachineSettings(machine.environmentId);
                }}
              >
                <Icon name="settings" class="size-2.5" />
              </Button>
            </Tooltip>
          {/snippet}
        </SidebarTreeRow>
      {:else if row.kind === "agent-project"}
        {@const project = row.project}
        {@const projectExpanded = row.expanded}
        {@const projectHasChildren = row.hasChildren}
        {@const projectRowId = row.id}
        {@const rowSelected = isCursor || inRange}
        {#snippet projectCount()}
          <span class="rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums">
            {project.threads.length}
          </span>
        {/snippet}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={projectHasChildren ? projectExpanded : undefined}
          rowId={projectRowId}
          depth={2}
          selected={rowSelected}
          focused={isCursor}
          visual={inRange}
          radius={rowRadius}
          trailing={!projectExpanded && project.threads.length > 0 ? projectCount : undefined}
        >
          {#snippet mark()}
            <Bullet
              plain
              folded={projectHasChildren && !projectExpanded}
              mark={isCursor ? "focused" : undefined}
              ontoggle={projectHasChildren ? () => toggleCollapsed(projectRowId) : undefined}
            />
          {/snippet}
          <Tooltip label={project.workspaceRoot} side="bottom" align="start" class="block w-full min-w-0">
            <button
              type="button"
              tabindex={-1}
              class={cn(
                "block w-full truncate text-left font-sans tracking-tight outline-none hover:text-foreground",
                project.threads.length > 0 ? "text-sidebar-foreground" : "text-muted-foreground",
              )}
              onclick={(e: MouseEvent) => {
                if (handlePointerSelect(projectRowId, e)) return;
                if (projectHasChildren) toggleCollapsed(projectRowId);
              }}
            >
              {project.title}
            </button>
          </Tooltip>
        </SidebarTreeRow>
      {:else if row.kind === "agent-thread"}
        {@const thread = row.thread}
        {@const stageFocused = ctrl.focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = ctrl.visibleSurfaceKeys.has(row.surfaceKey)}
        {@const rowSelected = isCursor || inRange || stageFocused || (sidebarFocused && stageVisible)}
        {@const editing = editingTarget?.rowId === row.id ? editingTarget : null}
        {@const otherTasks = ctrl.timeline.tasksForSurface({
          kind: "agent",
          environmentId: thread.environmentId,
          threadId: thread.threadId,
        })}
        {@const visual = agentStatusVisual(thread.status)}
        {@const question = !thread.archived && thread.status === "input" ? (thread.questionPreview ?? null) : null}
        {@const hasGlyph = showStatusGlyph(thread.status, thread.archived)}
        {@const hasTrailing = (stageVisible && !rowSelected) || otherTasks.length > 0}
        {#snippet threadTrailing()}
          {#if stageVisible && !rowSelected}
            <span
              class="size-1.5 shrink-0 rounded-full bg-primary/60"
              aria-label={copyPlain("browser.multiplex.visible_in_pane")}
            ></span>
          {/if}
          {#if otherTasks.length > 0}
            <span class="flex shrink-0 items-center gap-0.5" aria-label={otherTasks.map((o) => o.name).join(", ")}>
              {#each otherTasks.slice(0, 3) as other (other.id)}
                <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
              {/each}
            </span>
          {/if}
        {/snippet}
        {#snippet threadActions()}
          <Tooltip label={copyPlain("browser.multiplex.open_in_split")} shortcut="⌥Click" side="top">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={copyPlain("browser.multiplex.open_in_split")}
              class="size-4 text-muted-foreground hover:text-foreground"
              onclick={(e: MouseEvent) => {
                e.stopPropagation();
                ctrl.splitWithSurface({
                  kind: "agent",
                  environmentId: thread.environmentId,
                  threadId: thread.threadId,
                });
              }}
            >
              <Icon name="distribute-h" class="size-2.5" />
            </Button>
          </Tooltip>
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain(
              thread.archived ? "browser.timeline.all_unarchive_thread" : "browser.timeline.all_archive_thread",
            )}
            class="size-4 text-muted-foreground hover:text-foreground"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              if (thread.archived) ctrl.unarchiveAgent(thread.environmentId, thread.threadId);
              else ctrl.archiveAgent(thread.environmentId, thread.threadId);
            }}
          >
            <Icon name={thread.archived ? "archive-restore" : "archive"} class="size-2.5" />
          </Button>
        {/snippet}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={rowSelected}
          rowId={row.id}
          depth={row.depth}
          selected={rowSelected}
          focused={isCursor}
          visual={inRange}
          radius={rowRadius}
          trailing={hasTrailing ? threadTrailing : undefined}
          actions={editing ? undefined : threadActions}
          class={cn(
            rowSelected
              ? "font-medium text-foreground"
              : thread.archived
                ? "text-muted-foreground hover:text-foreground"
                : visual.emphasis === "strong"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
          )}
        >
          {#snippet mark()}
            {#if hasGlyph}
              <GutterMark font="font-sans">
                <AgentStatusDot status={thread.status} />
              </GutterMark>
            {:else}
              <Bullet plain folded={false} mark={isCursor ? "focused" : stageFocused ? "selected" : undefined} />
            {/if}
          {/snippet}
          {#if editing}
            <InlineVimLine
              doc={editing.doc}
              insert={editing.insert}
              onsave={commitEdit}
              oncancel={cancelEdit}
              onmode={(m: VimMode) => (editVimMode = m)}
            />
          {:else}
            <button
              type="button"
              tabindex={-1}
              class="block w-full min-w-0 text-left font-sans tracking-tight outline-none"
              onclick={(e: MouseEvent) => {
                if (handlePointerSelect(row.id, e)) return;
                ctrl.openAgentThread(thread.environmentId, thread.threadId, e.altKey);
                exitSidebarToStage();
              }}
            >
              <span class="flex w-full min-w-0 items-baseline gap-1">
                <span class="min-w-0 flex-1 truncate">{thread.title}</span>
                {#if thread.pinned}
                  <Icon name="pin" class="size-2.5 shrink-0 self-center text-muted-foreground/75" />
                {/if}
              </span>
              {#if question}
                <Tooltip label={question.text} side="right" class="mt-0.5 block w-full min-w-0">
                  <span
                    class="line-clamp-2 border-l-2 border-warning/50 pl-1.5 text-2xs/snug font-normal break-words text-muted-foreground"
                    data-question-preview
                  >
                    {question.text}
                  </span>
                </Tooltip>
                {#if question.extraCount > 0}
                  <span class="block pl-2 text-3xs font-medium text-warning">
                    <Copy id="agents.sidebar.more_questions" params={{ count: question.extraCount }} />
                  </span>
                {/if}
              {/if}
            </button>
          {/if}
        </SidebarTreeRow>
      {:else if row.kind === "agent-more" || row.kind === "section-more"}
        {@const moreExpanded = row.expanded}
        {@const onToggleMore =
          row.kind === "agent-more"
            ? () => toggleSet(expandedMoreProjects, row.projectKey)
            : () => toggleSet(expandedMoreSections, row.section)}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={isCursor}
          rowId={row.id}
          depth={row.kind === "agent-more" ? 3 : 1}
          selected={isCursor}
          focused={isCursor}
        >
          {#snippet mark()}
            <Bullet plain folded={!moreExpanded} mark={isCursor ? "focused" : undefined} ontoggle={onToggleMore} />
          {/snippet}
          <button
            type="button"
            tabindex={-1}
            class="block w-full truncate text-left font-sans tracking-tight text-muted-foreground outline-none hover:text-foreground"
            onclick={onToggleMore}
          >
            {#if moreExpanded}
              <Copy id="browser.timeline.all_show_less" />
            {:else}
              <Copy id="browser.timeline.all_show_more" params={{ count: row.hiddenCount }} />
            {/if}
          </button>
        </SidebarTreeRow>
      {:else if row.kind === "agent-archived-toggle"}
        {@const archProjectKey = row.projectKey}
        {@const archExpanded = row.expanded}
        {@const archCount = row.count}
        {#snippet archivedCount()}
          <span class="rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums">
            {archCount}
          </span>
        {/snippet}
        <SidebarTreeRow
          role="treeitem"
          aria-selected={isCursor}
          aria-expanded={archExpanded}
          rowId={row.id}
          depth={3}
          selected={isCursor}
          focused={isCursor}
          trailing={!archExpanded && archCount > 0 ? archivedCount : undefined}
        >
          {#snippet mark()}
            <Bullet
              plain
              folded={!archExpanded}
              mark={isCursor ? "focused" : undefined}
              ontoggle={() => toggleSet(expandedArchivedProjects, archProjectKey)}
            />
          {/snippet}
          <button
            type="button"
            tabindex={-1}
            class="block w-full truncate text-left font-sans tracking-tight text-muted-foreground outline-none hover:text-foreground"
            onclick={() => toggleSet(expandedArchivedProjects, archProjectKey)}
          >
            <Copy id="browser.timeline.all_archived" />
          </button>
        </SidebarTreeRow>
      {:else}
        {@const stageFocused = ctrl.focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = ctrl.visibleSurfaceKeys.has(row.surfaceKey)}
        {@const editing = editingTarget?.rowId === row.id ? editingTarget : null}
        {@const surface: PaneSurface =
          row.kind === "terminal"
            ? {
                kind: "terminal",
                environmentId: row.terminal.environmentId,
                threadId: row.terminal.threadId,
                terminalId: row.terminal.terminalId,
                cwd: row.terminal.cwd,
              }
            : row.kind === "canvas"
              ? { kind: "canvas", boardId: row.board.id }
              : { kind: "outliner", threadId: row.thread.id }}
        {@const title =
          row.kind === "terminal" ? row.terminal.title : row.kind === "canvas" ? row.board.title : row.thread.title}
        {@const iconName = row.kind === "terminal" ? "terminal" : row.kind === "canvas" ? "pen" : "list-tree"}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          {title}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visual={inRange}
          radius={rowRadius}
          visible={stageVisible}
          {editing}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          onEditMode={(m: VimMode) => (editVimMode = m)}
          otherTasks={ctrl.timeline.tasksForSurface(surface)}
          removeLabel={row.kind === "terminal" ? copyPlain("browser.timeline.all_close_terminal") : undefined}
          onOpen={(e: MouseEvent) => {
            if (handlePointerSelect(row.id, e)) return;
            openRow(row, e.altKey);
          }}
          onSplit={() => ctrl.splitWithSurface(surface)}
          onRemove={row.kind === "terminal" ? () => ctrl.closeTerminal(row.terminal) : undefined}
        >
          {#snippet leading()}
            <Icon name={iconName} class="size-3 shrink-0 text-muted-foreground" />
          {/snippet}
        </TimelineItemRow>
      {/if}
    {/each}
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
    {#if treeSel.hasMultiSelect}
      <button
        type="button"
        tabindex={-1}
        class="inline-flex shrink-0 items-center gap-1 rounded-xs surface-row-visual px-1 font-sans text-3xs font-medium text-foreground tabular-nums"
        onclick={() => treeSel.clearMulti()}
      >
        {#if treeSel.inVisual}<Copy id="sidebar.mode.badge" variant="visual" />{/if}
        <span>{treeSel.multiCount}</span>
      </button>
    {/if}
    {#if editVimMode}
      <span class="shrink-0 rounded-xs bg-muted px-1 font-sans text-3xs font-medium uppercase text-muted-foreground">
        {editVimMode}
      </span>
    {/if}
    {#if pendingKey}
      <span class="shrink-0 rounded-xs bg-muted px-1 font-mono text-2xs text-foreground">{pendingKey}</span>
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

{#if assignItemsTarget}
  {@const target = assignItemsTarget}
  <TabTaskMenu
    label={target.label}
    items={target.items}
    tasks={ctrl.timeline.state.tasks}
    activeTaskId={ctrl.timeline.state.activeTaskId}
    onToggleTask={(taskId: string) => {
      ctrl.timeline.toggleSurfacesInTaskBatch(taskId, target.items);
      ctrl.pruneSlots();
    }}
    onCloseEverywhere={target.onCloseEverywhere}
    onClose={() => {
      assignItemsTarget = null;
      void tick().then(() => focusTree());
    }}
  />
{/if}
