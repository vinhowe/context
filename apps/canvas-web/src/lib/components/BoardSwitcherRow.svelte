<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Archive, ArchiveArrowUp, Pencil, Trash } from "@lucide/svelte";
  import type { BoardSummary } from "#lib/boards-api";
  import Button from "#lib/components/ui/button/Button.svelte";

  interface Props {
    board: BoardSummary;
    isCurrent: boolean;
    highlighted: boolean;
    onHover: () => void;
    onOpen: () => void;
    onEdit: () => void;
    onToggleArchive: () => void;
    onDelete: () => void;
  }

  const { board, isCurrent, highlighted, onHover, onOpen, onEdit, onToggleArchive, onDelete }: Props = $props();
</script>

<div
  role="option"
  tabindex="-1"
  aria-selected={highlighted}
  data-board-id={board.id}
  class="flex items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-xs transition-colors {highlighted
    ? 'bg-muted text-foreground'
    : 'text-foreground/90 hover:bg-muted/60'}"
  onmouseenter={onHover}
>
  <button
    type="button"
    data-board-item={board.id}
    class="flex min-w-0 flex-1 items-center gap-2 text-left"
    onfocus={onHover}
    onclick={onOpen}
  >
    <span class="truncate font-medium">{board.title}</span>
    {#if isCurrent}
      <span class="rounded-sm border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium">
        <Copy id="boards.current_badge" />
      </span>
    {/if}
    {#if board.archived}
      <span class="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
        <Copy id="boards.archived_badge" />
      </span>
    {/if}
    {#each board.tags as tag (tag)}
      <span class="rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
        {tag}
      </span>
    {/each}
  </button>
  <div class="flex shrink-0 items-center gap-0.5">
    <Button size="icon" variant="ghost" title="Edit board" onclick={onEdit}>
      <Pencil class="size-3.5" />
    </Button>
    <Button
      size="icon"
      variant="ghost"
      title={board.archived ? "Unarchive board" : "Archive board"}
      onclick={onToggleArchive}
    >
      {#if board.archived}
        <ArchiveArrowUp class="size-3.5" />
      {:else}
        <Archive class="size-3.5" />
      {/if}
    </Button>
    <Button
      size="icon"
      variant="ghost"
      data-board-delete={board.id}
      class="text-muted-foreground hover:text-destructive"
      title="Delete board"
      onclick={onDelete}
    >
      <Trash class="size-3.5" />
    </Button>
  </div>
</div>
