<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "#lib/utils";

  type KbdProps = HTMLAttributes<HTMLElement> & {
    children?: Snippet;
  };

  const { class: className, children, ...rest }: KbdProps = $props();
</script>

<kbd
  data-slot="kbd"
  class={cn(
    "ui-trim pointer-events-none inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/75 px-1.5 font-sans text-[11px] leading-none font-medium text-muted-foreground shadow-[0_1px_0_var(--color-border)] select-none [&_svg:not([class*='size-'])]:size-3",
    className,
  )}
  {...rest}
>
  {@render children?.()}
</kbd>
