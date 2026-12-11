<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button, Icon, cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import { taskDotClass, type TimelineTask } from "./types";

  const {
    title,
    selected = false,
    visible = false,
    otherTasks = [],
    removeLabel,
    extraAction,
    leading,
    onOpen,
    onSplit,
    onRemove,
    onDragStart,
    onDragEnd,
  }: {
    title: string;
    selected?: boolean;
    visible?: boolean;
    otherTasks?: readonly TimelineTask[];
    removeLabel: string;
    extraAction?: Snippet;
    leading: Snippet;
    onOpen: (event: MouseEvent) => void;
    onSplit: () => void;
    onRemove: () => void;
    onDragStart?: (event: DragEvent) => void;
    onDragEnd?: () => void;
  } = $props();
</script>

<div
  role="listitem"
  draggable={Boolean(onDragStart)}
  ondragstart={onDragStart}
  ondragend={onDragEnd}
  class={cn(
    "group/row flex h-6 items-center gap-1 rounded-control px-1 text-xs transition-colors",
    onDragStart && "cursor-grab active:cursor-grabbing",
    selected
      ? "bg-secondary font-medium text-secondary-foreground"
      : visible
        ? "bg-sidebar-accent/60 text-foreground"
        : "text-sidebar-foreground hover:bg-sidebar-accent",
  )}
>
  <button
    type="button"
    tabindex={-1}
    class="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
    onclick={onOpen}
  >
    {@render leading()}
    <span class="min-w-0 flex-1 truncate">{title}</span>
  </button>
  {#if visible && !selected}
    <span
      class="size-1.5 shrink-0 rounded-full bg-primary/60"
      aria-label={copyPlain("browser.multiplex.visible_in_pane")}
    ></span>
  {/if}
  {#if otherTasks.length > 0}
    <span class="flex shrink-0 items-center gap-0.5" aria-label={otherTasks.map((o) => o.name).join(", ")}>
      {#each otherTasks.slice(0, 3) as other (other.id)}
        <span class={cn("size-1.5 rounded-full", taskDotClass(other.color))}></span>
      {/each}
    </span>
  {/if}
  <Button
    variant="ghost"
    size="icon-xs"
    tabindex={-1}
    aria-label={copyPlain("browser.multiplex.open_in_split")}
    class="opacity-0 transition-opacity group-hover/row:opacity-100"
    onclick={(e: MouseEvent) => {
      e.stopPropagation();
      onSplit();
    }}
  >
    <Icon name="distribute-h" class="size-2.5" />
  </Button>
  {@render extraAction?.()}
  <Button
    variant="ghost"
    size="icon-xs"
    tabindex={-1}
    aria-label={removeLabel}
    class={cn("opacity-0 transition-opacity group-hover/row:opacity-100", selected && "opacity-70")}
    onclick={(e: MouseEvent) => {
      e.stopPropagation();
      onRemove();
    }}
  >
    <Icon name="x" class="size-3" />
  </Button>
</div>
