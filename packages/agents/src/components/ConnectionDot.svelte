<script lang="ts">
  import { computeConnectionStatus } from "../lib/connectionStatus";
  import { issuesStore } from "../lib/issues.svelte";
  import { localConnectionPhase } from "../lib/machines";
  import { cn } from "@context/ui";

  const { class: className = "" }: { class?: string } = $props();

  const status = $derived(computeConnectionStatus(localConnectionPhase(), issuesStore.connection));
</script>

<span
  data-no-drag
  data-connection-indicator
  data-connection-state={status.healthy ? "healthy" : "problem"}
  class={cn("flex shrink-0 items-center gap-1.5 text-[0.625rem] whitespace-nowrap text-muted-foreground", className)}
  title={status.title}
>
  <span
    class={cn(
      "size-1.5 shrink-0 rounded-full",
      status.healthy ? "bg-emerald-500" : "animate-pulse motion-reduce:animate-none bg-amber-500",
    )}
  ></span>
  {#if status.label}{status.label}{/if}
</span>
