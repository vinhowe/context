<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { tv, type VariantProps } from "tailwind-variants";
  import { cn } from "#lib/utils";

  const buttonVariants = tv({
    base: "ui-trim inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-control text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:opacity-90",
        ghost: "text-foreground hover:bg-muted",
        outline: "border border-border bg-surface text-foreground hover:bg-muted",
      },
      size: {
        sm: "h-7 gap-1.5 px-2.5",
        icon: "size-7 p-0",
      },
    },
    defaultVariants: {
      variant: "ghost",
      size: "sm",
    },
  });

  type ButtonProps = HTMLButtonAttributes &
    VariantProps<typeof buttonVariants> & {
      children?: Snippet;
    };

  const {
    class: className,
    variant = "ghost",
    size = "sm",
    type = "button",
    children,
    ...rest
  }: ButtonProps = $props();
</script>

<button {type} class={cn(buttonVariants({ variant, size }), className)} {...rest}>
  {@render children?.()}
</button>
