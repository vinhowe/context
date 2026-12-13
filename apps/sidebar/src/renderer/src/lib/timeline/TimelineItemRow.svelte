<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import type { VimMode } from "../editor";
  import GutterMark from "../GutterMark.svelte";
  import InlineVimLine from "../InlineVimLine.svelte";
  import { copyPlain } from "../copy";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import { taskDotClass, type TimelineTask } from "./types";

  const {
    title,
    rowId,
    depth = 1,
    selected = false,
    focused = false,
    visual = false,
    radius = "rounded-control",
    visible = false,
    dragging = false,
    dropLine = null,
    dropDepth,
    editing = null,
    onCommitEdit,
    onCancelEdit,
    onEditMode,
    otherTasks = [],
    removeLabel,
    titleClass,
    extraAction,
    leading,
    subline,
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
    focused?: boolean;
    visual?: boolean;
    radius?: string;
    visible?: boolean;
    dragging?: boolean;
    dropLine?: "before" | "after" | "into" | null;
    dropDepth?: number | undefined;
    editing?: { readonly doc: string; readonly insert: "start" | "end" | false } | null;
    onCommitEdit?: (text: string) => void;
    onCancelEdit?: () => void;
    onEditMode?: (mode: VimMode) => void;
    otherTasks?: readonly TimelineTask[];
    removeLabel?: string;
    titleClass?: string | undefined;
    extraAction?: Snippet;
    leading: Snippet;
    subline?: Snippet;
    onOpen: (event: MouseEvent) => void;
    onSplit: () => void;
    onUnsplit?: () => void;
    onRemove?: () => void;
    onPointerDown?: (event: PointerEvent) => void;
  } = $props();

  const hasTrailing = $derived((visible && !selected) || otherTasks.length > 0);
</script>

{#snippet trailingDots()}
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
{/snippet}

{#snippet rowActions()}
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
    <Tooltip label={copyPlain("browser.multiplex.open_in_split")} shortcut="⌥Click" side="top">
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
  {#if onRemove}
    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      aria-label={removeLabel ?? copyPlain("browser.timeline.close")}
      class="size-4 text-muted-foreground hover:text-foreground"
      onclick={(e: MouseEvent) => {
        e.stopPropagation();
        onRemove();
      }}
    >
      <Icon name="x" class="size-2.5" />
    </Button>
  {/if}
{/snippet}

<SidebarTreeRow
  role="listitem"
  {rowId}
  {depth}
  {selected}
  {focused}
  {visual}
  {radius}
  {dropLine}
  {dropDepth}
  onpointerdown={editing ? undefined : onPointerDown}
  trailing={hasTrailing ? trailingDots : undefined}
  actions={editing ? undefined : rowActions}
  class={cn(
    "select-none",
    onPointerDown && !editing && "cursor-grab active:cursor-grabbing",
    dragging && "opacity-45",
    selected ? "font-medium text-foreground" : "text-sidebar-foreground hover:text-foreground",
  )}
>
  {#snippet mark()}
    <GutterMark font="font-sans">
      {@render leading()}
    </GutterMark>
  {/snippet}
  {#if editing}
    <InlineVimLine
      doc={editing.doc}
      insert={editing.insert}
      onsave={(text: string) => onCommitEdit?.(text)}
      oncancel={() => onCancelEdit?.()}
      onmode={onEditMode}
    />
  {:else}
    <button
      type="button"
      tabindex={-1}
      class="block w-full text-left font-sans tracking-tight outline-none"
      onclick={onOpen}
    >
      <span class={cn("block truncate", titleClass)}>{title}</span>
      {#if subline}
        {@render subline()}
      {/if}
    </button>
  {/if}
</SidebarTreeRow>
