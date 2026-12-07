<script lang="ts" module>
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import { type VariantProps, tv } from "tailwind-variants";
  import { cn } from "./utils.ts";

  const buttonVariants = tv({
    base: "ui-trim focus-visible:border-ring focus-visible:ring-ring/30 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-control border border-transparent bg-clip-padding text-xs/relaxed font-medium focus-visible:ring-2 aria-invalid:ring-2 active:not-aria-[haspopup]:translate-y-px [&_svg:not([class*='size-'])]:size-4 group/button inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-all outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
    variants: {
      variant: {
        default: "btn-primary-surface",
        outline:
          "border-border bg-surface text-foreground hover:bg-muted dark:bg-input/30 dark:hover:bg-input/50 aria-expanded:bg-muted aria-expanded:text-foreground",
        floating:
          "border-border bg-popover/90 text-foreground shadow-md hover:bg-muted dark:bg-popover/90 dark:hover:bg-popover",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--color-secondary),var(--color-foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "text-foreground hover:bg-(--btn-ghost-hover) hover:text-foreground aria-expanded:bg-(--btn-ghost-hover) aria-expanded:text-foreground",
        destructive:
          "bg-destructive/10 hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/20 text-destructive focus-visible:border-destructive/40 dark:hover:bg-destructive/30",
        "ghost-destructive":
          "text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 focus-visible:border-destructive/40",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-7 gap-1.5 [--btn-px:0.5rem] [--btn-icon-px:0.375rem] text-xs/relaxed [&_svg:not([class*='size-'])]:size-3.5",
        xs: "h-5 gap-1 rounded-sm [--btn-px:0.5rem] [--btn-icon-px:0.375rem] text-3xs [&_svg:not([class*='size-'])]:size-2.5",
        sm: "h-6 gap-1.5 [--btn-px:0.5rem] [--btn-icon-px:0.375rem] text-xs leading-none [&_svg:not([class*='size-'])]:size-3",
        lg: "h-8 gap-1 [--btn-px:0.625rem] [--btn-icon-px:0.5rem] text-xs/relaxed [&_svg:not([class*='size-'])]:size-4",
        icon: "size-7 [--btn-px:0px] p-0 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-xs": "size-5 rounded-sm [--btn-px:0px] p-0 [&_svg:not([class*='size-'])]:size-2.5",
        "icon-sm": "size-6 [--btn-px:0px] p-0 [&_svg:not([class*='size-'])]:size-3",
        "icon-lg": "size-8 [--btn-px:0px] p-0 [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  });

  type ButtonVariant = VariantProps<typeof buttonVariants>["variant"];
  type ButtonSize = VariantProps<typeof buttonVariants>["size"];

  type ButtonProps = HTMLButtonAttributes &
    HTMLAnchorAttributes & {
      variant?: ButtonVariant;
      size?: ButtonSize;
    };
</script>

<script lang="ts">
  const {
    class: className,
    variant = "default",
    size = "default",
    href,
    type = "button",
    disabled,
    children,
    ...restProps
  }: ButtonProps = $props();
</script>

{#if href}
  <a
    data-slot="button"
    data-variant={variant}
    class={cn(buttonVariants({ variant, size }), className)}
    href={disabled ? undefined : href}
    aria-disabled={disabled}
    role={disabled ? "link" : undefined}
    tabindex={disabled ? -1 : undefined}
    {...restProps}
  >
    {@render children?.()}
  </a>
{:else}
  <button
    data-slot="button"
    data-variant={variant}
    class={cn(buttonVariants({ variant, size }), className)}
    {type}
    {disabled}
    {...restProps}
  >
    {@render children?.()}
  </button>
{/if}
