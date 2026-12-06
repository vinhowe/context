<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import type { BoardSummary } from "#lib/boards-api";
  import { Button, Icon, Tooltip } from "@context/ui";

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
  const copyStore = getCopyStore();
  const editBoardLabel = $derived(copyText(copyStore, "boards.edit").text);
  const archiveLabel = $derived(copyText(copyStore, board.archived ? "boards.unarchive" : "boards.archive").text);
  const deleteBoardLabel = $derived(copyText(copyStore, "boards.delete").text);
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
    <span class="min-w-0 truncate font-medium">{board.title}</span>
    {#if isCurrent}
      <span
        class="shrink-0 whitespace-nowrap rounded-sm border border-border bg-surface px-1.5 py-0.5 text-3xs font-medium"
      >
        <Copy id="boards.current_badge" />
      </span>
    {/if}
    {#if board.archived}
      <span class="shrink-0 whitespace-nowrap rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
        <Copy id="boards.archived_badge" />
      </span>
    {/if}
    {#each board.tags as tag (tag)}
      <span
        class="max-w-28 shrink-0 truncate whitespace-nowrap rounded-sm border border-border px-1.5 py-0.5 text-3xs text-muted-foreground"
      >
        {tag}
      </span>
    {/each}
  </button>
  <div class="flex shrink-0 items-center gap-0.5">
    <Tooltip label={editBoardLabel} side="top">
      <Button size="icon" variant="ghost" aria-label={editBoardLabel} onclick={onEdit}>
        <Icon name="pencil" class="size-3.5" />
      </Button>
    </Tooltip>
    <Tooltip label={archiveLabel} side="top">
      <Button size="icon" variant="ghost" aria-label={archiveLabel} onclick={onToggleArchive}>
        {#if board.archived}
          <Icon name="archive-restore" class="size-3.5" />
        {:else}
          <Icon name="archive" class="size-3.5" />
        {/if}
      </Button>
    </Tooltip>
    <Tooltip label={deleteBoardLabel} side="top">
      <Button
        size="icon"
        variant="ghost"
        data-board-delete={board.id}
        class="text-muted-foreground hover:text-destructive"
        aria-label={deleteBoardLabel}
        onclick={onDelete}
      >
        <Icon name="trash" class="size-3.5" />
      </Button>
    </Tooltip>
  </div>
</div>
