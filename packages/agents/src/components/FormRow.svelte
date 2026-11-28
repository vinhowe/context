<script lang="ts">
  import { Kbd } from "../lib/components/ui/kbd";
  import { cn } from "../lib/utils";
  import type { Text as Shown } from "../lib/copy";
  import Text from "./Text.svelte";

  /** One row of the new-thread form: its name, the chosen value, and the key that picks it. */
  const {
    id,
    label,
    chosen,
    keyName,
    first,
    cursor,
    active,
    onpick,
  }: {
    id: string;
    label: Shown;
    chosen: { readonly label: Shown; readonly detail?: Shown | undefined } | undefined;
    keyName: string;
    first: boolean;
    cursor: boolean;
    active: boolean;
    onpick: () => void;
  } = $props();
</script>

<button
  class={cn(
    "grid h-9 w-full grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-2 border-l-2 border-transparent pr-3 pl-3 text-left hover:bg-muted/40 sm:grid-cols-[6rem_minmax(0,1fr)_auto] sm:gap-3",
    !first && "border-t border-t-border",
    cursor && "bg-muted/60",
    cursor && (active ? "border-l-primary" : "border-l-muted-foreground/40"),
  )}
  tabindex="-1"
  data-nav-id={id}
  data-cursor={cursor || undefined}
  onclick={onpick}
>
  <span class="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"><Text text={label} /></span>
  <span class="value flex min-w-0 items-baseline gap-2">
    <span class="truncate text-xs"><Text text={chosen?.label ?? "—"} /></span>
    {#if chosen?.detail}
      <span class="truncate text-[0.6875rem] text-muted-foreground"><Text text={chosen.detail} /></span>
    {/if}
  </span>
  <Kbd>{keyName}</Kbd>
</button>
