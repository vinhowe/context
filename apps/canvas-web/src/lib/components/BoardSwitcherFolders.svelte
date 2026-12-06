<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import type { FolderFilter } from "#lib/board-switcher-model";
  import type { FolderSummary } from "#lib/boards-api";
  import { Button, Icon, Tooltip } from "@context/ui";

  interface Props {
    folders: FolderSummary[];
    folderFilter: FolderFilter;
    onSelectFilter: (next: FolderFilter) => void;
    onRenameFolder: (folder: FolderSummary) => void;
    onDeleteFolder: (folder: FolderSummary) => void;
  }

  const { folders, folderFilter, onSelectFilter, onRenameFolder, onDeleteFolder }: Props = $props();
  const copyStore = getCopyStore();
  const renameFolderLabel = $derived(copyText(copyStore, "folders.rename").text);
  const deleteFolderLabel = $derived(copyText(copyStore, "folders.delete").text);
</script>

<div class="flex flex-wrap items-center gap-1">
  <Button variant={folderFilter.kind === "all" ? "default" : "ghost"} onclick={() => onSelectFilter({ kind: "all" })}>
    <Copy id="boards.all_view" />
  </Button>
  {#each folders as folder (folder.id)}
    {@const selected = folderFilter.kind === "folder" && folderFilter.folderId === folder.id}
    <div class="inline-flex items-center rounded-panel border border-border bg-background/60 p-1">
      <Button
        data-folder-toggle={folder.id}
        variant={selected ? "default" : "ghost"}
        class="h-6 px-2"
        onclick={() => onSelectFilter({ kind: "folder", folderId: folder.id })}
      >
        <Icon name="folder" class="size-3" />
        <span>{folder.name}</span>
        <span class="text-2xs opacity-65 tabular-nums">{folder.board_count}</span>
      </Button>
      <Tooltip label={renameFolderLabel} side="bottom">
        <Button
          size="icon"
          variant="ghost"
          class="size-6"
          aria-label={renameFolderLabel}
          onclick={() => onRenameFolder(folder)}
        >
          <Icon name="pencil" class="size-3" />
        </Button>
      </Tooltip>
      <Tooltip label={deleteFolderLabel} side="bottom">
        <Button
          size="icon"
          variant="ghost"
          class="size-6 text-muted-foreground hover:text-destructive"
          aria-label={deleteFolderLabel}
          onclick={() => onDeleteFolder(folder)}
        >
          <Icon name="trash" class="size-3" />
        </Button>
      </Tooltip>
    </div>
  {/each}
  <Button
    variant={folderFilter.kind === "unfiled" ? "default" : "ghost"}
    onclick={() => onSelectFilter({ kind: "unfiled" })}
  >
    <Copy id="boards.unfiled_section" />
  </Button>
</div>
