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
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import { isEditingTarget } from "@context/ui/keys";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { BrowserStore } from "../browser/browser.svelte";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import Bullet from "../Bullet.svelte";
  import type { VimMode } from "../editor";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import { rowTint } from "../stance";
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
  import RowHoverActions from "./RowHoverActions.svelte";
  import type { TimelineStore } from "./store.svelte";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import { taskDotClass, type CanvasBoardOption, type OutlinerThreadOption, type PaneSurface } from "./types";

  const SECTION_COPY_ID: Readonly<Record<AllSectionKind, string>> = {
    tabs: "browser.timeline.all_section_tabs",
    agents: "browser.timeline.all_section_agents",
    terminals: "browser.timeline.all_section_terminals",
    canvas: "browser.timeline.all_section_canvas",
    notes: "browser.timeline.all_section_notes",
  };

  const {
    timeline,
    browserStore,
    visibleTabs,
    extensionsActive,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    agentSections,
    terminals,
    canvasBoards,
    outlinerThreads,
    focusSeq = 0,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onOpenExtensions,
    onOpenAgentThread,
    onArchiveAgentThread,
    onUnarchiveAgentThread,
    onOpenMachineSettings,
    onOpenTerminal,
    onCloseTerminal,
    onOpenCanvasBoard,
    onOpenOutlinerThread,
    onSplitSurface,
    onRenameSurface,
    onExitToStage,
  }: {
    timeline: TimelineStore;
    browserStore: BrowserStore;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
    extensionsActive: boolean;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    agentSections: readonly AgentSidebarMachineSummary[];
    terminals: readonly AgentTerminalSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    outlinerThreads: readonly OutlinerThreadOption[];
    focusSeq?: number;
    onSelectTab: (uid: string, split?: boolean) => void;
    onNewTab: (url?: string) => void;
    onCloseTab: (uid: string) => void;
    onOpenExtensions: () => void;
    onOpenAgentThread: (environmentId: string, threadId: string, split?: boolean) => void;
    onArchiveAgentThread: (environmentId: string, threadId: string) => void;
    onUnarchiveAgentThread: (environmentId: string, threadId: string) => void;
    onOpenMachineSettings: (environmentId: string) => void;
    onOpenTerminal: (
      terminal: {
        readonly environmentId: string;
        readonly threadId: string;
        readonly terminalId: string;
        readonly cwd?: string;
      },
      split?: boolean,
    ) => void;
    onCloseTerminal: (terminal: AgentTerminalSummary) => void;
    onOpenCanvasBoard: (boardId: string, split?: boolean) => void;
    onOpenOutlinerThread: (threadId: string, split?: boolean) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onRenameSurface: (surface: PaneSurface, title: string) => void;
    onExitToStage?: () => void;
  } = $props();

  const collapsedNodes = new SvelteSet<string>(loadCollapsedAllNodes());
  const expandedMoreProjects = new SvelteSet<string>();
  const expandedArchivedProjects = new SvelteSet<string>();
  const expandedMoreSections = new SvelteSet<"canvas" | "notes">();

  let treeEl = $state<HTMLDivElement | null>(null);
  let sidebarFocused = $state(false);
  let cursorRowId = $state<string | null>(null);
  let pendingKey = $state("");
  let editVimMode = $state<VimMode | null>(null);
  let editingTarget = $state<{
    readonly rowId: string;
    readonly surface: PaneSurface;
    readonly doc: string;
    readonly insert: "start" | "end" | false;
  } | null>(null);
  let assignTabTarget = $state<BrowserTabSummary | null>(null);

  const liveTabs = $derived(visibleTabs ?? browserStore.snapshot.tabs);
  const extCount = $derived(browserStore.snapshot.extensions.length);

  const treeRows = $derived<readonly AllSidebarRow[]>(
    buildAllSidebarRows({
      liveTabs,
      agentSections,
      terminals,
      canvasBoards,
      outlinerThreads,
      tasks: timeline.state.tasks,
      visibleSurfaceKeys,
      now: timeline.now,
      collapsedNodes,
      expandedMoreProjects,
      expandedArchivedProjects,
      expandedMoreSections,
    }),
  );

  const cursorIndex = $derived.by(() => {
    if (treeRows.length === 0) return -1;
    if (cursorRowId) {
      const idx = treeRows.findIndex((r) => r.id === cursorRowId);
      if (idx >= 0) return idx;
    }
    const def = defaultAllCursorRowId(treeRows, focusedSurfaceKey);
    const idx = def ? treeRows.findIndex((r) => r.id === def) : -1;
    return idx >= 0 ? idx : 0;
  });

  const cursorRow = $derived<AllSidebarRow | null>(cursorIndex >= 0 ? (treeRows[cursorIndex] ?? null) : null);

  function toggleCollapsed(id: string): void {
    if (collapsedNodes.has(id)) collapsedNodes.delete(id);
    else collapsedNodes.add(id);
    saveCollapsedAllNodes(collapsedNodes);
  }

  function setCollapsed(id: string, collapsed: boolean): void {
    if (collapsed) collapsedNodes.add(id);
    else collapsedNodes.delete(id);
    saveCollapsedAllNodes(collapsedNodes);
  }

  function toggleMoreProject(projectKey: string): void {
    if (expandedMoreProjects.has(projectKey)) expandedMoreProjects.delete(projectKey);
    else expandedMoreProjects.add(projectKey);
  }

  function toggleArchivedProject(projectKey: string): void {
    if (expandedArchivedProjects.has(projectKey)) expandedArchivedProjects.delete(projectKey);
    else expandedArchivedProjects.add(projectKey);
  }

  function toggleMoreSection(section: "canvas" | "notes"): void {
    if (expandedMoreSections.has(section)) expandedMoreSections.delete(section);
    else expandedMoreSections.add(section);
  }

  function setCursor(rowId: string | null): void {
    cursorRowId = rowId;
    if (!rowId) return;
    void tick().then(() => {
      treeEl?.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(rowId)}"]`)?.scrollIntoView({
        block: "nearest",
      });
    });
  }

  function focusTree(preferFocusedSurface = false): void {
    sidebarFocused = true;
    if (preferFocusedSurface || !cursorRowId || !treeRows.some((r) => r.id === cursorRowId)) {
      setCursor(defaultAllCursorRowId(treeRows, focusedSurfaceKey));
    }
    treeEl?.focus({ preventScroll: true });
  }

  function exitSidebarToStage(): void {
    editingTarget = null;
    editVimMode = null;
    sidebarFocused = false;
    vimKeys.reset();
    onExitToStage?.();
  }

  let handledFocusSeq = untrack(() => focusSeq);
  // invariant-ignore: no-unreasoned-effect -- focuses the All sidebar tree whenever the host bumps focusSeq (H / Cmd+Shift+E)
  $effect(() => {
    const seq = focusSeq;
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
        toggleMoreProject(row.projectKey);
        return;
      case "agent-archived-toggle":
        toggleArchivedProject(row.projectKey);
        return;
      case "section-more":
        toggleMoreSection(row.section);
        return;
      case "tab":
        onSelectTab(row.tab.uid, split);
        exitSidebarToStage();
        return;
      case "agent-thread":
        onOpenAgentThread(row.thread.environmentId, row.thread.threadId, split);
        exitSidebarToStage();
        return;
      case "terminal":
        onOpenTerminal(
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
        onOpenCanvasBoard(row.board.id, split);
        exitSidebarToStage();
        return;
      case "outliner":
        onOpenOutlinerThread(row.thread.id, split);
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
    if (row.kind === "canvas") {
      editingTarget = {
        rowId: row.id,
        surface: { kind: "canvas", boardId: row.board.id },
        doc: row.board.title,
        insert,
      };
    }
  }

  function commitEdit(raw: string): void {
    const target = editingTarget;
    editingTarget = null;
    editVimMode = null;
    const trimmed = raw.trim();
    if (target && trimmed && trimmed !== target.doc) {
      onRenameSurface(target.surface, trimmed);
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
        onCloseTab(row.tab.uid);
        if (nextFallback) setCursor(nextFallback);
        return;
      case "agent-thread":
        if (row.thread.archived) onUnarchiveAgentThread(row.thread.environmentId, row.thread.threadId);
        else onArchiveAgentThread(row.thread.environmentId, row.thread.threadId);
        if (nextFallback) setCursor(nextFallback);
        return;
      case "terminal":
        onCloseTerminal(row.terminal);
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

  const vimKeys = new SidebarVimKeySeq(
    {
      move: (delta) => {
        if (treeRows.length === 0) return;
        const base = cursorIndex >= 0 ? cursorIndex : 0;
        const next = Math.max(0, Math.min(treeRows.length - 1, base + delta));
        setCursor(treeRows[next]?.id ?? null);
      },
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
        if (cursorRow) openRow(cursorRow, split);
      },
      splitNew: () => {
        if (cursorRow) openRow(cursorRow, true);
      },
      openBelow: () => {
        if (cursorRow?.kind === "tab" || cursorRow?.kind === "section") onNewTab();
      },
      openAbove: () => undefined,
      edit: (insert) => {
        if (cursorRow) startEditRow(cursorRow, insert);
      },
      indent: () => undefined,
      outdent: () => undefined,
      reorder: () => undefined,
      closeSoft: () => {
        if (cursorRow) closeOrArchiveRow(cursorRow);
      },
      removeHard: () => {
        if (cursorRow) closeOrArchiveRow(cursorRow);
      },
      assignTasks: () => {
        if (cursorRow?.kind === "tab") assignTabTarget = cursorRow.tab;
      },
      undo: () => undefined,
      redo: () => undefined,
      exitToStage: () => exitSidebarToStage(),
    },
    (p) => (pendingKey = p),
  );

  function handleTreeKeydown(e: KeyboardEvent): void {
    if (isEditingTarget(e.target instanceof Element ? e.target : null)) return;
    if (editingTarget) return;
    if (vimKeys.feedEvent(e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function handleTreeFocusIn(): void {
    sidebarFocused = true;
    if (!cursorRowId || !treeRows.some((r) => r.id === cursorRowId)) {
      setCursor(defaultAllCursorRowId(treeRows, focusedSurfaceKey));
    }
  }

  function handleTreeFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget;
    if (next instanceof Node && treeEl?.contains(next)) return;
    sidebarFocused = false;
    vimKeys.reset();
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

      {#if row.kind === "section"}
        {@const sectionRow = row}
        {@const rowSelected = isCursor}
        <div
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={sectionRow.hasChildren ? sectionRow.expanded : undefined}
          data-sidebar-row={sectionRow.id}
          class={cn(
            "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            idx > 0 && "mt-1.5",
            rowTint(null, rowSelected, isCursor),
          )}
        >
          <GutterRow depth={0} selected={rowSelected}>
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
              class="flex w-full min-w-0 items-baseline gap-1.5 text-left font-sans font-medium tracking-tight text-foreground outline-none"
              onclick={() => toggleCollapsed(sectionRow.id)}
            >
              <span class="min-w-0 truncate"><Copy id={SECTION_COPY_ID[sectionRow.section]} /></span>
              {#if !sectionRow.expanded && sectionRow.count > 0}
                <span
                  class={cn(
                    "ml-auto shrink-0 rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums",
                    sectionRow.section === "tabs" && "group-hover:opacity-0",
                  )}
                >
                  {sectionRow.count}
                </span>
              {/if}
            </button>
          </GutterRow>
          {#if sectionRow.section === "tabs"}
            <RowHoverActions selected={rowSelected}>
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.sidebar.new_tab")}
                class="size-4 text-muted-foreground hover:text-foreground"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onNewTab();
                }}
              >
                <Icon name="plus" class="size-2.5" />
              </Button>
            </RowHoverActions>
          {/if}
        </div>
      {:else if row.kind === "tab"}
        {@const tab = row.tab}
        {@const stageFocused = focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = visibleSurfaceKeys.has(row.surfaceKey)}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          title={tab.title || tab.url}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visible={stageVisible}
          otherTasks={timeline.tasksForTab(tab.uid)}
          removeLabel={copyPlain("browser.sidebar.close_tab")}
          onOpen={(e: MouseEvent) => {
            onSelectTab(tab.uid, e.shiftKey);
            exitSidebarToStage();
          }}
          onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
          onRemove={() => onCloseTab(tab.uid)}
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
                assignTabTarget = tab;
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
        {@const machineTooltip = [machine.label, machine.note, machine.phase].filter(Boolean).join(", ")}
        {@const rowSelected = isCursor}
        <div
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={machineHasChildren ? machineExpanded : undefined}
          data-sidebar-row={machineRowId}
          data-machine={machine.environmentId}
          class={cn(
            "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, rowSelected, isCursor),
          )}
        >
          <GutterRow depth={1} selected={rowSelected}>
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
                class="flex w-full min-w-0 items-baseline gap-1.5 text-left font-sans font-medium tracking-tight text-sidebar-foreground outline-none hover:text-foreground"
                onclick={() => toggleCollapsed(machineRowId)}
              >
                <span class="min-w-0 truncate">{machine.label}</span>
                {#if !machineExpanded && row.threadCount > 0}
                  <span
                    class="ml-auto shrink-0 rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums group-hover:opacity-0"
                  >
                    {row.threadCount}
                  </span>
                {/if}
              </button>
            </Tooltip>
          </GutterRow>
          <RowHoverActions selected={rowSelected}>
            <Tooltip label={copyPlain("browser.timeline.all_machine_settings")} side="top">
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.timeline.all_machine_settings")}
                class="size-4 text-muted-foreground hover:text-foreground"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onOpenMachineSettings(machine.environmentId);
                }}
              >
                <Icon name="settings" class="size-2.5" />
              </Button>
            </Tooltip>
          </RowHoverActions>
        </div>
      {:else if row.kind === "agent-project"}
        {@const project = row.project}
        {@const projectExpanded = row.expanded}
        {@const projectHasChildren = row.hasChildren}
        {@const projectRowId = row.id}
        {@const rowSelected = isCursor}
        <div
          role="treeitem"
          aria-selected={rowSelected}
          aria-expanded={projectHasChildren ? projectExpanded : undefined}
          data-sidebar-row={projectRowId}
          class={cn(
            "group relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, rowSelected, isCursor),
          )}
        >
          <GutterRow depth={2} selected={rowSelected}>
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
                  "flex w-full min-w-0 items-baseline gap-1.5 text-left font-sans tracking-tight outline-none hover:text-foreground",
                  project.threads.length > 0 ? "text-sidebar-foreground" : "text-muted-foreground",
                )}
                onclick={() => {
                  if (projectHasChildren) toggleCollapsed(projectRowId);
                }}
              >
                <span class="min-w-0 truncate">{project.title}</span>
                {#if !projectExpanded && project.threads.length > 0}
                  <span
                    class="ml-auto shrink-0 rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums"
                  >
                    {project.threads.length}
                  </span>
                {/if}
              </button>
            </Tooltip>
          </GutterRow>
        </div>
      {:else if row.kind === "agent-thread"}
        {@const thread = row.thread}
        {@const stageFocused = focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = visibleSurfaceKeys.has(row.surfaceKey)}
        {@const rowSelected = isCursor || stageFocused || (sidebarFocused && stageVisible)}
        {@const editing = editingTarget?.rowId === row.id ? editingTarget : null}
        {@const otherTasks = timeline.tasksForAgent(thread.environmentId, thread.threadId)}
        {@const visual = agentStatusVisual(thread.status)}
        {@const question = !thread.archived && thread.status === "input" ? (thread.questionPreview ?? null) : null}
        {@const hasGlyph = showStatusGlyph(thread.status, thread.archived)}
        <div
          role="treeitem"
          aria-selected={rowSelected}
          data-sidebar-row={row.id}
          class={cn(
            "group/row relative flex items-start gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, rowSelected, isCursor),
            rowSelected
              ? "font-medium text-foreground"
              : thread.archived
                ? "text-muted-foreground hover:text-foreground"
                : visual.emphasis === "strong"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
          )}
        >
          <GutterRow depth={row.depth} selected={rowSelected}>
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
                  onOpenAgentThread(thread.environmentId, thread.threadId, e.shiftKey);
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
          </GutterRow>
          {#if stageVisible && !rowSelected}
            <span
              class="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/60 group-hover/row:opacity-0"
              aria-label={copyPlain("browser.multiplex.visible_in_pane")}
            ></span>
          {/if}
          {#if otherTasks.length > 0}
            <span
              class="mt-1.5 flex shrink-0 items-center gap-0.5 group-hover/row:opacity-0"
              aria-label={otherTasks.map((o) => o.name).join(", ")}
            >
              {#each otherTasks.slice(0, 3) as other (other.id)}
                <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
              {/each}
            </span>
          {/if}
          {#if !editing}
            <RowHoverActions group="row" selected={rowSelected}>
              <Tooltip label={copyPlain("browser.multiplex.open_in_split")} shortcut="⇧Click" side="top">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  tabindex={-1}
                  aria-label={copyPlain("browser.multiplex.open_in_split")}
                  class="size-4 text-muted-foreground hover:text-foreground"
                  onclick={(e: MouseEvent) => {
                    e.stopPropagation();
                    onSplitSurface({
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
                  if (thread.archived) onUnarchiveAgentThread(thread.environmentId, thread.threadId);
                  else onArchiveAgentThread(thread.environmentId, thread.threadId);
                }}
              >
                <Icon name={thread.archived ? "archive-restore" : "archive"} class="size-2.5" />
              </Button>
            </RowHoverActions>
          {/if}
        </div>
      {:else if row.kind === "agent-more"}
        {@const moreProjectKey = row.projectKey}
        {@const moreExpanded = row.expanded}
        <div
          role="treeitem"
          aria-selected={isCursor}
          data-sidebar-row={row.id}
          class={cn(
            "relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, isCursor, isCursor),
          )}
        >
          <GutterRow depth={3} selected={isCursor}>
            {#snippet mark()}
              <Bullet
                plain
                folded={!moreExpanded}
                mark={isCursor ? "focused" : undefined}
                ontoggle={() => toggleMoreProject(moreProjectKey)}
              />
            {/snippet}
            <button
              type="button"
              tabindex={-1}
              class="block w-full truncate text-left font-sans tracking-tight text-muted-foreground outline-none hover:text-foreground"
              onclick={() => toggleMoreProject(moreProjectKey)}
            >
              {#if moreExpanded}
                <Copy id="browser.timeline.all_show_less" />
              {:else}
                <Copy id="browser.timeline.all_show_more" params={{ count: row.hiddenCount }} />
              {/if}
            </button>
          </GutterRow>
        </div>
      {:else if row.kind === "agent-archived-toggle"}
        {@const archProjectKey = row.projectKey}
        {@const archExpanded = row.expanded}
        <div
          role="treeitem"
          aria-selected={isCursor}
          aria-expanded={archExpanded}
          data-sidebar-row={row.id}
          class={cn(
            "relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, isCursor, isCursor),
          )}
        >
          <GutterRow depth={3} selected={isCursor}>
            {#snippet mark()}
              <Bullet
                plain
                folded={!archExpanded}
                mark={isCursor ? "focused" : undefined}
                ontoggle={() => toggleArchivedProject(archProjectKey)}
              />
            {/snippet}
            <button
              type="button"
              tabindex={-1}
              class="flex w-full min-w-0 items-baseline gap-1.5 text-left font-sans tracking-tight text-muted-foreground outline-none hover:text-foreground"
              onclick={() => toggleArchivedProject(archProjectKey)}
            >
              <span class="truncate"><Copy id="browser.timeline.all_archived" /></span>
              {#if !archExpanded && row.count > 0}
                <span
                  class="ml-auto shrink-0 rounded-sm bg-muted px-1 font-sans text-3xs font-normal text-muted-foreground tabular-nums"
                >
                  {row.count}
                </span>
              {/if}
            </button>
          </GutterRow>
        </div>
      {:else if row.kind === "terminal"}
        {@const stageFocused = focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = visibleSurfaceKeys.has(row.surfaceKey)}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          title={row.terminal.title}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visible={stageVisible}
          otherTasks={timeline.tasksForTerminal(
            row.terminal.environmentId,
            row.terminal.threadId,
            row.terminal.terminalId,
          )}
          removeLabel={copyPlain("browser.timeline.all_close_terminal")}
          onOpen={(e: MouseEvent) => {
            onOpenTerminal(
              {
                environmentId: row.terminal.environmentId,
                threadId: row.terminal.threadId,
                terminalId: row.terminal.terminalId,
                cwd: row.terminal.cwd,
              },
              e.shiftKey,
            );
            exitSidebarToStage();
          }}
          onSplit={() =>
            onSplitSurface({
              kind: "terminal",
              environmentId: row.terminal.environmentId,
              threadId: row.terminal.threadId,
              terminalId: row.terminal.terminalId,
              cwd: row.terminal.cwd,
            })}
          onRemove={() => onCloseTerminal(row.terminal)}
        >
          {#snippet leading()}
            <Icon name="terminal" class="size-3 shrink-0 text-muted-foreground" />
          {/snippet}
        </TimelineItemRow>
      {:else if row.kind === "canvas"}
        {@const stageFocused = focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = visibleSurfaceKeys.has(row.surfaceKey)}
        {@const editing = editingTarget?.rowId === row.id ? editingTarget : null}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          title={row.board.title}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visible={stageVisible}
          {editing}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          onEditMode={(m: VimMode) => (editVimMode = m)}
          otherTasks={timeline.tasksForCanvas(row.board.id)}
          onOpen={(e: MouseEvent) => {
            onOpenCanvasBoard(row.board.id, e.shiftKey);
            exitSidebarToStage();
          }}
          onSplit={() => onSplitSurface({ kind: "canvas", boardId: row.board.id })}
        >
          {#snippet leading()}
            <Icon name="pen" class="size-3 shrink-0 text-muted-foreground" />
          {/snippet}
        </TimelineItemRow>
      {:else if row.kind === "outliner"}
        {@const stageFocused = focusedSurfaceKey === row.surfaceKey}
        {@const stageVisible = visibleSurfaceKeys.has(row.surfaceKey)}
        <TimelineItemRow
          rowId={row.id}
          depth={1}
          title={row.thread.title}
          selected={isCursor || stageFocused || (sidebarFocused && stageVisible)}
          focused={isCursor}
          visible={stageVisible}
          otherTasks={timeline.tasksForOutliner(row.thread.id)}
          onOpen={(e: MouseEvent) => {
            onOpenOutlinerThread(row.thread.id, e.shiftKey);
            exitSidebarToStage();
          }}
          onSplit={() => onSplitSurface({ kind: "outliner", threadId: row.thread.id })}
        >
          {#snippet leading()}
            <Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />
          {/snippet}
        </TimelineItemRow>
      {:else}
        {@const moreSection = row.section}
        {@const moreExpanded = row.expanded}
        <div
          role="treeitem"
          aria-selected={isCursor}
          data-sidebar-row={row.id}
          class={cn(
            "relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors",
            rowTint(null, isCursor, isCursor),
          )}
        >
          <GutterRow depth={1} selected={isCursor}>
            {#snippet mark()}
              <Bullet
                plain
                folded={!moreExpanded}
                mark={isCursor ? "focused" : undefined}
                ontoggle={() => toggleMoreSection(moreSection)}
              />
            {/snippet}
            <button
              type="button"
              tabindex={-1}
              class="block w-full truncate text-left font-sans tracking-tight text-muted-foreground outline-none hover:text-foreground"
              onclick={() => toggleMoreSection(moreSection)}
            >
              {#if moreExpanded}
                <Copy id="browser.timeline.all_show_less" />
              {:else}
                <Copy id="browser.timeline.all_show_more" params={{ count: row.hiddenCount }} />
              {/if}
            </button>
          </GutterRow>
        </div>
      {/if}
    {/each}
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

{#if assignTabTarget}
  {@const tabTarget = assignTabTarget}
  <TabTaskMenu
    tab={tabTarget}
    tasks={timeline.state.tasks}
    onToggleTask={(taskId: string) => timeline.toggleTabTask(taskId, tabTarget.uid)}
    onCloseTabEverywhere={() => {
      onCloseTab(tabTarget.uid);
      assignTabTarget = null;
      void tick().then(() => focusTree());
    }}
    onClose={() => {
      assignTabTarget = null;
      void tick().then(() => focusTree());
    }}
  />
{/if}
