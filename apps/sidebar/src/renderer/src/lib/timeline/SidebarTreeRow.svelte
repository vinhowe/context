<script lang="ts">
  // Structural layout shell for every outline-style sidebar row (Timeline & All views).
  // Knows nothing about domain types (tasks, agents, tabs, editing); enforces only the
  // geometry invariants that keep rows aligned with the Outliner:
  //   1. Single outer box (`relative flex items-start gap-1.5 rounded-control px-1.5 py-0.5` + `rowTint`).
  //   2. Stretched <GutterRow> so ancestor indent rails always span 100% of row height.
  //   3. Line-1 anchored `trailing` slot (`mt-px h-4` < 18.85px line height) that fades via
  //      opacity (never `display: none`) when `actions` exist.
  //   4. Strictly out-of-flow `actions` strip (`absolute top-0.5 right-0.5 h-5`) so hover
  //      controls can never shift row height, baseline, or <GutterRow> text width.
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { cn } from "@context/ui";
  import GutterRow from "../GutterRow.svelte";
  import { rowTint } from "../stance";

  const {
    depth = 0,
    selected = false,
    focused = false,
    visual = false,
    radius = "rounded-control",
    rowId,
    dropLine = null,
    dropDepth,
    class: className,
    mark,
    children,
    trailing,
    actions,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    depth?: number;
    selected?: boolean;
    focused?: boolean;
    visual?: boolean;
    radius?: string;
    rowId?: string | undefined;
    dropLine?: "before" | "after" | "into" | null;
    dropDepth?: number | undefined;
    class?: string | undefined;
    mark: Snippet;
    children: Snippet;
    trailing?: Snippet | undefined;
    actions?: Snippet | undefined;
  } = $props();

  const tint = $derived(rowTint(null, selected || visual, focused, visual));
  const lineDepth = $derived(dropDepth ?? depth);
  const dropIndentStyle = $derived(lineDepth > 1 ? `left: ${(lineDepth - 1) * 14 + 6}px; right: 4px;` : undefined);
</script>

<div
  {...rest}
  data-sidebar-row={rowId}
  class={cn(
    "group/row relative flex items-start gap-1.5 px-1.5 py-0.5 transition-colors",
    radius,
    tint,
    dropLine === "into" && "bg-ring/10 ring-1 ring-inset ring-ring",
    className,
  )}
>
  {#if dropLine === "before"}
    <span class="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-ring" style={dropIndentStyle}
    ></span>
  {:else if dropLine === "after"}
    <span class="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-ring" style={dropIndentStyle}
    ></span>
  {/if}
  <GutterRow {depth} {selected} {mark}>
    {@render children()}
  </GutterRow>
  {#if trailing}
    <span
      data-row-trailing
      class={cn("mt-px flex h-4 shrink-0 items-center gap-1.5", actions && "group-hover/row:opacity-0")}
    >
      {@render trailing()}
    </span>
  {/if}
  {#if actions}
    <span
      data-row-action
      class={cn(
        "absolute top-0.5 right-0.5 z-10 hidden h-5 items-center rounded-r-control bg-linear-to-l to-transparent pr-0.5 pl-5 group-hover/row:flex",
        selected ? "from-sidebar-accent from-75% via-sidebar-accent/95" : "from-sidebar from-75% via-sidebar/95",
      )}
    >
      {@render actions()}
    </span>
  {/if}
</div>
