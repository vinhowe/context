<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // Context Task Manager (#tasks): compact Chrome-style process inspector (Levels 1–4).
  import { onMount } from "svelte";
  import { Copy, setCopyStore } from "@context/dev-review";
  import { Badge, Button, Icon, Tooltip, cn, type IconName } from "@context/ui";
  import {
    filterProcessRows,
    formatCompactCount,
    formatCpuPct,
    formatGrowthRate,
    formatMemKb,
    rowCapabilities,
    sortProcessRows,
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

  const GRID = "grid grid-cols-[minmax(0,1fr)_5.75rem_6.25rem_4.5rem_6.25rem_3.25rem_3.75rem] items-center gap-2";
  const CATS: readonly TaskFilterCategory[] = ["all", "app", "tabs", "extensions", "leaks"];
  const COLS: readonly [TaskSortField, string, boolean][] = [
    ["title", "col_process", true],
    ["footprint", "col_memory", false],
    ["growth", "col_trend", false],
    ["heap", "col_heap", false],
    ["listeners", "col_dom", false],
    ["cpu", "col_cpu", false],
    ["pid", "col_pid", false],
  ];
  const KIND_ICON: Record<TaskProcessKind, IconName> = {
    main: "context",
    context: "context",
    gpu: "cpu",
    utility: "network",
    sidebar: "panel-left",
    writing: "app-window",
    popout: "app-window",
    "live-frame": "app-window",
    tab: "globe",
    subframe: "globe",
    devtools: "terminal",
    sidecar: "terminal",
    extension: "puzzle",
    "task-manager": "gauge",
    other: "memory",
  };
  const SHELL_ICON: Record<ShellSurfaceItem["id"], IconName> = {
    canvas: "layers",
    agents: "bot",
    terminals: "terminal",
    outliner: "list-tree",
    "live-frames": "app-window",
  };
  const TONE = {
    likely: { text: "text-destructive", badge: "bg-destructive/15 text-destructive", bar: "bg-destructive" },
    watch: { text: "text-warning", badge: "bg-warning/15 text-warning", bar: "bg-warning" },
    none: { text: "text-muted-foreground", badge: "", bar: "bg-foreground/50" },
  } as const;

  let snapshot = $state<TaskManagerSnapshot | null>(null);
  let paused = $state(false);
  let category = $state<TaskFilterCategory>("all");
  let query = $state("");
  let sortField = $state<TaskSortField>("footprint");
  let sortDir = $state<"asc" | "desc">("desc");
  let selectedKey = $state<string | null>(null);
  let expandedKeys = $state<Record<string, boolean>>({ context: true });
  let busy = $state<string | null>(null);
  let banner = $state<{ tone: "ok" | "error"; text: string; path?: string } | null>(null);
  let dismissedAt = $state(0);
  let searchEl = $state<HTMLInputElement | null>(null);

  const visibleRows = $derived(
    snapshot ? sortProcessRows(filterProcessRows(snapshot.processes, category, query), sortField, sortDir) : [],
  );
  const totals = $derived.by(() => {
    const rows = snapshot?.processes ?? [];
    const counted = rows.filter((r) => !r.isSelf);
    return {
      footprintKb: counted.reduce((a, r) => a + r.footprintKb, 0),
      cpuPct: counted.reduce((a, r) => a + r.cpuPct, 0),
      count: rows.length,
      leaks: rows.filter((r) => r.leakLevel !== "none").length,
    };
  });
  const maxKb = $derived(visibleRows.reduce((m, r) => (r.footprintKb > m ? r.footprintKb : m), 1));
  const selected = $derived<ProcessRow | null>(
    visibleRows.find((r) => r.key === selectedKey) ?? visibleRows[0] ?? null,
  );
  const allocReport = $derived(
    snapshot?.lastAllocReport && snapshot.lastAllocReport.finishedAt > dismissedAt ? snapshot.lastAllocReport : null,
  );

  const details = $derived.by(() => {
    const r = selected;
    if (!r) return [];
    const out: [string, Record<string, string | number>][] = [
      ["detail_rss_peak", { rss: formatMemKb(r.workingSetKb), peak: formatMemKb(r.peakKb) }],
    ];
    if (r.jsHeapTotalKb !== undefined)
      out.push(["detail_heap", { used: formatMemKb(r.jsHeapUsedKb), total: formatMemKb(r.jsHeapTotalKb) }]);
    if (r.externalKb !== undefined)
      out.push(["detail_external", { external: formatMemKb(r.externalKb), buffers: formatMemKb(r.arrayBuffersKb) }]);
    if (r.blinkAllocatedKb !== undefined) out.push(["detail_blink", { amount: formatMemKb(r.blinkAllocatedKb) }]);
    if (r.documents !== undefined) out.push(["detail_docs", { count: r.documents }]);
    return out;
  });

  const actions = $derived.by(() => {
    const r = selected;
    if (!r) return [];
    const c = rowCapabilities(r);
    const samplingThis = snapshot?.activeSamplingPid === r.pid;
    const samplingAny = snapshot?.activeSamplingPid !== null && snapshot?.activeSamplingPid !== undefined;
    const out: [string, IconName, string, "outline" | "secondary" | "destructive", boolean, TaskManagerAction][] = [];
    const add = (
      k: string,
      icon: IconName,
      label: string,
      act: TaskManagerAction,
      variant: "outline" | "secondary" | "destructive" = "outline",
      disabled = false,
    ) => out.push([k, icon, label, variant, disabled, act]);
    const target = { pid: r.pid, webContentsId: r.webContentsId, title: r.title };
    if (c.canFocus)
      add("focus", "external-link", "action_focus", {
        kind: "focus",
        webContentsId: r.webContentsId,
        tabUid: r.tabUid,
        processKind: r.kind,
      });
    if (c.canProfile) {
      add("gc", "rotate-ccw", "action_gc", { kind: "gc", ...target });
      if (samplingThis) add("sample-stop", "square", "action_stop_sample", { kind: "sample-stop" }, "secondary");
      else
        add("sample-start", "activity", "action_sample", { kind: "sample-start", ...target }, "outline", samplingAny);
      add("snapshot", "camera", "action_snapshot", { kind: "snapshot", ...target });
    }
    if (c.canReload && r.webContentsId !== undefined)
      add("reload", "refresh", "action_reload", { kind: "reload", webContentsId: r.webContentsId });
    if (c.canKill)
      add(
        "kill",
        "power",
        "action_end",
        { kind: "kill", pid: r.pid, webContentsId: r.webContentsId, tabUid: r.tabUid },
        "destructive",
      );
    return out;
  });

  const hasKids = (r: ProcessRow) => (r.shellItems?.length ?? 0) > 0 || (r.sharedTitles?.length ?? 0) > 0;
  const expKey = (r: ProcessRow) => (r.kind === "context" ? "context" : r.key);
  const toggleExp = (r: ProcessRow) => (expandedKeys = { ...expandedKeys, [expKey(r)]: !expandedKeys[expKey(r)] });
  const toggleSort = (f: TaskSortField) => {
    if (sortField === f) sortDir = sortDir === "desc" ? "asc" : "desc";
    else {
      sortField = f;
      sortDir = f === "title" ? "asc" : "desc";
    }
  };
  const step = (d: number) => {
    const i = selected ? visibleRows.findIndex((r) => r.key === selected.key) : -1;
    selectedKey = visibleRows[i < 0 ? 0 : Math.max(0, Math.min(visibleRows.length - 1, i + d))]?.key ?? null;
  };
  const refreshNow = async () => (snapshot = await sidebar.taskManagerRefresh());

  async function run(key: string, act: TaskManagerAction): Promise<void> {
    if (busy) return;
    busy = key;
    try {
      const res = await sidebar.taskManagerAction(act);
      if (!res.ok) banner = { tone: "error", text: res.message ?? "Action failed." };
      else if (res.message && act.kind !== "set-deep-metrics" && act.kind !== "reveal-file" && act.kind !== "focus") {
        banner = { tone: "ok", text: res.message, path: res.savedPath };
      }
    } catch (e) {
      banner = { tone: "error", text: e instanceof Error ? e.message : String(e) };
    } finally {
      busy = null;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (document.activeElement instanceof HTMLInputElement) {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        if (e.key === "Escape" && query) query = "";
        searchEl?.blur();
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const r = selected;
    const trig = (k: string) => {
      const a = actions.find((x) => x[0] === k);
      return a && !a[4] ? () => void run(a[0], a[5]) : undefined;
    };
    const fn: (() => void) | undefined = (
      {
        j: () => step(1),
        ArrowDown: () => step(1),
        k: () => step(-1),
        ArrowUp: () => step(-1),
        "/": () => searchEl?.focus(),
        p: () => (paused = !paused),
        r: () => void refreshNow(),
        Escape: () => window.close(),
        q: () => window.close(),
        Enter: r && hasKids(r) ? () => toggleExp(r) : undefined,
        g: trig("gc"),
        s: trig("snapshot"),
        x: trig("kill"),
      } as Record<string, (() => void) | undefined>
    )[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  }

  onMount(() => {
    const stopSnapshot = sidebar.onTaskManagerSnapshot((s) => {
      if (!paused) snapshot = s;
    });
    void sidebar.taskManagerGet().then((s) => (snapshot = s));
    return stopSnapshot;
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet revealBtn(path: string)}
  <Button
    variant="outline"
    size="xs"
    class="h-5 px-1.5 text-3xs"
    onclick={() => void run("reveal", { kind: "reveal-file", path })}
  >
    <Icon name="folder-open" class="size-2.5" /><Copy id="sidebar.task_manager.action_reveal" />
  </Button>
{/snippet}

<div class="flex h-screen w-screen flex-col overflow-clip bg-background text-xs text-foreground select-none">
  <header
    class="drag-region flex h-10 shrink-0 items-center gap-2 border-b border-border pr-3"
    style:padding-left="var(--desktop-window-controls-inset, 12px)"
  >
    <Icon name="context" class="size-3.5 shrink-0 text-muted-foreground" />
    <span class="shrink-0 font-semibold tracking-tight"><Copy id="sidebar.task_manager.title" /></span>
    {#if snapshot}
      <div class="flex items-center gap-1 text-2xs tabular-nums" data-no-drag>
        <Badge variant="secondary" class="font-medium text-foreground">{formatMemKb(totals.footprintKb)}</Badge>
        <Badge variant="secondary" class="text-muted-foreground">
          {copyPlain("sidebar.stats.app_processes", { count: totals.count })}
        </Badge>
        <Badge variant="secondary" class="text-muted-foreground">{formatCpuPct(totals.cpuPct)}</Badge>
        {#if totals.leaks > 0}
          <button type="button" class="cursor-pointer" onclick={() => (category = "leaks")}>
            <Badge variant="destructive" class="gap-1">
              <Icon name="alert-triangle" class="size-2.5" /><Copy
                id="sidebar.stats.leaks_badge"
                params={{ count: totals.leaks }}
              />
            </Badge>
          </button>
        {/if}
        {#if snapshot.orphanedCrashpadCount > 0}
          <Button
            variant="outline"
            size="xs"
            class="h-5 gap-1 px-1.5 text-3xs text-warning"
            disabled={busy !== null}
            onclick={() => void run("cleanup", { kind: "cleanup-crashpads" })}
          >
            <Copy id="sidebar.task_manager.orphan_crashpads" params={{ count: snapshot.orphanedCrashpadCount }} />
            <span class="underline"><Copy id="sidebar.task_manager.cleanup_crashpads" /></span>
          </Button>
        {/if}
      </div>
    {/if}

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
            "h-6 w-44 rounded-control border border-border bg-muted/40 pr-6 pl-6.5 text-2xs outline-none focus:border-ring focus:bg-background",
            draftPlaceholder("sidebar.task_manager.search_placeholder"),
          )}
        />
        {#if query}
          <button
            type="button"
            aria-label={copyPlain("sidebar.task_manager.clear_filter")}
            class="absolute right-1.5 inline-flex size-4 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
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
            void run("deep", { kind: "set-deep-metrics", enabled: !(snapshot?.deepMetricsEnabled ?? true) })}
        >
          <Icon name="activity" class="size-3" /><Copy id="sidebar.task_manager.deep_metrics" />
        </Button>
      </Tooltip>
      <Button
        variant={paused ? "secondary" : "ghost"}
        size="xs"
        class={cn("h-6 px-2 text-2xs", !paused && "text-muted-foreground")}
        onclick={() => (paused = !paused)}
      >
        <Icon name={paused ? "play" : "pause"} class="size-3" /><Copy
          id={paused ? "sidebar.task_manager.resume" : "sidebar.task_manager.pause"}
        />
      </Button>
      <Tooltip label={copyPlain("sidebar.task_manager.refresh")} side="bottom" align="end">
        <Button variant="ghost" size="icon-xs" class="size-6 text-muted-foreground" onclick={() => void refreshNow()}>
          <Icon name="refresh" class="size-3" />
        </Button>
      </Tooltip>
    </div>
  </header>

  <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1">
    <div class="flex items-center gap-0.5">
      {#each CATS as id (id)}
        <button
          type="button"
          class={cn(
            "inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-control px-2 text-2xs",
            category === id
              ? "bg-secondary font-medium text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
          onclick={() => (category = id)}
        >
          <Copy id="sidebar.task_manager.filter_{id}" />
          {#if id === "leaks" && totals.leaks > 0}
            <span class="rounded-full bg-destructive/15 px-1 text-3xs font-medium text-destructive tabular-nums">
              {totals.leaks}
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

  <div class="{GRID} shrink-0 border-b border-border px-3 py-1.5">
    {#each COLS as [field, copyKey, left] (field)}
      <button
        type="button"
        class={cn(
          "inline-flex w-full cursor-pointer items-center gap-0.5 text-2xs font-medium",
          left ? "justify-start" : "justify-end",
          sortField === field ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
        onclick={() => toggleSort(field)}
      >
        <Copy id="sidebar.task_manager.{copyKey}" />
        {#if sortField === field}<Icon
            name={sortDir === "desc" ? "chevron-down" : "chevron-up"}
            class="size-2.5 shrink-0"
          />{/if}
      </button>
    {/each}
  </div>

  <div class="scroll-quiet min-h-0 flex-1 overflow-y-auto">
    {#if !snapshot || !visibleRows.length}
      <div class="grid h-full place-items-center text-muted-foreground">
        <Copy id={snapshot ? "sidebar.task_manager.empty" : "sidebar.task_manager.loading"} />
      </div>
    {:else}
      <div role="listbox" aria-label={copyPlain("sidebar.task_manager.title")} class="divide-y divide-border/50">
        {#each visibleRows as row (row.key)}
          {@const isSel = selected?.key === row.key}
          {@const canExp = hasKids(row)}
          {@const isExp = canExp && Boolean(expandedKeys[expKey(row)])}
          {@const t = TONE[row.leakLevel]}
          <div
            class={cn(
              "relative flex items-center text-2xs transition-colors",
              isSel ? "bg-secondary/80" : "hover:bg-muted/40",
              row.isSelf && "opacity-70",
            )}
          >
            {#if canExp}
              <button
                type="button"
                aria-label={copyPlain("sidebar.task_manager.toggle_breakdown")}
                class="absolute left-3 z-10 inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                onclick={() => toggleExp(row)}
              >
                <Icon name={isExp ? "chevron-down" : "chevron-right"} class="size-2.5" />
              </button>
            {/if}
            <button
              type="button"
              role="option"
              aria-selected={isSel}
              class="{GRID} w-full cursor-pointer px-3 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:ring-inset"
              onclick={() => (selectedKey = row.key)}
              ondblclick={() =>
                rowCapabilities(row).canFocus
                  ? void run("focus", {
                      kind: "focus",
                      webContentsId: row.webContentsId,
                      tabUid: row.tabUid,
                      processKind: row.kind,
                    })
                  : canExp && toggleExp(row)}
            >
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="size-4 shrink-0"></span>
                <Icon name={KIND_ICON[row.kind]} class="size-3.5 shrink-0 text-muted-foreground" />
                <div class="min-w-0 flex-1">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate font-medium">{row.title}</span>
                    {#if row.isSelf}<Badge variant="outline" class="h-4 px-1 text-3xs text-muted-foreground">
                        <Copy id="sidebar.task_manager.self_tag" />
                      </Badge>{/if}
                    {#if row.leakLevel !== "none" && row.leakReason}<span
                        class="shrink-0 rounded-sm px-1 text-3xs font-medium tabular-nums {t.badge}"
                      >
                        {row.leakReason}
                      </span>{/if}
                    {#if snapshot.activeSamplingPid === row.pid}<span
                        class="shrink-0 rounded-sm bg-primary/15 px-1 text-3xs font-medium text-primary"
                      >
                        <Copy id="sidebar.task_manager.sampling_badge" />
                      </span>{/if}
                  </div>
                  {#if row.subtitle}<div class="truncate text-3xs text-muted-foreground">{row.subtitle}</div>{/if}
                </div>
              </div>
              <div class="flex flex-col items-end gap-0.5 tabular-nums">
                <span class="font-medium">{formatMemKb(row.footprintKb)}</span>
                <div class="h-0.5 w-full overflow-hidden rounded-full bg-border/70">
                  <div
                    style:width="{Math.min(100, Math.max(2, (row.footprintKb / maxKb) * 100))}%"
                    class="h-full rounded-full {t.bar}"
                  ></div>
                </div>
              </div>
              <div class="flex items-center justify-end gap-1.5 tabular-nums">
                <div class="w-9 shrink-0">
                  <Sparkline values={row.samples.map((s) => s.footprintKb)} width={36} height={14} toneClass={t.text} />
                </div>
                <span
                  class={cn("w-12 truncate text-right text-3xs", row.leakLevel !== "none" && "font-medium", t.text)}
                >
                  {formatGrowthRate(row.growthMbPerHr)}
                </span>
              </div>
              <div class="text-right text-muted-foreground tabular-nums">{formatMemKb(row.jsHeapUsedKb)}</div>
              <div class="text-right text-muted-foreground tabular-nums">
                {#if row.devtoolsAttached}<span class="rounded-sm bg-muted px-1 py-0.5 text-3xs">
                    <Copy id="sidebar.task_manager.devtools_attached" />
                  </span>
                {:else if row.domNodes !== undefined || row.jsEventListeners !== undefined}
                  {formatCompactCount(row.domNodes)}{#if row.jsEventListeners !== undefined}<span class="opacity-50">
                      /
                    </span><span class={row.leakLevel !== "none" ? "text-foreground" : ""}>
                      {formatCompactCount(row.jsEventListeners)}
                    </span>{/if}
                {/if}
              </div>
              <div
                class={cn(
                  "text-right tabular-nums",
                  row.cpuPct >= 25 ? "font-medium text-warning" : "text-muted-foreground",
                )}
              >
                {formatCpuPct(row.cpuPct)}
              </div>
              <div class="text-right text-3xs text-muted-foreground/75 tabular-nums">{row.pid}</div>
            </button>
          </div>
          {#if isExp && row.shellItems}
            {#each row.shellItems as item (item.id)}
              <div class="{GRID} bg-muted/25 px-3 py-1 text-3xs text-muted-foreground">
                <div class="flex min-w-0 items-center gap-1.5 pl-6">
                  <Icon name={SHELL_ICON[item.id]} class="size-3 shrink-0 opacity-75" />
                  <span class="font-medium text-foreground/85">{item.label}</span>
                  <span class="truncate">{item.detail}</span>
                  {#if item.subdetail}<span class="truncate opacity-80">({item.subdetail})</span>{/if}
                </div>
                <div class="text-right font-medium text-foreground/80 tabular-nums">
                  {formatMemKb(item.estimatedKb)}
                </div>
              </div>
            {/each}
          {/if}
          {#if isExp && row.sharedTitles}
            {#each row.sharedTitles as st, i (`${row.key}:s:${i}`)}
              <div class="flex items-center gap-1.5 bg-muted/20 py-1 pr-3 pl-9 text-3xs text-muted-foreground">
                <Icon name="globe" class="size-3 shrink-0 opacity-65" /><span class="truncate">{st}</span>
              </div>
            {/each}
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  {#if allocReport}
    <div class="shrink-0 border-t border-border bg-muted/25 px-3 py-2">
      <div class="mb-1.5 flex items-center justify-between gap-2 text-2xs">
        <div class="flex min-w-0 items-center gap-2">
          <Icon name="activity" class="size-3.5 shrink-0 text-primary" />
          <span class="font-semibold"><Copy id="sidebar.task_manager.alloc_title" /></span>
          <span class="truncate text-muted-foreground">
            <Copy
              id="sidebar.task_manager.alloc_summary"
              params={{
                title: allocReport.processTitle,
                amount: formatMemKb(allocReport.totalAllocatedKb),
                seconds: (allocReport.durationMs / 1000).toFixed(1),
              }}
            />
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          {#if allocReport.savedPath}{@render revealBtn(allocReport.savedPath)}{/if}
          <Button
            variant="ghost"
            size="icon-xs"
            class="size-5.5 text-muted-foreground"
            onclick={() => (dismissedAt = allocReport.finishedAt)}
          >
            <Icon name="x" class="size-3" />
          </Button>
        </div>
      </div>
      {#if !allocReport.hotspots.length}
        <div class="text-2xs text-muted-foreground"><Copy id="sidebar.task_manager.alloc_empty" /></div>
      {:else}
        <div class="scroll-quiet flex max-h-28 flex-col gap-0.5 overflow-y-auto text-3xs tabular-nums">
          {#each allocReport.hotspots as sp, i (`${sp.functionName}:${sp.lineNumber}:${i}`)}
            <div class="flex items-center justify-between gap-2 rounded-sm px-1.5 py-0.5 hover:bg-muted/60">
              <div class="flex min-w-0 items-center gap-1.5">
                <span class="truncate font-medium">{sp.functionName}</span>
                {#if sp.url}<span class="truncate text-muted-foreground">
                    {sp.url.split("/").pop()}:{sp.lineNumber}
                  </span>{/if}
              </div>
              <span class="shrink-0 font-medium">{formatMemKb(sp.selfKb)}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <div class="flex shrink-0 flex-col gap-1.5 border-t border-border bg-card/60 px-3 py-2">
    {#if banner}
      <div
        class={cn(
          "flex items-center justify-between gap-2 rounded-control px-2 py-1 text-2xs",
          banner.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-secondary/80",
        )}
      >
        <span class="min-w-0 truncate">{banner.text}</span>
        <div class="flex shrink-0 items-center gap-1">
          {#if banner.path}{@render revealBtn(banner.path)}{/if}
          <button
            type="button"
            class="inline-flex size-4 cursor-pointer items-center justify-center opacity-70 hover:opacity-100"
            onclick={() => (banner = null)}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        </div>
      </div>
    {/if}
    {#if selected}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs tabular-nums">
          <span class="max-w-44 truncate font-semibold">{selected.title}</span>
          {#each details as [id, params] (id)}
            <span class="text-muted-foreground"><Copy id="sidebar.task_manager.{id}" {params} /></span>
          {/each}
        </div>
        <div class="flex shrink-0 items-center gap-1">
          {#each actions as [k, icon, label, variant, disabled, act] (k)}
            <Button {variant} size="xs" disabled={busy !== null || disabled} onclick={() => void run(k, act)}>
              <Icon name={icon} class="size-3" /><Copy id="sidebar.task_manager.{label}" />
            </Button>
          {/each}
        </div>
      </div>
    {/if}
  </div>

  <footer
    class="flex h-6 shrink-0 items-center justify-between border-t border-border px-3 text-3xs text-muted-foreground"
  >
    <span class="truncate"><Copy id="sidebar.task_manager.footer_hints" /></span>
    {#if paused}<span class="font-medium text-warning"><Copy id="sidebar.task_manager.status_paused" /></span>
    {:else if snapshot}<span class="shrink-0 tabular-nums">
        <Copy id="sidebar.task_manager.status_updated" params={{ time: new Date(snapshot.at).toLocaleTimeString() }} />
      </span>{/if}
  </footer>
</div>
