<script lang="ts" module>
  import { type VariantProps, tv } from "tailwind-variants";

  const kbdVariants = tv({
    base: "ui-trim pointer-events-none inline-flex w-fit shrink-0 items-center justify-center font-sans leading-none font-medium text-muted-foreground select-none in-data-[slot=tooltip-content]:border-transparent in-data-[slot=tooltip-content]:bg-background/20 in-data-[slot=tooltip-content]:text-background dark:in-data-[slot=tooltip-content]:bg-background/10",
    variants: {
      variant: {
        default:
          "h-4 min-w-4 gap-0.5 rounded-sm border border-(--separator-color) bg-muted/65 px-1 text-3xs in-data-[slot=button]:ml-0.5 in-data-[variant=default]:border-primary-foreground/20 in-data-[variant=default]:bg-primary-foreground/12 in-data-[variant=default]:text-primary-foreground/80 in-data-[variant=destructive]:border-destructive/20 in-data-[variant=destructive]:bg-destructive/15 in-data-[variant=destructive]:text-destructive [&_svg:not([class*='size-'])]:size-2.5",
        keycap:
          "h-5 min-w-5 rounded-sm border border-(--separator-color) bg-muted/75 px-1.5 text-2xs shadow-[0_1px_0_var(--separator-color)] [&_svg:not([class*='size-'])]:size-3",
        muted: "h-5 min-w-5 gap-1 rounded-xs bg-muted px-1 text-3xs [&_svg:not([class*='size-'])]:size-3",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  });

  type KbdVariant = VariantProps<typeof kbdVariants>["variant"];
</script>

<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "./utils.ts";

  const {
    variant = "default",
    class: className,
    children,
    ...restProps
  }: HTMLAttributes<HTMLElement> & {
    variant?: KbdVariant;
  } = $props();
</script>

<kbd data-slot="kbd" class={cn(kbdVariants({ variant }), className)} {...restProps}>
  {@render children?.()}
</kbd>
