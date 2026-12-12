<script lang="ts">
  // Rich, zero-overflow breakdown rendered inside a stat tile's inverted tooltip card.
  import { Icon } from "@context/ui";
  import {
    DEFAULT_APP_WARN_GB,
    formatGb,
    formatSloc,
    formatWarnRule,
    ruleForMachine,
    warnRuleAsUsedPct,
    type AppMemoryStats,
    type DiskMachine,
    type MemoryMachine,
    type SlocReport,
    type StatsConfig,
  } from "$shared/stats";
  import { copyPlain } from "./copy";

  interface Props {
    disk?: DiskMachine;
    memory?: MemoryMachine;
    sloc?: SlocReport;
    appMemory?: AppMemoryStats;
    config?: StatsConfig;
  }

  const { disk, memory, sloc, appMemory, config }: Props = $props();

  const BAR_OPACITIES = ["opacity-90", "opacity-65", "opacity-45", "opacity-30", "opacity-20"];

  const rule = $derived(disk && config ? ruleForMachine(config, disk.id) : null);
  const warnPct = $derived(disk && rule ? warnRuleAsUsedPct(rule, disk.totalGb) : null);
  const usedGb = $derived(disk ? Math.max(0, disk.totalGb - disk.availGb) : 0);
  const memRule = $derived(memory && config ? ruleForMachine(config, memory.id) : null);
  const memWarnPct = $derived(memory && memRule ? warnRuleAsUsedPct(memRule, memory.totalGb) : null);
  const memUsedGb = $derived(memory ? Math.max(0, memory.totalGb - memory.availGb) : 0);
  const ramUsedGb = $derived(memory ? Math.max(0, memory.ramTotalGb - memory.ramAvailGb) : 0);
  const swapUsedGb = $derived(memory ? Math.max(0, memory.swapTotalGb - memory.swapFreeGb) : 0);
  const slocDelta = $derived.by(() => {
    const pts = sloc?.samples ?? [];
    if (pts.length < 2) return 0;
    return (pts[pts.length - 1]?.total ?? 0) - (pts[0]?.total ?? 0);
  });

  function formatDelta(n: number): string {
    return `${n > 0 ? "+" : "-"}${formatSloc(Math.abs(n))}`;
  }
</script>

