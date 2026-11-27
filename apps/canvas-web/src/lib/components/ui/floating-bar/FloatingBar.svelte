<script lang="ts">
import type { Snippet } from "svelte";
import { cn } from "#lib/utils";

interface FloatingBarProps {
  class?: string;
  children?: Snippet;
}

const { class: className, children }: FloatingBarProps = $props();
</script>

<!-- Concentric container: uniform 4px inset (p-1) + R_outer = R_inner (6px) + 4px = 10px -->
<div
  class={cn(
    "pointer-events-auto inline-flex items-center gap-1 rounded-panel border border-border bg-surface/95 p-1 shadow-sm backdrop-blur",
    className,
  )}
>
  {@render children?.()}
</div>
