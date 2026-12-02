<script lang="ts">
  // Prominent floating "Restart to update" pill shown above the bottom-right dev buttons
  // whenever `scripts/redeploy-sidebar.sh` has staged a newer build in `out.next/update.json`.
  import { onMount } from "svelte";
  import { Copy } from "@context/dev-review";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import type { PendingUpdate } from "$shared/ipc";

  const { bottom = 68, right = 10, left }: { bottom?: number; right?: number; left?: number } = $props();

  let update = $state<PendingUpdate | null>(null);
  let restarting = $state(false);

  onMount(() => {
    void window.sidebar.pendingUpdate().then((pending) => {
      update = pending;
    });
    window.sidebar.onUpdateChanged((pending) => {
      update = pending;
      if (!pending) restarting = false;
    });
  });

  const stagedTag = $derived(update ? (update.branch && update.branch !== "main" ? update.branch : update.sha) : "");
  const stagedTooltip = $derived(
    update
      ? `${[update.branch, update.sha, update.dirty ? "dirty" : ""].filter(Boolean).join(", ")}: ${update.subject}`
      : "",
  );

  function restart(): void {
    if (restarting) return;
    restarting = true;
    window.sidebar.restartToUpdate();
  }
</script>

{#if update}
  <button
    type="button"
    tabindex={-1}
    data-dev-overlay="true"
    data-update-bubble="true"
    disabled={restarting}
    title={stagedTooltip}
    style={left !== undefined
      ? `bottom: ${bottom}px; left: ${left}px; z-index: 93;`
      : `bottom: ${bottom}px; right: ${right}px; z-index: 93;`}
    class="fixed flex max-w-64 items-center gap-1.5 rounded-full border border-amber-400/70 bg-amber-400 px-3 py-1.5 text-xs font-medium text-zinc-950 shadow-lg transition hover:bg-amber-300 disabled:opacity-75"
    onpointerdown={(e) => e.preventDefault()}
    onclick={restart}
  >
    <RefreshCw class="size-3.5 shrink-0 {restarting ? 'animate-spin motion-reduce:animate-none' : ''}" />
    {#if restarting}
      <Copy id="dev.build.restarting" />
    {:else}
      <span class="shrink-0"><Copy id="dev.build.restart" /></span>
      <span class="truncate rounded-full bg-background/15 px-1.5 py-0.5 text-2xs tabular-nums">{stagedTag}</span>
    {/if}
  </button>
{/if}
