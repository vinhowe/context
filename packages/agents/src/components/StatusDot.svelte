<script lang="ts">
  import { cn } from "../lib/utils";

  const { status, class: className = "" }: { status: string; class?: string } = $props();

  const tone = $derived(
    ["running", "starting", "preparing", "queued"].includes(status)
      ? "bg-sky-500 animate-pulse"
      : status === "waiting"
        ? "bg-amber-500"
        : status === "failed"
          ? "bg-destructive"
          : "bg-muted-foreground/30",
  );
</script>

<span class={cn("size-1.5 shrink-0", tone, className)} title={status}></span>
