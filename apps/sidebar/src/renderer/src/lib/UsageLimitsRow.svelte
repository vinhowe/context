<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // Top row of the bottom stats pod: compact subscription remaining-quota bars with T3 pace ticks
  // and rich multi-window inverted tooltips. Hidden automatically when no provider reports limits.
  import { onMount } from "svelte";
  import { Icon, Tooltip, type IconName } from "@context/ui";
  import { formatCountdownShort, type UsageLimitPlan, type UsageLimitWindow } from "$shared/stats";
  import { copyPlain } from "./copy";

  interface Props {
    plans: readonly UsageLimitPlan[];
    expanded: boolean;
  }

  const { plans, expanded }: Props = $props();

  let now = $state(Date.now());

  onMount(() => {
    const id = setInterval(() => {
      now = Date.now();
    }, 30_000);
    return () => clearInterval(id);
  });

  const cols = $derived(Math.max(1, Math.min(plans.length, expanded ? 2 : 3)));

  function driverIcon(driver: string): IconName {
    if (driver === "claudeAgent") return "brain";
    if (driver === "codex") return "terminal";
    if (driver === "cursor") return "cursor";
    if (driver === "opencode") return "code";
    if (driver === "muse") return "pen-line";
    return "gauge";
  }

  function surfaceClass(tone: UsageLimitPlan["tone"]): string {
    if (tone === "critical") return "stat-critical-flash bg-destructive/12 hover:bg-destructive/20";
    if (tone === "warn") return "bg-warning/10 hover:bg-warning/15";
    return "bg-(--color-pod-hover) hover:bg-accent/70";
  }

  function toneTextClass(tone: UsageLimitPlan["tone"]): string {
    if (tone === "critical") return "text-destructive";
    if (tone === "warn") return "text-warning";
    return "text-foreground/90";
  }

  function tileBarFillClass(w: UsageLimitWindow): string {
    if (w.remainingPercent <= 5) return "bg-destructive";
    if (w.remainingPercent <= 20 || w.pace === "ahead") return "bg-warning";
    return "bg-foreground/65";
  }

  function tooltipBarFillClass(w: UsageLimitWindow): string {
    if (w.remainingPercent <= 5) return "bg-destructive";
    if (w.remainingPercent <= 20 || w.pace === "ahead") return "bg-warning";
    return "bg-current opacity-85";
  }

  function paceLabel(w: UsageLimitWindow): string | null {
    if (w.remainingPercent === 0) return copyPlain("sidebar.stats.usage_limit_reached");
    if (w.pace === "ahead") return copyPlain("sidebar.stats.usage_pace_ahead");
    if (w.pace === "under") return copyPlain("sidebar.stats.usage_pace_under");
    if (w.pace === "on") return copyPlain("sidebar.stats.usage_pace_on");
    return null;
  }

  function creditsText(plan: UsageLimitPlan): string {
    if (plan.resetCreditsCount <= 0) return "";
    const base = plan.resetCreditsLabel
      ? copyPlain("sidebar.stats.usage_credits_named", {
          count: plan.resetCreditsCount,
          label: plan.resetCreditsLabel,
        })
      : plan.resetCreditsCount === 1
        ? copyPlain("sidebar.stats.usage_credits_one")
        : copyPlain("sidebar.stats.usage_credits_many", { count: plan.resetCreditsCount });
    const exp = formatCountdownShort(plan.resetCreditsNextExpiresAt, now);
    if (!exp || exp === "now") return base;
    // Only call out expiry when within 7 days so long-dated promos stay quiet.
    const ms = plan.resetCreditsNextExpiresAt ? Date.parse(plan.resetCreditsNextExpiresAt) - now : Infinity;
    return ms < 7 * 86_400_000 ? copyPlain("sidebar.stats.usage_credits_expiring", { summary: base, time: exp }) : base;
  }

  function compactSource(sourceLabel: string | undefined): string {
    if (!sourceLabel) return "";
    const parts = sourceLabel
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length <= 2) return parts.join(", ");
    return `${parts.slice(0, 2).join(", ")} +${parts.length - 2}`;
  }

  function planAriaLabel(plan: UsageLimitPlan): string {
    const reset = formatCountdownShort(plan.primaryWindow.resetsAt, now);
    const parts = [plan.label, `${plan.primaryWindow.remainingPercent}% left`];
    if (reset) parts.push(reset === "now" ? "resets now" : `resets in ${reset}`);
    return parts.join(", ");
  }

  function openProviders(plan: UsageLimitPlan): void {
    sidebar.openContext(
      plan.environmentId ? { kind: "providers", environmentId: plan.environmentId } : { kind: "providers" },
    );
  }
</script>

