<script lang="ts">
  import { Tooltip, cn } from "@context/ui";

  const { status, class: className = "" }: { status: string; class?: string } = $props();

  const tone = $derived(
    ["running", "starting", "preparing", "queued"].includes(status)
      ? "bg-info animate-pulse"
      : status === "waiting"
        ? "bg-warning"
        : status === "failed"
          ? "bg-destructive"
          : "bg-muted-foreground/30",
  );
</script>

<Tooltip label={status} side="top">
  <span class={cn("size-1.5 shrink-0", tone, className)} aria-label={status}></span>
</Tooltip>
