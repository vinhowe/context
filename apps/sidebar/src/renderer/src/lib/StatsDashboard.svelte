<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // Bottom micro stats dashboard docked beneath the sidebar as a concentric floating island pod:
  // compact 5-column value+sparkline grid (host/mount names on tooltip hover) with an expandable
  // 3-column labeled view, plus inline warning-threshold and remote/mountpoint configuration.
  import { onMount } from "svelte";
  import { Icon, Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import {
    appMemorySparkRange,
    DEFAULT_APP_WARN_GB,
    diskSparkRange,
    evaluateAppMemorySeverity,
    evaluateDiskSeverity,
    formatGb,
    formatSloc,
    formatWarnRule,
    ruleForMachine,
    warnRuleAsUsedPct,
    type AppMemoryStats,
    type DiskMachine,
    type DiskSeverity,
    type MemoryMachine,
    type SlocReport,
  } from "$shared/stats";
  import { copyPlain } from "./copy";
  import StatTile from "./StatTile.svelte";
  import StatTooltipBody from "./StatTooltipBody.svelte";
  import StatsEditor from "./StatsEditor.svelte";
  import UsageLimitsRow from "./UsageLimitsRow.svelte";
  import { statsStore } from "./stats.svelte";

  /** Compact view fits up to 10 tiles across 2 crisp 5-column rows. */
  const COMPACT_MAX_TILES = 10;

  onMount(() => {
    statsStore.connect();
  });

  const slocs = $derived(statsStore.slocs);
  const memories = $derived(statsStore.memories);
  const appMemory = $derived(statsStore.appMemory);
  const reservedCompact = $derived(slocs.length + memories.length + (appMemory ? 1 : 0));
  const maxCompactDisks = $derived(Math.max(1, COMPACT_MAX_TILES - reservedCompact));
  const visibleDisks = $derived(statsStore.expanded ? statsStore.disks : statsStore.disks.slice(0, maxCompactDisks));
  const hiddenCount = $derived(statsStore.expanded ? 0 : Math.max(0, statsStore.disks.length - maxCompactDisks));
  const tileCount = $derived(visibleDisks.length + memories.length + slocs.length + (appMemory ? 1 : 0));
  const gridCols = $derived(Math.max(1, Math.min(tileCount, statsStore.expanded ? 3 : 5)));

  function tileTone(sev: DiskSeverity): "neutral" | "warn" | "critical" {
    if (sev === "critical" || sev === "offline") return "critical";
    if (sev === "warn") return "warn";
    return "neutral";
  }

  function diskValue(machine: { status: string; availGb: number }): string {
    if (machine.status === "offline") return copyPlain("sidebar.stats.offline");
    return formatGb(machine.availGb);
  }

  function diskAriaLabel(disk: DiskMachine): string {
    const place = disk.mount === "/" ? disk.label : `${disk.host} ${disk.mount}`;
    if (disk.status === "offline") return `${place}, ${disk.error ?? copyPlain("sidebar.stats.offline")}`;
    return `${place}, ${formatGb(disk.availGb)} free of ${formatGb(disk.totalGb)}, ${Math.round(disk.usedPct)}%`;
  }

  function memoryAriaLabel(mem: MemoryMachine): string {
    if (mem.status === "offline") return `${mem.label}, ${mem.error ?? copyPlain("sidebar.stats.offline")}`;
    return `${mem.label}, ${formatGb(mem.availGb)} free of ${formatGb(mem.totalGb)}, ${Math.round(mem.usedPct)}%`;
  }

  function slocAriaLabel(sloc: SlocReport): string {
    return `${sloc.repo}, ${formatSloc(sloc.total)} lines across ${sloc.files} files`;
  }

  function appMemoryAriaLabel(app: AppMemoryStats): string {
    return `Context memory ${formatGb(app.totalGb)} across ${app.processCount} processes`;
  }

  function sparkValues(machine: { samples: readonly { usedPct: number }[]; usedPct: number }): number[] {
    return machine.samples.length > 0 ? machine.samples.map((s) => s.usedPct) : [machine.usedPct];
  }

  function editMachine(id: string): void {
    statsStore.editingTarget = statsStore.editingTarget === id ? null : id;
  }

  function toggleSettings(): void {
    statsStore.editingTarget = statsStore.editingTarget ? null : "default";
  }
</script>

<aside aria-label={copyPlain("sidebar.stats.title")} data-stats-dashboard class="shrink-0 px-2 pb-2 select-none">
  <div data-surface="pod" class="surface-pod rounded-pod border p-1.5">
    {#if statsStore.disks.length === 0 && memories.length === 0 && slocs.length === 0 && !appMemory && statsStore.usageLimits.length === 0}
      <div class="flex h-6 items-center justify-between px-1.5 text-2xs text-muted-foreground/80">
        <span><Copy id="sidebar.stats.scanning" /></span>
        <Tooltip label={copyPlain("sidebar.stats.refresh_title")} side="top" align="end">
          <button
            type="button"
            aria-label={copyPlain("sidebar.stats.refresh_title")}
            class="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
            onclick={() => void statsStore.refresh()}
          >
            <Icon name="refresh" class="size-3 {statsStore.polling ? 'animate-spin motion-reduce:animate-none' : ''}" />
          </button>
        </Tooltip>
      </div>
    {:else}
      <UsageLimitsRow plans={statsStore.usageLimits} expanded={statsStore.expanded} />
      <div
        style:grid-template-columns="repeat({gridCols}, minmax(0, 1fr))"
        class="scroll-quiet grid gap-1 overflow-y-auto {statsStore.expanded ? 'max-h-44' : 'max-h-28'}"
      >
        {#each visibleDisks as disk (disk.id)}
          {@const sev = evaluateDiskSeverity(disk, statsStore.config)}
          {@const rule = ruleForMachine(statsStore.config, disk.id)}
          {@const warnPct = warnRuleAsUsedPct(rule, disk.totalGb)}
          {@const vals = sparkValues(disk)}
          {@const range = diskSparkRange(vals, warnPct)}
          <StatTile
            icon="hard-drive"
            label={disk.label}
            value={diskValue(disk)}
            ariaLabel={diskAriaLabel(disk)}
            values={vals}
            min={range.min}
            max={range.max}
            threshold={disk.status === "offline" ? null : warnPct}
            tone={tileTone(sev)}
            compact={!statsStore.expanded}
            active={statsStore.editingTarget === disk.id}
            onclick={() => editMachine(disk.id)}
          >
            {#snippet tooltipBody()}
              <StatTooltipBody {disk} config={statsStore.config} />
            {/snippet}
          </StatTile>
        {/each}

        {#each memories as memory (memory.id)}
          {@const sev = evaluateDiskSeverity(memory, statsStore.config)}
          {@const rule = ruleForMachine(statsStore.config, memory.id)}
          {@const warnPct = warnRuleAsUsedPct(rule, memory.totalGb)}
          {@const vals = sparkValues(memory)}
          {@const range = diskSparkRange(vals, warnPct)}
          <StatTile
            icon="memory"
            label={memory.label.replace(/ mem$/, "")}
            value={diskValue(memory)}
            ariaLabel={memoryAriaLabel(memory)}
            values={vals}
            min={range.min}
            max={range.max}
            threshold={memory.status === "offline" ? null : warnPct}
            tone={tileTone(sev)}
            compact={!statsStore.expanded}
            active={statsStore.editingTarget === memory.id}
            onclick={() => editMachine(memory.id)}
          >
            {#snippet tooltipBody()}
              <StatTooltipBody {memory} config={statsStore.config} />
            {/snippet}
          </StatTile>
        {/each}

        {#each slocs as sloc (sloc.id)}
          <StatTile
            icon="code"
            label={sloc.repo}
            value={sloc.status === "offline" ? copyPlain("sidebar.stats.offline") : formatSloc(sloc.total)}
            ariaLabel={slocAriaLabel(sloc)}
            values={sloc.samples.map((s) => s.total)}
            tone={sloc.status === "offline" ? "critical" : "neutral"}
            compact={!statsStore.expanded}
            onclick={() => {
              statsStore.editingTarget = statsStore.editingTarget === "repos" ? null : "repos";
            }}
          >
            {#snippet tooltipBody()}
              <StatTooltipBody {sloc} />
            {/snippet}
          </StatTile>
        {/each}

        {#if appMemory}
          {@const appWarnGb = statsStore.config.appWarnGb ?? DEFAULT_APP_WARN_GB}
          {@const appVals =
            appMemory.samples.length > 0 ? appMemory.samples.map((s) => s.totalGb) : [appMemory.totalGb]}
          {@const appRange = appMemorySparkRange(appVals, appWarnGb)}
          {@const appSev = evaluateAppMemorySeverity(appMemory, statsStore.config)}
          <StatTile
            icon="context"
            label={copyPlain("sidebar.stats.app_label")}
            value={formatGb(appMemory.totalGb)}
            ariaLabel={appMemoryAriaLabel(appMemory)}
            values={appVals}
            min={appRange.min}
            max={appRange.max}
            threshold={appWarnGb}
            tone={tileTone(appSev)}
            compact={!statsStore.expanded}
            onclick={() => sidebar.openTaskManager()}
          >
            {#snippet tooltipBody()}
              <StatTooltipBody {appMemory} config={statsStore.config} />
            {/snippet}
          </StatTile>
        {/if}
      </div>

      {#if statsStore.editingTarget !== null}
        <StatsEditor />
      {/if}

      <div
        class="mt-1.5 flex items-center justify-between gap-1 border-t border-pod-border/50 pt-1 text-2xs text-muted-foreground"
      >
        <Tooltip
          label={copyPlain(statsStore.expanded ? "sidebar.stats.compact_title" : "sidebar.stats.expand_title")}
          side="top"
          align="start"
        >
          <button
            type="button"
            aria-label={copyPlain(statsStore.expanded ? "sidebar.stats.compact_title" : "sidebar.stats.expand_title")}
            class="ui-trim inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-lg px-2 transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
            onclick={() => statsStore.toggleExpanded()}
          >
            <Icon
              name={statsStore.expanded ? "chevron-down" : "chevron-up"}
              class="size-3 shrink-0"
              strokeWidth={1.9}
            />
            {#if hiddenCount > 0}
              <span class="tabular-nums">+{hiddenCount}</span>
            {:else}
              <span><Copy id={statsStore.expanded ? "sidebar.stats.less" : "sidebar.stats.labels"} /></span>
            {/if}
          </button>
        </Tooltip>

        <div class="flex shrink-0 items-center gap-0.5">
          <Tooltip label={copyPlain("sidebar.stats.settings_title")} side="top" align="end">
            <button
              type="button"
              aria-label={copyPlain("sidebar.stats.settings_title")}
              class="ui-trim inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-lg px-2 transition-colors hover:bg-(--color-pod-hover) hover:text-foreground {statsStore.editingTarget
                ? 'bg-accent text-foreground'
                : ''}"
              onclick={toggleSettings}
            >
              <Icon name="settings" class="size-3 shrink-0" strokeWidth={1.9} />
              <span class="tabular-nums">{formatWarnRule(statsStore.config.defaultWarn)}</span>
            </button>
          </Tooltip>
          <Tooltip label={copyPlain("sidebar.stats.refresh_title")} side="top" align="end">
            <button
              type="button"
              aria-label={copyPlain("sidebar.stats.refresh_title")}
              class="inline-flex size-6 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
              onclick={() => void statsStore.refresh()}
            >
              <Icon
                name="refresh"
                class="size-3 {statsStore.polling ? 'animate-spin motion-reduce:animate-none' : ''}"
                strokeWidth={1.9}
              />
            </button>
          </Tooltip>
        </div>
      </div>
    {/if}
  </div>
</aside>
