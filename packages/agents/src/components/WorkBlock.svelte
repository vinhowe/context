<script lang="ts">
  import { Icon, cn, type IconName } from "@context/ui";
  import type { Snippet } from "svelte";

  const {
    icon,
    expanded,
    failed = false,
    toolName,
    onToggle,
    header,
    children,
  }: {
    icon: IconName;
    expanded: boolean;
    failed?: boolean | undefined;
    toolName?: string | undefined;
    onToggle: (open: boolean) => void;
    header: Snippet;
    children: Snippet;
  } = $props();
</script>

<details
  class={cn(
    "group/work overflow-hidden rounded-panel border bg-card text-card-foreground",
    failed && "border-destructive/40",
  )}
  open={expanded}
  ontoggle={(event) => onToggle(event.currentTarget.open)}
  data-tool-name={toolName}
>
  <summary
    class="flex h-7 cursor-default list-none items-center gap-2 px-2 text-xs select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden"
    tabindex="-1"
  >
    <Icon
      name="chevron-right"
      class="size-3 shrink-0 text-muted-foreground transition-transform group-open/work:rotate-90"
    />
    <Icon name={icon} class="size-3.5 shrink-0 text-muted-foreground" />
    {@render header()}
  </summary>
  {#if expanded}
    {@render children()}
  {/if}
</details>
