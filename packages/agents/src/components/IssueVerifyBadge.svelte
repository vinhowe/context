<script lang="ts">
  import { Icon, cn } from "@context/ui";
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

  const pillBase =
    "inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1.5 text-[0.6875rem] leading-none font-medium";
  const pillTone = {
    live: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    stagedAction:
      "cursor-pointer border-amber-500/40 bg-amber-500/15 text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-60 dark:text-amber-300",
    staged: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    notDeployed: "border-amber-500/30 bg-muted/60 text-muted-foreground",
    unknown: "bg-muted/60 text-muted-foreground",
  } as const;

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
        <span {title} class={cn(pillBase, pillTone.live)}>
          <Icon name="check-circle" class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else if target.state === "staged" && targetCanRestart}
        <button
          type="button"
          tabindex={-1}
          disabled={restarting}
          {title}
          onclick={handleRestart}
          class={cn(pillBase, pillTone.stagedAction)}
        >
          <Icon name="refresh" class="size-3 shrink-0 {restarting ? 'animate-spin motion-reduce:animate-none' : ''}" />
          <span>{appLabel}: {restarting ? "Restarting" : stateLabel}</span>
        </button>
      {:else if target.state === "staged"}
        <span {title} class={cn(pillBase, pillTone.staged)}>
          <Icon name="refresh" class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else if target.state === "not_deployed"}
        <span {title} class={cn(pillBase, pillTone.notDeployed)}>
          <Icon name="clock" class="size-3 shrink-0 text-warning" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {:else}
        <span {title} class={cn(pillBase, pillTone.unknown)}>
          <Icon name="circle-dashed" class="size-3 shrink-0" />
          <span>{appLabel}: {stateLabel}</span>
        </span>
      {/if}
    {/each}
  </span>
{:else if status && status.state !== "unknown"}
  {@const label = verifyStatusLabel(status.state)}
  {@const title = verifyStatusTitle(status)}
  {#if status.state === "live"}
    <span {title} class={cn(pillBase, pillTone.live)}>
      <Icon name="check-circle" class="size-3 shrink-0" />
      <span>{label}</span>
    </span>
  {:else if status.state === "staged" && canRestart}
    <button
      type="button"
      tabindex={-1}
      disabled={restarting}
      {title}
      onclick={handleRestart}
      class={cn(pillBase, pillTone.stagedAction)}
    >
      <Icon name="refresh" class="size-3 shrink-0 {restarting ? 'animate-spin motion-reduce:animate-none' : ''}" />
      <span>{restarting ? "Restarting" : label}</span>
    </button>
  {:else if status.state === "staged"}
    <span {title} class={cn(pillBase, pillTone.staged)}>
      <Icon name="refresh" class="size-3 shrink-0" />
      <span>{label}</span>
    </span>
  {:else}
    <span {title} class={cn(pillBase, pillTone.notDeployed)}>
      <Icon name="clock" class="size-3 shrink-0 text-warning" />
      <span>{label}</span>
    </span>
  {/if}
{/if}
