<script lang="ts">
  // Bottom micro stats dashboard docked beneath the sidebar as a concentric floating island pod:
  // compact 5-column value+sparkline grid (host/mount names on tooltip hover) with an expandable
  // 3-column labeled view, plus inline warning-threshold and remote/mountpoint configuration.
  import { onMount } from "svelte";
  import { Icon, Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import {
    diskSparkRange,
    evaluateDiskSeverity,
    formatGb,
    formatSloc,
    formatWarnRule,
    ruleForMachine,
    warnRuleAsUsedPct,
    type DiskMachine,
    type DiskSeverity,
    type SlocReport,
  } from "$shared/stats";
  import { copyPlain } from "./copy";
  import StatTile from "./StatTile.svelte";
  import StatsHostsEditor from "./StatsHostsEditor.svelte";
  import StatsWarnEditor from "./StatsWarnEditor.svelte";
  import { statsStore } from "./stats.svelte";

  /** Compact view fits 9 disks + 1 SLOC tile = 10 tiles in 2 crisp 5-column rows. */
  const COMPACT_MAX_DISKS = 9;

  onMount(() => {
    statsStore.connect();
  });

  const visibleDisks = $derived(statsStore.expanded ? statsStore.disks : statsStore.disks.slice(0, COMPACT_MAX_DISKS));
  const hiddenCount = $derived(statsStore.expanded ? 0 : Math.max(0, statsStore.disks.length - COMPACT_MAX_DISKS));
  const slocValues = $derived(statsStore.sloc?.samples.map((s) => s.total) ?? []);
  const tileCount = $derived(visibleDisks.length + (statsStore.sloc?.status === "ok" ? 1 : 0));
  const gridCols = $derived(Math.max(1, Math.min(tileCount, statsStore.expanded ? 3 : 5)));

  function tileTone(sev: DiskSeverity): "neutral" | "warn" | "critical" {
    if (sev === "critical" || sev === "offline") return "critical";
    if (sev === "warn") return "warn";
    return "neutral";
  }

  function diskValue(disk: DiskMachine): string {
    if (disk.status === "offline") return copyPlain("sidebar.stats.offline");
    return formatGb(disk.availGb);
  }

  function diskTitle(disk: DiskMachine): string {
    return disk.mount === "/" ? disk.label : `${disk.host} ${disk.mount}`;
  }

  function diskDetail(disk: DiskMachine): string {
    const rule = ruleForMachine(statsStore.config, disk.id);
    if (disk.status === "offline") return disk.error ?? copyPlain("sidebar.stats.offline");
    return `${formatGb(disk.availGb)} free of ${formatGb(disk.totalGb)}, ${Math.round(disk.usedPct)}% (warn ${formatWarnRule(rule)})`;
  }

  function slocDetail(sloc: SlocReport): string {
    const top = sloc.languages
      .slice(0, 3)
      .map((l) => `${l.name} ${formatSloc(l.lines)}`)
      .join(", ");
    return top ? `${formatSloc(sloc.total)} lines (${top})` : `${formatSloc(sloc.total)} lines`;
  }

  function sparkValues(disk: DiskMachine): number[] {
    return disk.samples.length > 0 ? disk.samples.map((s) => s.usedPct) : [disk.usedPct];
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
    {#if statsStore.disks.length === 0 && statsStore.sloc?.status !== "ok"}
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
            label={disk.label}
            value={diskValue(disk)}
            tooltipTitle={diskTitle(disk)}
            tooltipDetail={diskDetail(disk)}
            values={vals}
            min={range.min}
            max={range.max}
            threshold={disk.status === "offline" ? null : warnPct}
            tone={tileTone(sev)}
            compact={!statsStore.expanded}
            active={statsStore.editingTarget === disk.id}
            onclick={() => editMachine(disk.id)}
          />
        {/each}

        {#if statsStore.sloc?.status === "ok"}
          {@const sloc = statsStore.sloc}
          <StatTile
            label={copyPlain("sidebar.stats.sloc_label")}
            value={formatSloc(sloc.total)}
            tooltipTitle="{sloc.repo} {copyPlain('sidebar.stats.sloc_label')}"
            tooltipDetail={slocDetail(sloc)}
            values={slocValues}
            compact={!statsStore.expanded}
            interactive={false}
          />
        {/if}
      </div>

      {#if statsStore.editingTarget === "hosts"}
        <StatsHostsEditor />
      {:else if statsStore.editingTarget !== null}
        <StatsWarnEditor />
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
