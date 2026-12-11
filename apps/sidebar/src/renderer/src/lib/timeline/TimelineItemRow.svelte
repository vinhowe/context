<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import { copyPlain } from "../copy";
  import { taskDotClass, type TimelineTask } from "./types";

  const {
    title,
    rowId,
    depth = 1,
    selected = false,
    mutedSelected = false,
    visible = false,
    dragging = false,
    dropLine = null,
    otherTasks = [],
    removeLabel,
    extraAction,
    leading,
    onOpen,
    onSplit,
    onUnsplit,
    onRemove,
    onPointerDown,
  }: {
    title: string;
    rowId?: string;
    depth?: number;
    selected?: boolean;
    mutedSelected?: boolean;
    visible?: boolean;
    dragging?: boolean;
    dropLine?: "before" | "after" | null;
    otherTasks?: readonly TimelineTask[];
    removeLabel: string;
    extraAction?: Snippet;
    leading: Snippet;
    onOpen: (event: MouseEvent) => void;
    onSplit: () => void;
    onUnsplit?: () => void;
    onRemove: () => void;
    onPointerDown?: (event: PointerEvent) => void;
  } = $props();
</script>

<div
  role="listitem"
  data-sidebar-row={rowId}
  onpointerdown={onPointerDown}
  class={cn(
    "group/row relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 transition-colors select-none",
    onPointerDown && "cursor-grab active:cursor-grabbing",
    dragging && "opacity-45",
    selected
      ? "surface-row-selected font-medium text-foreground"
      : mutedSelected
        ? "surface-row-selected-muted text-foreground"
        : "text-sidebar-foreground hover:text-foreground",
  )}
>
  {#if dropLine === "before"}
    <span class="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-ring"></span>
  {:else if dropLine === "after"}
    <span class="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-ring"></span>
  {/if}
  <GutterRow {depth} selected={selected || mutedSelected}>
    {#snippet mark()}
      <GutterMark font="font-sans">
        {@render leading()}
      </GutterMark>
    {/snippet}
    <button
      type="button"
      tabindex={-1}
      class="block w-full truncate text-left font-sans tracking-tight outline-none"
      onclick={onOpen}
    >
      {title}
    </button>
  </GutterRow>
  {#if visible && !selected}
    <span
      class="size-1.5 shrink-0 self-center rounded-full bg-primary/60 group-hover/row:hidden"
      aria-label={copyPlain("browser.multiplex.visible_in_pane")}
    ></span>
  {/if}
  {#if otherTasks.length > 0}
    <span
      class="flex shrink-0 items-center gap-0.5 self-center group-hover/row:hidden"
      aria-label={otherTasks.map((o) => o.name).join(", ")}
    >
      {#each otherTasks.slice(0, 3) as other (other.id)}
        <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
      {/each}
    </span>
  {/if}
  <span data-row-action class="hidden shrink-0 items-center self-center group-hover/row:flex">
    {#if onUnsplit}
      <Tooltip label={copyPlain("browser.multiplex.separate_split")} side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.multiplex.separate_split")}
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onUnsplit();
          }}
        >
          <Icon name="ungroup" class="size-2.5" />
        </Button>
      </Tooltip>
    {:else}
      <Tooltip label={copyPlain("browser.multiplex.open_in_split")} shortcut="⇧Click" side="top">
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.multiplex.open_in_split")}
          class="size-4 text-muted-foreground hover:text-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onSplit();
          }}
        >
          <Icon name="distribute-h" class="size-2.5" />
        </Button>
      </Tooltip>
    {/if}
    {@render extraAction?.()}
    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      aria-label={removeLabel}
      class="size-4 text-muted-foreground hover:text-foreground"
      onclick={(e: MouseEvent) => {
        e.stopPropagation();
        onRemove();
      }}
    >
      <Icon name="x" class="size-2.5" />
    </Button>
  </span>
</div>
