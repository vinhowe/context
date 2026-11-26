<script lang="ts">
import { Separator as SeparatorPrimitive } from "bits-ui";
import { cn } from "$lib/utils";

interface SeparatorProps {
  orientation?: "horizontal" | "vertical";
  class?: string;
}

const { orientation = "vertical", class: className }: SeparatorProps = $props();
</script>

<SeparatorPrimitive.Root
  {orientation}
  decorative
  class={cn(
    "shrink-0 bg-border",
    orientation === "vertical" ? "mx-0.5 h-4 w-px" : "h-px w-full",
    className,
  )}
/>
