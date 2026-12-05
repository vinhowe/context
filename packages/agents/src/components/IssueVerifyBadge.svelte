<script lang="ts">
  import { Icon, cn, type IconName } from "@context/ui";
  import {
    verifyStatusLabel,
    verifyStatusTitle,
    verifyTargetAppLabel,
    verifyTargetStateLabel,
    verifyTargetTitle,
    type VerifyBuildState,
    type VerifyBuildStatus,
  } from "../lib/verify-status";

  const {
    status,
    onRestartToUpdate,
  }: {
    status: VerifyBuildStatus | null;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  const PILL_BASE =
    "inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1.5 text-[0.6875rem] leading-none font-medium";
  const STAGED_ACTION =
    "cursor-pointer border-amber-500/40 bg-amber-500/15 text-amber-700 transition hover:bg-amber-500/25 disabled:opacity-60 dark:text-amber-300";
  const PILL_META: Record<
    VerifyBuildState,
    { readonly icon: IconName; readonly tone: string; readonly iconCls?: string }
  > = {
    live: { icon: "check-circle", tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
    staged: { icon: "refresh", tone: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
    not_deployed: {
      icon: "clock",
      tone: "border-amber-500/30 bg-muted/60 text-muted-foreground",
      iconCls: "text-warning",
    },
    unknown: { icon: "circle-dashed", tone: "bg-muted/60 text-muted-foreground" },
  };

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

{#snippet statePill(state: VerifyBuildState, label: string, title: string, restartable: boolean, prefix = "")}
  {@const meta = PILL_META[state]}
  {#if state === "staged" && restartable}
    <button
      type="button"
      tabindex={-1}
      disabled={restarting}
      {title}
      onclick={handleRestart}
      class={cn(PILL_BASE, STAGED_ACTION)}
    >
      <Icon name="refresh" class={cn("size-3 shrink-0", restarting && "animate-spin motion-reduce:animate-none")} />
      <span>{prefix}{restarting ? "Restarting" : label}</span>
    </button>
  {:else}
    <span {title} class={cn(PILL_BASE, meta.tone)}>
      <Icon name={meta.icon} class={cn("size-3 shrink-0", meta.iconCls)} />
      <span>{prefix}{label}</span>
    </span>
  {/if}
{/snippet}

{#if status && multiTargets}
  <span class="inline-flex flex-wrap items-center gap-1" data-verify-targets="multi">
    {#each multiTargets as target (target.app)}
      {@render statePill(
        target.state,
        verifyTargetStateLabel(target.state),
        verifyTargetTitle(target, status.fixSha),
        Boolean(onRestartToUpdate) && target.state === "staged" && target.app === "sidebar",
        `${verifyTargetAppLabel(target.app)}: `,
      )}
    {/each}
  </span>
{:else if status && status.state !== "unknown"}
  {@render statePill(status.state, verifyStatusLabel(status.state), verifyStatusTitle(status), canRestart)}
{/if}
