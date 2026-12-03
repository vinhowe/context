<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "./utils.ts";

  type FloatingSurfaceKind = "menu" | "palette" | "dialog";

  type FloatingSurfaceProps = HTMLAttributes<HTMLDivElement> & {
    kind?: FloatingSurfaceKind;
    children?: Snippet;
  };

  const { kind = "menu", class: className, children, ...rest }: FloatingSurfaceProps = $props();
</script>

<!-- Non-focus-trapping Tier 1 floating surface (Porcelain/Obsidian Island Pod material + Concentric Geometry):
     menu:    data-surface="pod" + 4px inset (p-1) + R_outer = 10px + 4px = 14px (rounded-pod)
     palette: data-surface="pod" + full-bleed header/footer dividers + overflow-hidden (list body uses p-1)
     dialog:  12px inset (p-3) + R_outer = 6px + 12px = 18px (rounded-dialog) -->
<div
  data-slot="floating-surface"
  data-surface={kind === "dialog" ? undefined : "pod"}
  class={cn(
    "surface-pod border text-foreground",
    kind === "dialog" ? "rounded-dialog p-3" : kind === "palette" ? "overflow-hidden rounded-pod" : "rounded-pod p-1",
    className,
  )}
  {...rest}
>
  {@render children?.()}
</div>
