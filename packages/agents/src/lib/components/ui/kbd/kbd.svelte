<script lang="ts">
  import { cn, type WithElementRef } from "../../../utils.js";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLElement>> = $props();
</script>

<kbd
  bind:this={ref}
  data-slot="kbd"
  class={cn(
    "ui-trim pointer-events-none inline-flex h-4 w-fit min-w-4 items-center justify-center gap-0.5 rounded-sm border border-border/75 bg-muted/65 px-1 font-sans text-[0.625rem] leading-none font-medium text-muted-foreground select-none in-data-[slot=button]:ml-0.5 in-data-[slot=tooltip-content]:border-transparent in-data-[slot=tooltip-content]:bg-background/20 in-data-[slot=tooltip-content]:text-background in-data-[variant=default]:border-primary-foreground/20 in-data-[variant=default]:bg-primary-foreground/12 in-data-[variant=default]:text-primary-foreground/80 dark:in-data-[slot=tooltip-content]:bg-background/10 [&_svg:not([class*='size-'])]:size-2.5",
    className,
  )}
  {...restProps}
>
  {@render children?.()}
</kbd>
