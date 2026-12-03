<script lang="ts">
  import { Icon, Tooltip, type IconName } from "@context/ui";
  // A view's name in the header (glance, the threads view, the pins view, the log): rendered
  // inside the left FloatingBar pod (`h-7`) with `ui-trim` alignment and a 2.5D studio icon.
  // The view title never collapses; optional compact detail (count or date) sits quietly beside it.
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";

  const {
    name,
    icon = "layers",
    count,
    detail,
  }: { name: string; icon?: IconName; count?: number; detail?: string } = $props();
</script>

<Tooltip label={copyPlain("sidebar.view.title")} side="bottom" align="start">
  <h1 class="ui-trim flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground">
    <Icon name={icon} class="size-3.5 shrink-0 text-muted-foreground" />
    <span><Copy id={name} /></span>
  </h1>
</Tooltip>
{#if count !== undefined}
  <span class="ui-trim shrink-0 font-sans text-3xs tabular-nums text-muted-foreground">{count}</span>
{:else if detail}
  <span class="ui-trim min-w-0 truncate font-sans text-3xs text-muted-foreground">{detail}</span>
{/if}
