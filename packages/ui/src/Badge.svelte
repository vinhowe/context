<script lang="ts" module>
  import { type VariantProps, tv } from "tailwind-variants";

  const badgeVariants = tv({
    base: "ui-trim border border-transparent text-3xs font-medium transition-all [&>svg]:size-2.5 group/badge inline-flex w-fit shrink-0 items-center justify-center overflow-hidden whitespace-nowrap focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none",
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        muted: "bg-muted font-normal text-muted-foreground",
        destructive:
          "bg-destructive/10 [a]:hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 text-destructive dark:bg-destructive/20",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground bg-input/20 dark:bg-input/30",
        ghost: "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-5 gap-1 rounded-control [--btn-px:0.5rem] [--btn-icon-px:0.375rem] py-0.5",
        xs: "h-4 gap-0.5 rounded-sm px-1 py-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  });

  type BadgeVariant = VariantProps<typeof badgeVariants>["variant"];
  type BadgeSize = VariantProps<typeof badgeVariants>["size"];
</script>

<script lang="ts">
  import type { HTMLAnchorAttributes } from "svelte/elements";
  import { cn } from "./utils.ts";

  const {
    href,
    class: className,
    variant = "default",
    size = "default",
    children,
    ...restProps
  }: HTMLAnchorAttributes & {
    variant?: BadgeVariant;
    size?: BadgeSize;
  } = $props();
</script>

<svelte:element
  this={href ? "a" : "span"}
  data-slot="badge"
  {href}
  class={cn(badgeVariants({ variant, size }), className)}
  {...restProps}
>
  {@render children?.()}
</svelte:element>
