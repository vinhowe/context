<script lang="ts">
  // Context Task Manager (#tasks, main/task-manager-window.ts): compact Chrome-style process
  // inspector with macOS phys_footprint, CDP JS heap/DOM/listener leak signals, Level 3 Context
  // shell breakdown, and Level 4 GC / allocation sampling / heap snapshots.
  import { onMount } from "svelte";
  import { Copy, setCopyStore } from "@context/dev-review";
  import { Badge, Button, Icon, Tooltip, cn, type IconName } from "@context/ui";
  import {
    filterProcessRows,
    formatCompactCount,
    formatCpuPct,
    formatGrowthRate,
    formatMemKb,
    sortProcessRows,
    type AllocationSampleReport,
    type ProcessRow,
    type ShellSurfaceItem,
    type TaskFilterCategory,
    type TaskManagerAction,
    type TaskManagerSnapshot,
    type TaskProcessKind,
    type TaskSortField,
  } from "$shared/task-manager";
  import { copyPlain, copyStore, draftPlaceholder } from "./copy";
  import Sparkline from "./Sparkline.svelte";

  setCopyStore(copyStore);
  document.title = "Task Manager";

  let snapshot = $state<TaskManagerSnapshot | null>(null);
  let paused = $state(false);
  let category = $state<TaskFilterCategory>("all");
  let query = $state("");
  let sortField = $state<TaskSortField>("footprint");
  let sortDir = $state<"asc" | "desc">("desc");
  let selectedKey = $state<string | null>(null);
  let expandedKeys = $state<Record<string, boolean>>({ context: true });
  let busyAction = $state<string | null>(null);
  let statusBanner = $state<{ tone: "ok" | "error"; text: string; path?: string } | null>(null);
  let dismissedReportAt = $state<number>(0);
  let searchEl = $state<HTMLInputElement | null>(null);

  const visibleRows = $derived.by(() => {
    if (!snapshot) return [];
    const filtered = filterProcessRows(snapshot.processes, category, query);
    return sortProcessRows(filtered, sortField, sortDir);
  });

  const maxFootprintKb = $derived(visibleRows.reduce((max, r) => (r.footprintKb > max ? r.footprintKb : max), 1));

  const selectedRow = $derived<ProcessRow | null>(
    visibleRows.find((r) => r.key === selectedKey) ?? visibleRows[0] ?? null,
  );

  const activeAllocReport = $derived<AllocationSampleReport | null>(
    snapshot?.lastAllocReport && snapshot.lastAllocReport.finishedAt > dismissedReportAt
      ? snapshot.lastAllocReport
      : null,
  );

  const isSamplingSelected = $derived(Boolean(selectedRow && snapshot?.activeSamplingPid === selectedRow.pid));

  const isSamplingAny = $derived(snapshot?.activeSamplingPid !== null && snapshot?.activeSamplingPid !== undefined);

  const CATEGORIES: readonly { id: TaskFilterCategory; copyId: string }[] = [
    { id: "all", copyId: "sidebar.task_manager.filter_all" },
    { id: "app", copyId: "sidebar.task_manager.filter_app" },
    { id: "tabs", copyId: "sidebar.task_manager.filter_tabs" },
    { id: "extensions", copyId: "sidebar.task_manager.filter_extensions" },
    { id: "leaks", copyId: "sidebar.task_manager.filter_leaks" },
  ];

  function kindIcon(kind: TaskProcessKind): IconName {
    if (kind === "main" || kind === "context") return "context";
    if (kind === "gpu") return "cpu";
    if (kind === "utility") return "network";
    if (kind === "sidebar") return "panel-left";
    if (kind === "writing" || kind === "popout" || kind === "live-frame") return "app-window";
    if (kind === "tab" || kind === "subframe") return "globe";
    if (kind === "devtools" || kind === "sidecar") return "terminal";
    if (kind === "extension") return "puzzle";
    if (kind === "task-manager") return "gauge";
    return "memory";
  }

  function shellItemIcon(id: ShellSurfaceItem["id"]): IconName {
    if (id === "canvas") return "layers";
    if (id === "agents") return "bot";
    if (id === "terminals") return "terminal";
    if (id === "outliner") return "list-tree";
    return "app-window";
  }

  function hasChildren(row: ProcessRow): boolean {
    return (row.shellItems?.length ?? 0) > 0 || (row.sharedTitles?.length ?? 0) > 0;
  }

  function isExpanded(row: ProcessRow): boolean {
    const key = row.kind === "context" ? "context" : row.key;
    return Boolean(expandedKeys[key]);
  }

  function toggleExpand(row: ProcessRow): void {
    const key = row.kind === "context" ? "context" : row.key;
    expandedKeys = { ...expandedKeys, [key]: !expandedKeys[key] };
  }

  function toggleSort(field: TaskSortField): void {
    if (sortField === field) sortDir = sortDir === "desc" ? "asc" : "desc";
    else {
      sortField = field;
      sortDir = field === "title" ? "asc" : "desc";
    }
  }

  function moveSelection(delta: number): void {
    if (visibleRows.length === 0) return;
    const idx = selectedRow ? visibleRows.findIndex((r) => r.key === selectedRow.key) : -1;
    const next = idx < 0 ? 0 : Math.max(0, Math.min(visibleRows.length - 1, idx + delta));
    const target = visibleRows[next];
    if (target) selectedKey = target.key;
  }

  async function runAction(label: string, action: TaskManagerAction): Promise<void> {
    if (busyAction) return;
    busyAction = label;
    try {
      const res = await window.sidebar.taskManagerAction(action);
      if (action.kind === "set-deep-metrics" || action.kind === "reveal-file" || action.kind === "focus") {
        if (!res.ok && res.message) statusBanner = { tone: "error", text: res.message };
        return;
      }
      if (res.ok) {
        if (action.kind === "gc" && res.freedKb !== undefined) {
          statusBanner = {
            tone: "ok",
            text: res.freedKb > 0 ? `GC freed ${formatMemKb(res.freedKb)}` : "GC finished, 0 KB freed",
          };
        } else if (action.kind === "snapshot" && res.savedPath) {
          const size = res.sizeKb ? ` (${formatMemKb(res.sizeKb)})` : "";
          statusBanner = { tone: "ok", text: `Saved heap snapshot${size}`, path: res.savedPath };
        } else if (res.message) {
          statusBanner = { tone: "ok", text: res.message, ...(res.savedPath ? { path: res.savedPath } : {}) };
        }
      } else {
        statusBanner = { tone: "error", text: res.message ?? "Action failed." };
      }
    } catch (e) {
      statusBanner = { tone: "error", text: e instanceof Error ? e.message : String(e) };
    } finally {
      busyAction = null;
    }
  }

  async function refreshNow(): Promise<void> {
    snapshot = await window.sidebar.taskManagerRefresh();
  }

  function handleKeydown(e: KeyboardEvent): void {
    const activeEl = document.activeElement;
    const inInput = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;
    if (inInput) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (query) query = "";
        searchEl?.blur();
      } else if (e.key === "Enter") {
        e.preventDefault();
        searchEl?.blur();
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "j" || e.key === "ArrowDown") {
      e.preventDefault();
      moveSelection(1);
    } else if (e.key === "k" || e.key === "ArrowUp") {
      e.preventDefault();
      moveSelection(-1);
    } else if (e.key === "/") {
      e.preventDefault();
      searchEl?.focus();
    } else if (e.key === "Enter" && selectedRow && hasChildren(selectedRow)) {
      e.preventDefault();
      toggleExpand(selectedRow);
    } else if (e.key === "p") {
      e.preventDefault();
      paused = !paused;
    } else if (e.key === "r") {
      e.preventDefault();
      void refreshNow();
    } else if (e.key === "g" && selectedRow?.canGc) {
      e.preventDefault();
      void runAction("gc", { kind: "gc", pid: selectedRow.pid, webContentsId: selectedRow.webContentsId });
    } else if (e.key === "s" && selectedRow?.canSnapshot) {
      e.preventDefault();
      void runAction("snapshot", {
        kind: "snapshot",
        pid: selectedRow.pid,
        webContentsId: selectedRow.webContentsId,
        title: selectedRow.title,
      });
    } else if (e.key === "x" && selectedRow?.canKill) {
      e.preventDefault();
      void runAction("kill", {
        kind: "kill",
        pid: selectedRow.pid,
        webContentsId: selectedRow.webContentsId,
        tabUid: selectedRow.tabUid,
      });
    } else if (e.key === "Escape" || e.key === "q") {
      e.preventDefault();
      window.close();
    }
  }

  onMount(() => {
    window.sidebar.onTaskManagerSnapshot((next) => {
      if (!paused) snapshot = next;
    });
    void window.sidebar.taskManagerGet().then((initial) => {
      snapshot = initial;
    });
  });
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet sortHeader(field: TaskSortField, copyId: string, align: "left" | "right" = "right")}
  <button
    type="button"
    class={cn(
      "inline-flex w-full cursor-pointer items-center gap-0.5 text-2xs font-medium tracking-tight transition-colors select-none",
      align === "right" ? "justify-end" : "justify-start",
      sortField === field ? "text-foreground" : "text-muted-foreground hover:text-foreground",
    )}
    onclick={() => toggleSort(field)}
  >
    <span><Copy id={copyId} /></span>
    {#if sortField === field}
      <Icon name={sortDir === "desc" ? "chevron-down" : "chevron-up"} class="size-2.5 shrink-0" />
    {/if}
  </button>
{/snippet}

<div class="flex h-screen w-screen flex-col overflow-clip bg-background text-xs text-foreground select-none">
  <!-- Titlebar -->
  <header
    class="drag-region flex h-10 shrink-0 items-center gap-2 border-b border-border bg-background pr-3"
    style:padding-left="var(--desktop-window-controls-inset, 12px)"
  >
    <div class="flex min-w-0 items-center gap-1.5">
      <Icon name="context" class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="shrink-0 text-xs font-semibold tracking-tight">
        <Copy id="sidebar.task_manager.title" />
      </span>
      {#if snapshot}
        <div class="flex items-center gap-1 text-2xs tabular-nums" data-no-drag>
          <Badge variant="secondary" class="font-medium text-foreground">
            {formatMemKb(snapshot.totalFootprintKb)}
          </Badge>
          <Badge variant="secondary" class="text-muted-foreground">
            {copyPlain("sidebar.stats.app_processes", { count: snapshot.processCount })}
          </Badge>
          <Badge variant="secondary" class="text-muted-foreground">
            {formatCpuPct(snapshot.totalCpuPct)}
          </Badge>
          {#if snapshot.leakSuspectCount > 0}
            <button type="button" class="cursor-pointer" onclick={() => (category = "leaks")}>
              <Badge variant="destructive" class="gap-1">
                <Icon name="alert-triangle" class="size-2.5" />
                <Copy id="sidebar.stats.leaks_badge" params={{ count: snapshot.leakSuspectCount }} />
              </Badge>
            </button>
          {/if}
          {#if snapshot.orphanedCrashpadCount > 0}
            <Button
              variant="outline"
              size="xs"
              class="h-5 gap-1 px-1.5 text-3xs text-warning"
              disabled={busyAction !== null}
              onclick={() => void runAction("cleanup", { kind: "cleanup-crashpads" })}
            >
              <Copy id="sidebar.task_manager.orphan_crashpads" params={{ count: snapshot.orphanedCrashpadCount }} />
              <span class="underline"><Copy id="sidebar.task_manager.cleanup_crashpads" /></span>
            </Button>
          {/if}
        </div>
      {/if}
    </div>

    <div class="ml-auto flex shrink-0 items-center gap-1" data-no-drag>
      <div class="relative flex items-center">
        <Icon name="search" class="pointer-events-none absolute left-2 size-3 text-muted-foreground" />
        <input
          bind:this={searchEl}
          bind:value={query}
          type="text"
          spellcheck="false"
          aria-label={copyPlain("sidebar.task_manager.search_placeholder")}
          placeholder={copyPlain("sidebar.task_manager.search_placeholder")}
          class={cn(
            "h-6 w-44 rounded-control border border-border bg-muted/40 pr-6 pl-6.5 text-2xs text-foreground transition-colors outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/25",
            draftPlaceholder("sidebar.task_manager.search_placeholder"),
          )}
        />
        {#if query}
          <button
            type="button"
            aria-label={copyPlain("sidebar.task_manager.clear_filter")}
            class="absolute right-1.5 inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
            onclick={() => (query = "")}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        {/if}
      </div>

      <Tooltip label={copyPlain("sidebar.task_manager.deep_metrics_title")} side="bottom" align="end">
        <Button
          variant={snapshot?.deepMetricsEnabled ? "secondary" : "ghost"}
          size="xs"
          class={cn("h-6 px-2 text-2xs", !snapshot?.deepMetricsEnabled && "text-muted-foreground")}
          onclick={() =>
            void runAction("deep", { kind: "set-deep-metrics", enabled: !(snapshot?.deepMetricsEnabled ?? true) })}
        >
          <Icon name="activity" class="size-3" />
          <Copy id="sidebar.task_manager.deep_metrics" />
        </Button>
      </Tooltip>

      <Button
        variant={paused ? "secondary" : "ghost"}
        size="xs"
        class={cn("h-6 px-2 text-2xs", !paused && "text-muted-foreground")}
        onclick={() => (paused = !paused)}
      >
        <Icon name={paused ? "play" : "pause"} class="size-3" />
        <Copy id={paused ? "sidebar.task_manager.resume" : "sidebar.task_manager.pause"} />
      </Button>

      <Tooltip label={copyPlain("sidebar.task_manager.refresh")} side="bottom" align="end">
        <Button variant="ghost" size="icon-xs" class="size-6 text-muted-foreground" onclick={() => void refreshNow()}>
          <Icon name="refresh" class="size-3" />
        </Button>
      </Tooltip>
    </div>
  </header>

  <!-- Filter bar -->
  <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1">
    <div class="flex items-center gap-0.5">
      {#each CATEGORIES as cat (cat.id)}
        {@const active = category === cat.id}
        {@const leakCount = cat.id === "leaks" ? (snapshot?.leakSuspectCount ?? 0) : 0}
        <button
          type="button"
          class={cn(
            "inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-control px-2 text-2xs transition-colors",
            active
              ? "bg-secondary font-medium text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
          onclick={() => (category = cat.id)}
        >
          <Copy id={cat.copyId} />
          {#if leakCount > 0}
            <span class="rounded-full bg-destructive/15 px-1 text-3xs font-medium text-destructive tabular-nums">
              {leakCount}
            </span>
          {/if}
        </button>
      {/each}
    </div>

    {#if snapshot}
      <span class="text-3xs text-muted-foreground">
        <Copy
          id={snapshot.footprintSource === "phys_footprint"
            ? "sidebar.task_manager.basis_footprint"
            : "sidebar.task_manager.basis_working_set"}
        />
      </span>
    {/if}
  </div>

  <!-- Table header -->
  <div
    class="grid shrink-0 grid-cols-[minmax(0,1fr)_5.75rem_6.25rem_4.5rem_6.25rem_3.25rem_3.75rem] items-center gap-2 border-b border-border bg-background px-3 py-1.5"
  >
    {@render sortHeader("title", "sidebar.task_manager.col_process", "left")}
    {@render sortHeader("footprint", "sidebar.task_manager.col_memory")}
    {@render sortHeader("growth", "sidebar.task_manager.col_trend")}
    {@render sortHeader("heap", "sidebar.task_manager.col_heap")}
    {@render sortHeader("listeners", "sidebar.task_manager.col_dom")}
    {@render sortHeader("cpu", "sidebar.task_manager.col_cpu")}
    {@render sortHeader("pid", "sidebar.task_manager.col_pid")}
  </div>

  <!-- Process rows -->
  <div class="scroll-quiet min-h-0 flex-1 overflow-y-auto">
    {#if !snapshot}
      <div class="grid h-full place-items-center text-xs text-muted-foreground">
        <Copy id="sidebar.task_manager.loading" />
      </div>
    {:else if visibleRows.length === 0}
      <div class="grid h-full place-items-center text-xs text-muted-foreground">
        <Copy id="sidebar.task_manager.empty" />
      </div>
    {:else}
      <div role="listbox" aria-label={copyPlain("sidebar.task_manager.title")} class="divide-y divide-border/50">
        {#each visibleRows as row (row.key)}
          {@const selected = selectedRow?.key === row.key}
          {@const expandable = hasChildren(row)}
          {@const expanded = expandable && isExpanded(row)}
          {@const barPct = Math.min(100, Math.max(2, (row.footprintKb / maxFootprintKb) * 100))}
          {@const sparkVals = row.samples.map((s) => s.footprintKb)}
          {@const sparkTone =
            row.leakLevel === "likely"
              ? "text-destructive"
              : row.leakLevel === "watch"
                ? "text-warning"
                : "text-muted-foreground"}
          <div
            class={cn(
              "relative flex items-center text-2xs transition-colors",
              selected ? "bg-secondary/80" : "hover:bg-muted/40",
              row.isSelf && "opacity-70",
            )}
          >
            {#if expandable}
              <button
                type="button"
                aria-label={copyPlain("sidebar.task_manager.toggle_breakdown")}
                class="absolute left-3 z-10 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                onclick={() => toggleExpand(row)}
              >
                <Icon name={expanded ? "chevron-down" : "chevron-right"} class="size-2.5" />
              </button>
            {/if}
            <button
              type="button"
              role="option"
              aria-selected={selected}
              class="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_5.75rem_6.25rem_4.5rem_6.25rem_3.25rem_3.75rem] items-center gap-2 px-3 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:ring-inset"
              onclick={() => (selectedKey = row.key)}
              ondblclick={() => {
                if (row.canFocus) {
                  void runAction("focus", {
                    kind: "focus",
                    webContentsId: row.webContentsId,
                    tabUid: row.tabUid,
                    processKind: row.kind,
                  });
                } else if (expandable) {
                  toggleExpand(row);
                }
              }}
            >
              <!-- Process label -->
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="size-4 shrink-0"></span>
                <Icon name={kindIcon(row.kind)} class="size-3.5 shrink-0 text-muted-foreground" />
                <div class="min-w-0 flex-1">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate font-medium text-foreground">{row.title}</span>
                    {#if row.isSelf}
                      <Badge variant="outline" class="h-4 px-1 text-3xs text-muted-foreground">
                        <Copy id="sidebar.task_manager.self_tag" />
                      </Badge>
                    {/if}
                    {#if row.leakLevel !== "none" && row.leakReason}
                      <span
                        class={cn(
                          "shrink-0 rounded-sm px-1 py-0.25 text-3xs font-medium tabular-nums",
                          row.leakLevel === "likely"
                            ? "bg-destructive/15 text-destructive"
                            : "bg-warning/15 text-warning",
                        )}
                      >
                        {row.leakReason}
                      </span>
                    {/if}
                    {#if snapshot.activeSamplingPid === row.pid}
                      <span class="shrink-0 rounded-sm bg-primary/15 px-1 py-0.25 text-3xs font-medium text-primary">
                        <Copy id="sidebar.task_manager.sampling_badge" />
                      </span>
                    {/if}
                  </div>
                  {#if row.subtitle}
                    <div class="truncate text-3xs text-muted-foreground">{row.subtitle}</div>
                  {/if}
                </div>
              </div>

              <!-- Memory footprint + micro bar -->
              <div class="flex flex-col items-end gap-0.5 tabular-nums">
                <span class="font-medium text-foreground">{formatMemKb(row.footprintKb)}</span>
                <div class="h-0.5 w-full overflow-hidden rounded-full bg-border/70">
                  <div
                    style:width="{barPct}%"
                    class={cn(
                      "h-full rounded-full",
                      row.leakLevel === "likely"
                        ? "bg-destructive"
                        : row.leakLevel === "watch"
                          ? "bg-warning"
                          : "bg-foreground/50",
                    )}
                  ></div>
                </div>
              </div>

              <!-- Trend sparkline + slope -->
              <div class="flex items-center justify-end gap-1.5 tabular-nums">
                <div class="w-9 shrink-0">
                  <Sparkline values={sparkVals} width={36} height={14} toneClass={sparkTone} />
                </div>
                <span
                  class={cn(
                    "w-12 truncate text-right text-3xs",
                    row.leakLevel === "likely"
                      ? "font-medium text-destructive"
                      : row.leakLevel === "watch"
                        ? "font-medium text-warning"
                        : "text-muted-foreground",
                  )}
                >
                  {formatGrowthRate(row.growthMbPerHr)}
                </span>
              </div>

              <!-- JS Heap -->
              <div class="text-right text-muted-foreground tabular-nums">
                {row.jsHeapUsedKb !== undefined ? formatMemKb(row.jsHeapUsedKb) : ""}
              </div>

              <!-- DOM / Listeners -->
              <div class="text-right text-muted-foreground tabular-nums">
                {#if row.devtoolsAttached}
                  <span class="rounded-sm bg-muted px-1 py-0.5 text-3xs text-muted-foreground">
                    <Copy id="sidebar.task_manager.devtools_attached" />
                  </span>
                {:else if row.domNodes !== undefined || row.jsEventListeners !== undefined}
                  <span>
                    {row.domNodes !== undefined ? formatCompactCount(row.domNodes) : ""}
                    {#if row.jsEventListeners !== undefined}
                      <span class="text-muted-foreground/50"> / </span>
                      <span class={row.leakLevel !== "none" ? "text-foreground" : ""}>
                        {formatCompactCount(row.jsEventListeners)}
                      </span>
                    {/if}
                  </span>
                {/if}
              </div>

              <!-- CPU -->
              <div
                class={cn(
                  "text-right tabular-nums",
                  row.cpuPct >= 25 ? "font-medium text-warning" : "text-muted-foreground",
                )}
              >
                {formatCpuPct(row.cpuPct)}
              </div>

              <!-- PID -->
              <div class="text-right text-3xs text-muted-foreground/75 tabular-nums">
                {row.pid}
              </div>
            </button>
          </div>

          <!-- Level 3 breakdown sub-rows (Context Shell surfaces & shared frames) -->
          {#if expanded && row.shellItems}
            {#each row.shellItems as item (item.id)}
              <div
                class="grid grid-cols-[minmax(0,1fr)_5.75rem_6.25rem_4.5rem_6.25rem_3.25rem_3.75rem] items-center gap-2 bg-muted/25 px-3 py-1 text-3xs text-muted-foreground"
              >
                <div class="flex min-w-0 items-center gap-1.5 pl-6">
                  <Icon name={shellItemIcon(item.id)} class="size-3 shrink-0 opacity-75" />
                  <span class="font-medium text-foreground/85">{item.label}</span>
                  <span class="truncate">{item.detail}</span>
                  {#if item.subdetail}
                    <span class="truncate text-muted-foreground/80">({item.subdetail})</span>
                  {/if}
                </div>
                <div class="text-right font-medium text-foreground/80 tabular-nums">
                  {item.estimatedKb !== undefined ? formatMemKb(item.estimatedKb) : ""}
                </div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
                <div></div>
              </div>
            {/each}
          {/if}

          {#if expanded && row.sharedTitles}
            {#each row.sharedTitles as sharedTitle, i (`${row.key}:shared:${i}`)}
              <div class="flex items-center gap-1.5 bg-muted/20 py-1 pr-3 pl-9 text-3xs text-muted-foreground">
                <Icon name="globe" class="size-3 shrink-0 opacity-65" />
                <span class="truncate">{sharedTitle}</span>
              </div>
            {/each}
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  <!-- Level 4: Allocation Sampling Hotspots (collapsible when a report is ready) -->
  {#if activeAllocReport}
    <div class="shrink-0 border-t border-border bg-muted/25 px-3 py-2">
      <div class="mb-1.5 flex items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2 text-2xs">
          <Icon name="activity" class="size-3.5 shrink-0 text-primary" />
          <span class="font-semibold text-foreground"><Copy id="sidebar.task_manager.alloc_title" /></span>
          <span class="truncate text-muted-foreground">
            <Copy
              id="sidebar.task_manager.alloc_summary"
              params={{
                title: activeAllocReport.processTitle,
                amount: formatMemKb(activeAllocReport.totalAllocatedKb),
                seconds: (activeAllocReport.durationMs / 1000).toFixed(1),
              }}
            />
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          {#if activeAllocReport.savedPath}
            <Button
              variant="outline"
              size="xs"
              class="h-5.5 px-2 text-3xs"
              onclick={() => void runAction("reveal", { kind: "reveal-file", path: activeAllocReport.savedPath ?? "" })}
            >
              <Icon name="folder-open" class="size-3" />
              <Copy id="sidebar.task_manager.action_reveal" />
            </Button>
          {/if}
          <Button
            variant="ghost"
            size="icon-xs"
            class="size-5.5 text-muted-foreground"
            onclick={() => (dismissedReportAt = activeAllocReport.finishedAt)}
          >
            <Icon name="x" class="size-3" />
          </Button>
        </div>
      </div>

      {#if activeAllocReport.hotspots.length === 0}
        <div class="text-2xs text-muted-foreground"><Copy id="sidebar.task_manager.alloc_empty" /></div>
      {:else}
        <div class="scroll-quiet flex max-h-28 flex-col gap-0.5 overflow-y-auto text-3xs tabular-nums">
          {#each activeAllocReport.hotspots as spot, idx (`${spot.functionName}:${spot.url}:${spot.lineNumber}:${idx}`)}
            <div class="flex items-center justify-between gap-2 rounded-sm px-1.5 py-0.5 hover:bg-muted/60">
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="truncate font-medium text-foreground">{spot.functionName}</span>
                {#if spot.url}
                  <span class="truncate text-muted-foreground">
                    {spot.url.split("/").pop()}:{spot.lineNumber}
                  </span>
                {/if}
              </div>
              <span class="shrink-0 font-medium text-foreground">{formatMemKb(spot.selfKb)}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <!-- Bottom Inspector + Level 4 Action Bar -->
  <div class="flex shrink-0 flex-col gap-1.5 border-t border-border bg-card/60 px-3 py-2">
    {#if statusBanner}
      <div
        class={cn(
          "flex items-center justify-between gap-2 rounded-control px-2 py-1 text-2xs",
          statusBanner.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-secondary/80 text-foreground",
        )}
      >
        <span class="min-w-0 truncate">{statusBanner.text}</span>
        <div class="flex shrink-0 items-center gap-1">
          {#if statusBanner.path}
            <Button
              variant="outline"
              size="xs"
              class="h-5 px-1.5 text-3xs"
              onclick={() => void runAction("reveal", { kind: "reveal-file", path: statusBanner?.path ?? "" })}
            >
              <Icon name="folder-open" class="size-2.5" />
              <Copy id="sidebar.task_manager.action_reveal" />
            </Button>
          {/if}
          <button
            type="button"
            class="inline-flex size-4 cursor-pointer items-center justify-center rounded-sm opacity-70 hover:opacity-100"
            onclick={() => (statusBanner = null)}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        </div>
      </div>
    {/if}

    {#if selectedRow}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs tabular-nums">
          <span class="max-w-44 truncate font-semibold text-foreground">{selectedRow.title}</span>
          <span class="text-muted-foreground">
            <Copy
              id="sidebar.task_manager.detail_rss_peak"
              params={{ rss: formatMemKb(selectedRow.workingSetKb), peak: formatMemKb(selectedRow.peakKb) }}
            />
          </span>
          {#if selectedRow.jsHeapTotalKb !== undefined}
            <span class="text-muted-foreground">
              <Copy
                id="sidebar.task_manager.detail_heap"
                params={{ used: formatMemKb(selectedRow.jsHeapUsedKb), total: formatMemKb(selectedRow.jsHeapTotalKb) }}
              />
            </span>
          {/if}
          {#if selectedRow.externalKb !== undefined}
            <span class="text-muted-foreground">
              <Copy
                id="sidebar.task_manager.detail_external"
                params={{
                  external: formatMemKb(selectedRow.externalKb),
                  buffers: formatMemKb(selectedRow.arrayBuffersKb),
                }}
              />
            </span>
          {/if}
          {#if selectedRow.blinkAllocatedKb !== undefined}
            <span class="text-muted-foreground">
              <Copy
                id="sidebar.task_manager.detail_blink"
                params={{ amount: formatMemKb(selectedRow.blinkAllocatedKb) }}
              />
            </span>
          {/if}
          {#if selectedRow.documents !== undefined}
            <span class="text-muted-foreground">
              <Copy id="sidebar.task_manager.detail_docs" params={{ count: selectedRow.documents }} />
            </span>
          {/if}
        </div>

        <div class="flex shrink-0 items-center gap-1">
          {#if selectedRow.canFocus}
            <Button
              variant="outline"
              size="xs"
              disabled={busyAction !== null}
              onclick={() =>
                void runAction("focus", {
                  kind: "focus",
                  webContentsId: selectedRow.webContentsId,
                  tabUid: selectedRow.tabUid,
                  processKind: selectedRow.kind,
                })}
            >
              <Icon name="external-link" class="size-3" />
              <Copy id="sidebar.task_manager.action_focus" />
            </Button>
          {/if}

          {#if selectedRow.canGc}
            <Button
              variant="outline"
              size="xs"
              disabled={busyAction !== null}
              onclick={() =>
                void runAction("gc", {
                  kind: "gc",
                  pid: selectedRow.pid,
                  webContentsId: selectedRow.webContentsId,
                })}
            >
              <Icon name="rotate-ccw" class="size-3" />
              <Copy id="sidebar.task_manager.action_gc" />
            </Button>
          {/if}

          {#if selectedRow.canSampleAlloc}
            {#if isSamplingSelected}
              <Button
                variant="secondary"
                size="xs"
                disabled={busyAction !== null}
                onclick={() => void runAction("sample-stop", { kind: "sample-stop" })}
              >
                <Icon name="square" class="size-3" />
                <Copy id="sidebar.task_manager.action_stop_sample" />
              </Button>
            {:else}
              <Button
                variant="outline"
                size="xs"
                disabled={busyAction !== null || isSamplingAny}
                onclick={() =>
                  void runAction("sample-start", {
                    kind: "sample-start",
                    pid: selectedRow.pid,
                    webContentsId: selectedRow.webContentsId,
                    title: selectedRow.title,
                  })}
              >
                <Icon name="activity" class="size-3" />
                <Copy id="sidebar.task_manager.action_sample" />
              </Button>
            {/if}
          {/if}

          {#if selectedRow.canSnapshot}
            <Button
              variant="outline"
              size="xs"
              disabled={busyAction !== null}
              onclick={() =>
                void runAction("snapshot", {
                  kind: "snapshot",
                  pid: selectedRow.pid,
                  webContentsId: selectedRow.webContentsId,
                  title: selectedRow.title,
                })}
            >
              <Icon name="camera" class="size-3" />
              <Copy id="sidebar.task_manager.action_snapshot" />
            </Button>
          {/if}

          {#if selectedRow.canReload && selectedRow.webContentsId !== undefined}
            <Button
              variant="outline"
              size="xs"
              disabled={busyAction !== null}
              onclick={() =>
                void runAction("reload", { kind: "reload", webContentsId: selectedRow.webContentsId ?? 0 })}
            >
              <Icon name="refresh" class="size-3" />
              <Copy id="sidebar.task_manager.action_reload" />
            </Button>
          {/if}

          {#if selectedRow.canKill}
            <Button
              variant="destructive"
              size="xs"
              disabled={busyAction !== null}
              onclick={() =>
                void runAction("kill", {
                  kind: "kill",
                  pid: selectedRow.pid,
                  webContentsId: selectedRow.webContentsId,
                  tabUid: selectedRow.tabUid,
                })}
            >
              <Icon name="power" class="size-3" />
              <Copy id="sidebar.task_manager.action_end" />
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <!-- Quiet vim footer -->
  <footer
    class="flex h-6 shrink-0 items-center justify-between border-t border-border bg-background px-3 text-3xs text-muted-foreground"
  >
    <div class="flex items-center gap-3">
      <span><Copy id="sidebar.task_manager.hint_move" /></span>
      <span><Copy id="sidebar.task_manager.hint_filter" /></span>
      <span><Copy id="sidebar.task_manager.hint_expand" /></span>
      <span><Copy id="sidebar.task_manager.hint_gc" /></span>
      <span><Copy id="sidebar.task_manager.hint_snapshot" /></span>
      <span><Copy id="sidebar.task_manager.hint_pause" /></span>
      <span><Copy id="sidebar.task_manager.hint_refresh" /></span>
      <span><Copy id="sidebar.task_manager.hint_end" /></span>
      <span><Copy id="sidebar.task_manager.hint_close" /></span>
    </div>
    {#if paused}
      <span class="font-medium text-warning"><Copy id="sidebar.task_manager.status_paused" /></span>
    {:else if snapshot}
      <span class="tabular-nums">
        <Copy id="sidebar.task_manager.status_updated" params={{ time: new Date(snapshot.at).toLocaleTimeString() }} />
      </span>
    {/if}
  </footer>
</div>
