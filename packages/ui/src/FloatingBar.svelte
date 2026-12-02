<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "./utils.ts";

  type FloatingBarProps = HTMLAttributes<HTMLDivElement> & {
    children?: Snippet;
  };

  const { class: className, children, ...rest }: FloatingBarProps = $props();
</script>

<!-- Concentric sculpted Island Pod container: uniform 4px inset (p-1) + R_outer = R_inner (10px) + 4px = 14px -->
<div
  data-slot="floating-bar"
  data-surface="pod"
  class={cn("surface-pod pointer-events-auto inline-flex items-center gap-1 rounded-pod border p-1", className)}
  {...rest}
>
  {@render children?.()}
</div>
