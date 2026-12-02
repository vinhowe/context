<script lang="ts">
  // Prominent floating "Restart to update" pill shown above the bottom-right dev buttons
  // whenever `scripts/redeploy-sidebar.sh` has staged a newer build in `out.next/update.json`.
  import { onMount } from "svelte";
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
    title="{update.sha}: {update.subject}"
    style={left !== undefined
      ? `bottom: ${bottom}px; left: ${left}px; z-index: 93;`
      : `bottom: ${bottom}px; right: ${right}px; z-index: 93;`}
    class="fixed flex items-center gap-1.5 rounded-full border border-amber-400/70 bg-amber-400 px-3 py-1.5 text-xs font-medium text-zinc-950 shadow-lg transition hover:bg-amber-300 disabled:opacity-75"
    onpointerdown={(e) => e.preventDefault()}
    onclick={restart}
  >
    <RefreshCw class="size-3.5 {restarting ? 'animate-spin motion-reduce:animate-none' : ''}" />
    <span>{restarting ? "Restarting…" : "Restart to update"}</span>
  </button>
{/if}