{#if disk}
  <div class="flex w-full min-w-0 flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1">
        <Icon name="hard-drive" class="size-3 shrink-0 opacity-75" />
        <span class="truncate font-semibold">{disk.local ? disk.label : disk.host}</span>
        {#if disk.mount !== "/"}
          <span class="truncate text-2xs font-normal opacity-70">{disk.mount}</span>
        {/if}
      </div>
      {#if disk.status === "ok"}
        <span class="shrink-0 text-2xs font-semibold tabular-nums">{Math.round(disk.usedPct)}%</span>
      {/if}
    </div>

    {#if disk.status === "offline"}
      <div class="text-2xs font-normal opacity-75">{disk.error ?? "SSH unreachable"}</div>
    {:else}
      <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-current/15">
        <div
          style:width="{Math.min(100, Math.max(0, disk.usedPct))}%"
          class="h-full rounded-full bg-current opacity-85"
        ></div>
        {#if warnPct !== null}
          <div style:left="{warnPct}%" class="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-background/90"></div>
        {/if}
      </div>

      <div class="flex flex-col gap-0.5 text-2xs font-normal tabular-nums">
        <div class="flex items-center justify-between gap-2">
          <span class="opacity-70">{copyPlain("sidebar.stats.free", { amount: formatGb(disk.availGb) })}</span>
          <span class="opacity-90">{formatGb(usedGb)} / {formatGb(disk.totalGb)}</span>
        </div>
        {#if rule}
          <div class="flex items-center justify-between gap-2 opacity-70">
            <span>{copyPlain("sidebar.stats.tab_warn")}</span>
            <span>{formatWarnRule(rule)}</span>
          </div>
        {/if}
      </div>
    {/if}
  </div>
{:else if memory}
  <div class="flex w-full min-w-0 flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1">
        <Icon name="memory" class="size-3 shrink-0 opacity-75" />
        <span class="truncate font-semibold">{memory.label}</span>
      </div>
      {#if memory.status === "ok"}
        <span class="shrink-0 text-2xs font-semibold tabular-nums">{Math.round(memory.usedPct)}%</span>
      {/if}
    </div>

    {#if memory.status === "offline"}
      <div class="text-2xs font-normal opacity-75">{memory.error ?? "SSH unreachable"}</div>
    {:else}
      <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-current/15">
        <div
          style:width="{Math.min(100, Math.max(0, memory.usedPct))}%"
          class="h-full rounded-full bg-current opacity-85"
        ></div>
        {#if memWarnPct !== null}
          <div style:left="{memWarnPct}%" class="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-background/90"></div>
        {/if}
      </div>

      <div class="flex flex-col gap-0.5 text-2xs font-normal tabular-nums">
        <div class="flex items-center justify-between gap-2">
          <span class="opacity-70">{copyPlain("sidebar.stats.free", { amount: formatGb(memory.availGb) })}</span>
          <span class="opacity-90">{formatGb(memUsedGb)} / {formatGb(memory.totalGb)}</span>
        </div>
        <div class="flex items-center justify-between gap-2 opacity-80">
          <span>{copyPlain("sidebar.stats.ram_label")}</span>
          <span>{formatGb(ramUsedGb)} / {formatGb(memory.ramTotalGb)}</span>
        </div>
        <div class="flex items-center justify-between gap-2 opacity-80">
          <span>{copyPlain("sidebar.stats.swap_label")}</span>
          <span>{formatGb(swapUsedGb)} / {formatGb(memory.swapTotalGb)}</span>
        </div>
        {#if memRule}
          <div class="flex items-center justify-between gap-2 opacity-70">
            <span>{copyPlain("sidebar.stats.tab_warn")}</span>
            <span>{formatWarnRule(memRule)}</span>
          </div>
        {/if}
      </div>
    {/if}
  </div>
{:else if sloc}
  <div class="flex w-full min-w-0 flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1">
        <Icon name="code" class="size-3 shrink-0 opacity-75" />
        <span class="truncate font-semibold">{sloc.repo}</span>
      </div>
      {#if sloc.status === "ok"}
        <span class="shrink-0 text-2xs tabular-nums">
          <span class="font-semibold">{formatSloc(sloc.total)}</span>
          {#if slocDelta !== 0}
            <span class="ml-1 font-normal opacity-70">{formatDelta(slocDelta)}</span>
          {/if}
        </span>
      {/if}
    </div>

    {#if sloc.status === "offline"}
      <div class="text-2xs font-normal opacity-75">{sloc.error ?? "Repository unreachable"}</div>
    {:else}
      {#if sloc.languages.length > 0 && sloc.total > 0}
        <div class="flex h-1.5 w-full overflow-hidden rounded-full bg-current/15">
          {#each sloc.languages.slice(0, 5) as lang, i (lang.name)}
            <div
              style:width="{(lang.lines / sloc.total) * 100}%"
              class="h-full bg-current {BAR_OPACITIES[i] ?? 'opacity-20'}"
            ></div>
          {/each}
        </div>

        <div class="flex flex-col gap-0.5 text-2xs font-normal tabular-nums">
          {#each sloc.languages.slice(0, 5) as lang, i (lang.name)}
            <div class="flex items-center gap-1.5">
              <span class="size-1.5 shrink-0 rounded-full bg-current {BAR_OPACITIES[i] ?? 'opacity-20'}"></span>
              <span class="min-w-0 flex-1 truncate opacity-90">{lang.name}</span>
              <span class="opacity-65">{lang.files}f</span>
              <span class="w-10 text-right font-medium opacity-95">{formatSloc(lang.lines)}</span>
              <span class="w-7 text-right opacity-70">{Math.round((lang.lines / sloc.total) * 100)}%</span>
            </div>
          {/each}
        </div>
      {/if}

      <div class="flex items-center justify-between gap-2 text-2xs font-normal opacity-65 tabular-nums">
        {#if sloc.samples.length < 2}
          <span>{copyPlain("sidebar.stats.sloc_no_history")}</span>
        {:else}
          <span>{copyPlain("sidebar.stats.sloc_commits", { count: sloc.samples.length })}</span>
        {/if}
        {#if sloc.sha}
          <span>{sloc.sha.slice(0, 7)}</span>
        {/if}
      </div>
    {/if}
  </div>
{:else if appMemory}
  {@const warnGb = config?.appWarnGb ?? DEFAULT_APP_WARN_GB}
  <div class="flex w-full min-w-0 flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1">
        <Icon name="context" class="size-3 shrink-0 opacity-75" />
        <span class="truncate font-semibold">{copyPlain("sidebar.stats.app_label")}</span>
      </div>
      <span class="shrink-0 text-2xs font-semibold tabular-nums">{formatGb(appMemory.totalGb)}</span>
    </div>

    <div class="flex items-center justify-between gap-2 text-2xs font-normal opacity-70 tabular-nums">
      <span>{copyPlain("sidebar.stats.app_processes", { count: appMemory.processCount })}</span>
      <span>
        {copyPlain(
          appMemory.footprintSource === "phys_footprint"
            ? "sidebar.task_manager.basis_footprint"
            : "sidebar.task_manager.basis_working_set",
        )}
      </span>
    </div>

    {#if appMemory.topConsumers.length > 0}
      <div class="flex flex-col gap-0.5 text-2xs font-normal tabular-nums">
        {#each appMemory.topConsumers as item (item.label)}
          <div class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate opacity-85">{item.label}</span>
            <span class="shrink-0 opacity-95">{formatGb(item.footprintMb / 1024)}</span>
          </div>
        {/each}
      </div>
    {/if}

    <div class="flex items-center justify-between gap-2 text-2xs font-normal opacity-65 tabular-nums">
      <span>{copyPlain("sidebar.stats.app_open_hint")}</span>
      <span>>= {formatGb(warnGb)}</span>
    </div>
  </div>
{/if}
