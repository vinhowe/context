<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import type { BoardArchiveNotice } from "#lib/board-archive";

  interface Props {
    deletedNotice: string | null;
    archiveNotice: BoardArchiveNotice | null;
    activeBoardId: string;
    isActiveBoardArchived: boolean;
    mediaNoticeCopyId: string | null;
    onDismissDeleted: () => void;
    onUndoArchive: () => void;
    onDismissArchive: () => void;
    onRestoreActiveBoard: () => void;
    onDismissMedia: () => void;
  }

  const {
    deletedNotice,
    archiveNotice,
    activeBoardId,
    isActiveBoardArchived,
    mediaNoticeCopyId,
    onDismissDeleted,
    onUndoArchive,
    onDismissArchive,
    onRestoreActiveBoard,
    onDismissMedia,
  }: Props = $props();

  const copyStore = getCopyStore();
  const dismissLabel = $derived(copyText(copyStore, "boards.dismiss_notice").text);

  const showArchiveNotice = $derived(
    archiveNotice !== null && !(isActiveBoardArchived && archiveNotice.boardId === activeBoardId),
  );
</script>

{#if deletedNotice}
  <div class="pointer-events-auto flex max-w-full justify-center">
    <div
      role="status"
      class="surface-pod inline-flex max-w-full min-w-0 items-center gap-2 rounded-pod border px-3 py-1.5 text-xs text-foreground"
    >
      <span class="min-w-0 truncate">
        <Copy id="boards.deleted_notice" params={{ title: deletedNotice }} />
      </span>
      <Button size="icon" variant="ghost" class="size-5 shrink-0" aria-label={dismissLabel} onclick={onDismissDeleted}>
        <Icon name="x" class="size-3" />
      </Button>
    </div>
  </div>
{/if}

{#if isActiveBoardArchived}
  <div class="pointer-events-auto flex max-w-full justify-center">
    <div
      role="status"
      data-archived-board-banner
      class="surface-pod inline-flex max-w-full min-w-0 items-center gap-2 rounded-pod border px-3 py-1.5 text-xs text-foreground"
    >
      <Icon name="archive" class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 truncate">
        <Copy id="boards.viewing_archived_notice" />
      </span>
      <Button
        size="sm"
        variant="outline"
        data-archived-restore
        class="h-6 shrink-0 px-2 text-xs"
        onclick={onRestoreActiveBoard}
      >
        <Icon name="archive-restore" class="size-3" />
        <Copy id="boards.restore_action" />
      </Button>
    </div>
  </div>
{/if}

{#if showArchiveNotice && archiveNotice}
  <div class="pointer-events-auto flex max-w-full justify-center">
    <div
      role="status"
      data-archive-notice={archiveNotice.archived ? "archived" : "restored"}
      class="surface-pod inline-flex max-w-full min-w-0 items-center gap-2 rounded-pod border px-3 py-1.5 text-xs text-foreground"
    >
      <Icon
        name={archiveNotice.archived ? "archive" : "archive-restore"}
        class="size-3.5 shrink-0 text-muted-foreground"
      />
      <span class="min-w-0 truncate">
        <Copy
          id={archiveNotice.archived ? "boards.archived_notice" : "boards.unarchived_notice"}
          params={{ title: archiveNotice.title }}
        />
      </span>
      {#if archiveNotice.archived}
        <Button size="sm" variant="outline" data-archive-undo class="h-6 shrink-0 px-2 text-xs" onclick={onUndoArchive}>
          <Icon name="undo" class="size-3" />
          <Copy id="boards.undo_action" />
        </Button>
      {/if}
      <Button size="icon" variant="ghost" class="size-5 shrink-0" aria-label={dismissLabel} onclick={onDismissArchive}>
        <Icon name="x" class="size-3" />
      </Button>
    </div>
  </div>
{/if}

{#if mediaNoticeCopyId}
  <div class="pointer-events-auto flex justify-center">
    <div
      role="status"
      data-media-notice={mediaNoticeCopyId}
      class="surface-pod inline-flex items-center gap-2 rounded-pod border px-3 py-1.5 text-xs text-foreground"
    >
      <Copy id={mediaNoticeCopyId} />
      <Button size="icon" variant="ghost" class="size-5" aria-label={dismissLabel} onclick={onDismissMedia}>
        <Icon name="x" class="size-3" />
      </Button>
    </div>
  </div>
{/if}
