<script lang="ts">
  import CheckCircle2 from "@lucide/svelte/icons/check-circle-2";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import Clock from "@lucide/svelte/icons/clock";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";

  import {
    verifyStatusLabel,
    verifyStatusTitle,
    verifyTargetAppLabel,
    verifyTargetStateLabel,
    verifyTargetTitle,
    type VerifyBuildStatus,
  } from "../lib/verify-status";

  const {
    status,
    onRestartToUpdate,
  }: {
    status: VerifyBuildStatus | null;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  let restarting = $state(false);
  const multiTargets = $derived(status?.targets && status.targets.length > 1 ? status.targets : null);
  const canRestart = $derived(
    Boolean(onRestartToUpdate) && status?.state === "staged" && status.targetApp === "sidebar",
  );

  function handleRestart(): void {
    if (!onRestartToUpdate || restarting) return;
    restarting = true;
    onRestartToUpdate();
  }
</script>

{#if status && multiTargets}
  <span class="inline-flex flex-wrap items-center gap-1" data-verify-targets="multi">
    {#each multiTargets as target (target.app)}
      {@const appLabel = verifyTargetAppLabel(target.app)}
      {@const stateLabel = verifyTargetStateLabel(target.state)}
      {@const title = verifyTargetTitle(target, status.fixSha)}
      {@const targetCanRestart = Boolean(onRestartToUpdate) && target.state === "staged" && target.app === "sidebar"}
      {#if target.state === "live"}
        <span
          {title}
          class="inline-flex items-center gap-1 rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-400"
        >
          <CheckCircle2 class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else if target.state === "staged" && targetCanRestart}
        <button
          type="button"
          tabindex={-1}
          disabled={restarting}
          {title}
          onclick={handleRestart}
          class="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-60 dark:text-amber-300"
        >
          <RefreshCw class="size-3 shrink-0 {restarting ? 'animate-spin' : ''}" />
          <span>{appLabel}: {restarting ? "Restarting" : stateLabel}</span>
        </button>
      {:else if target.state === "staged"}
        <span
          {title}
          class="inline-flex items-center gap-1 rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-amber-700 dark:text-amber-300"
        >
          <RefreshCw class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else if target.state === "not_deployed"}
        <span
          {title}
          class="inline-flex items-center gap-1 rounded-sm border border-amber-500/30 bg-muted/60 px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted-foreground"
        >
          <Clock class="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else}
        <span
          {title}
          class="inline-flex items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted-foreground"
        >
          <CircleDashed class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {/if}
    {/each}
  </span>
{:else if status && status.state !== "unknown"}
  {@const label = verifyStatusLabel(status.state)}
  {@const title = verifyStatusTitle(status)}
  {#if status.state === "live"}
    <span
      {title}
      class="inline-flex items-center gap-1 rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-400"
    >
      <CheckCircle2 class="size-3 shrink-0" />
      <span>{label}</span>
    </span>
  {:else if status.state === "staged" && canRestart}
    <button
      type="button"
      tabindex={-1}
      disabled={restarting}
      {title}
      onclick={handleRestart}
      class="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-60 dark:text-amber-300"
    >
      <RefreshCw class="size-3 shrink-0 {restarting ? 'animate-spin' : ''}" />
      <span>{restarting ? "Restarting" : label}</span>
    </button>
  {:else if status.state === "staged"}
    <span
      {title}
      class="inline-flex items-center gap-1 rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-amber-700 dark:text-amber-300"
    >
      <RefreshCw class="size-3 shrink-0" />
      <span>{label}</span>
    </span>
  {:else}
    <span
      {title}
      class="inline-flex items-center gap-1 rounded-sm border border-amber-500/30 bg-muted/60 px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted-foreground"
    >
      <Clock class="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
      <span>{label}</span>
    </span>
  {/if}
{/if}