{#if plans.length > 0}
  <div class="mb-1.5 border-b border-pod-border/50 pb-1.5" data-usage-limits-row>
    <div style:grid-template-columns="repeat({cols}, minmax(0, 1fr))" class="grid gap-1">
      {#each plans as plan (plan.id)}
        {@const w = plan.primaryWindow}
        {@const reset = formatCountdownShort(w.resetsAt, now)}
        {@const pace = paceLabel(w)}
        {@const credits = creditsText(plan)}
        {@const source = compactSource(plan.sourceLabel)}
        <Tooltip
          side="top"
          align="center"
          class="block min-w-0"
          tooltipClass="w-56 max-w-[calc(100vw-20px)] flex-col items-stretch p-2.5 whitespace-normal leading-snug"
        >
          {#snippet content()}
            <div class="flex w-full min-w-0 flex-col gap-1.5 text-2xs font-normal">
              <div class="flex items-center justify-between gap-2">
                <span class="flex min-w-0 items-center gap-1 font-semibold">
                  <Icon name={driverIcon(plan.driver)} class="size-3 shrink-0 opacity-75" />
                  <span class="truncate">{plan.label}</span>
                  {#if plan.accountCount > 1}
                    <span class="font-normal opacity-65">
                      {copyPlain("sidebar.stats.usage_accounts", { count: plan.accountCount })}
                    </span>
                  {/if}
                </span>
                {#if pace}
                  <span
                    class="shrink-0 text-3xs {plan.tone === 'critical'
                      ? 'font-medium text-destructive'
                      : plan.tone === 'warn'
                        ? 'font-medium text-warning'
                        : 'opacity-70'}"
                  >
                    {pace}
                  </span>
                {/if}
              </div>

              {#each plan.windows as win (win.id)}
                {@const winReset = formatCountdownShort(win.resetsAt, now)}
                <div class="flex flex-col gap-0.5">
                  <div class="flex items-baseline justify-between gap-2 tabular-nums">
                    <span class="truncate opacity-85">{win.label}</span>
                    <span class="shrink-0 font-semibold">
                      {copyPlain("sidebar.stats.usage_left", { pct: win.remainingPercent })}
                    </span>
                  </div>
                  <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-current/15">
                    <div
                      class="h-full rounded-full {tooltipBarFillClass(win)}"
                      style:width="{win.remainingPercent === 0 ? 0 : Math.max(3, win.remainingPercent)}%"
                    ></div>
                    {#if win.paceRemainingPercent !== null}
                      <div
                        class="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-background/90"
                        style:left="clamp(3px, {win.paceRemainingPercent}%, calc(100% - 3px))"
                      ></div>
                    {/if}
                  </div>
                  {#if winReset || win.paceRemainingPercent !== null}
                    <div class="flex items-center justify-between gap-2 text-3xs opacity-65 tabular-nums">
                      <span>
                        {#if winReset === "now"}
                          {copyPlain("sidebar.stats.usage_resets_now")}
                        {:else if winReset}
                          {copyPlain("sidebar.stats.usage_resets_in", { time: winReset })}
                        {/if}
                      </span>
                      {#if win.paceRemainingPercent !== null}
                        <span>{copyPlain("sidebar.stats.usage_time_left", { pct: win.paceRemainingPercent })}</span>
                      {/if}
                    </div>
                  {/if}
                </div>
              {/each}

              <div class="flex flex-col gap-0.5 border-t border-current/15 pt-1 text-3xs opacity-70 tabular-nums">
                {#if credits}
                  <div class="truncate opacity-95">{credits}</div>
                {/if}
                <div class="flex items-center justify-between gap-2">
                  <span class="shrink-0">{copyPlain("sidebar.stats.usage_open_hint")}</span>
                  {#if source}
                    <span class="min-w-0 truncate text-right">
                      {copyPlain("sidebar.stats.usage_source", { source })}
                    </span>
                  {/if}
                </div>
              </div>
            </div>
          {/snippet}

          <button
            type="button"
            aria-label={planAriaLabel(plan)}
            class="flex w-full min-w-0 cursor-pointer flex-col items-stretch gap-1 rounded-lg px-1.5 py-1.5 text-left transition-colors {surfaceClass(
              plan.tone,
            )}"
            onclick={() => openProviders(plan)}
          >
            <div class="flex w-full items-center justify-between gap-1 leading-none">
              <span
                class="flex min-w-0 items-center gap-1 text-3xs font-medium {plan.tone === 'neutral'
                  ? 'text-muted-foreground'
                  : toneTextClass(plan.tone)}"
              >
                <Icon name={driverIcon(plan.driver)} class="size-2.5 shrink-0 opacity-75" />
                <span class="truncate">{plan.label}</span>
              </span>
              <span class="shrink-0 text-3xs font-semibold tabular-nums {toneTextClass(plan.tone)}">
                {w.remainingPercent}%
              </span>
            </div>
            <div class="relative h-1 w-full">
              <div class="absolute inset-0 overflow-hidden rounded-full bg-foreground/15">
                <div
                  class="h-full rounded-full {tileBarFillClass(w)}"
                  style:width="{w.remainingPercent === 0 ? 0 : Math.max(4, w.remainingPercent)}%"
                ></div>
              </div>
              {#if w.paceRemainingPercent !== null}
                <div
                  class="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
                  style:left="clamp(3px, {w.paceRemainingPercent}%, calc(100% - 3px))"
                ></div>
              {/if}
            </div>
            {#if expanded && (reset || plan.resetCreditsCount > 0)}
              <div
                class="flex items-center justify-between gap-1 text-3xs leading-none text-muted-foreground tabular-nums"
              >
                <span class="truncate">{reset}</span>
                {#if plan.resetCreditsCount > 0}
                  <span class="shrink-0 rounded-sm bg-foreground/8 px-1 py-0.5 text-3xs text-foreground/80">
                    {copyPlain("sidebar.stats.usage_credits_short", { count: plan.resetCreditsCount })}
                  </span>
                {/if}
              </div>
            {/if}
          </button>
        </Tooltip>
      {/each}
    </div>
  </div>
{/if}
