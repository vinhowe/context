<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "./utils.ts";

  type SeparatorProps = HTMLAttributes<HTMLDivElement> & {
    orientation?: "horizontal" | "vertical";
    decorative?: boolean;
  };

  const { orientation = "vertical", decorative = true, class: className, ...rest }: SeparatorProps = $props();
</script>

<div
  role={decorative ? "none" : "separator"}
  aria-orientation={decorative ? undefined : orientation}
  data-slot="separator"
  data-orientation={orientation}
  class={cn(
    "shrink-0 bg-(--separator-color)",
    orientation === "vertical" ? "mx-0.5 h-4 w-px" : "h-px w-full",
    className,
  )}
  {...rest}
></div>
