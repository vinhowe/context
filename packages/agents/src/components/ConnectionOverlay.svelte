<script lang="ts">
  import WifiOff from "@lucide/svelte/icons/wifi-off";

  import { cn } from "@context/ui";
  import { computeConnectionStatus } from "../lib/connectionStatus";
  import { issuesStore } from "../lib/issues.svelte";
  import { localConnectionPhase } from "../lib/machines";

  const {
    bottomOffset = true,
  }: {
    bottomOffset?: boolean | undefined;
  } = $props();

  const status = $derived(computeConnectionStatus(localConnectionPhase(), issuesStore.connection));
</script>

{#if !status.healthy}
  <div
    role="status"
    aria-live="polite"
    aria-label={status.title}
    data-connection-indicator
    data-connection-state={status.kind}
    class={cn(
      "pointer-events-none absolute left-3 z-30 inline-flex items-center gap-1.5 rounded-panel border bg-surface/95 px-2.5 py-1 text-2xs text-foreground shadow-sm backdrop-blur",
      bottomOffset ? "bottom-8" : "bottom-3",
      status.kind === "offline" ? "border-destructive/40" : "border-border",
    )}
  >
    {#if status.kind === "offline"}
      <WifiOff class="size-3 shrink-0 text-destructive" strokeWidth={1.75} />
    {:else}
      <span class="size-1.5 shrink-0 animate-pulse rounded-full bg-draft motion-reduce:animate-none"></span>
    {/if}
    <span class="ui-trim text-muted-foreground">{status.label}</span>
  </div>
{/if}
