<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Folder, Pencil, Trash } from "@lucide/svelte";
  import type { FolderFilter } from "#lib/board-switcher-model";
  import type { FolderSummary } from "#lib/boards-api";
  import Button from "#lib/components/ui/button/Button.svelte";

  interface Props {
    folders: FolderSummary[];
    folderFilter: FolderFilter;
    onSelectFilter: (next: FolderFilter) => void;
    onRenameFolder: (folder: FolderSummary) => void;
    onDeleteFolder: (folder: FolderSummary) => void;
  }

  const { folders, folderFilter, onSelectFilter, onRenameFolder, onDeleteFolder }: Props = $props();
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
        <Folder class="size-3" />
        <span>{folder.name}</span>
        <span class="text-[11px] opacity-65 tabular-nums">{folder.board_count}</span>
      </Button>
      <Button size="icon" variant="ghost" class="size-6" title="Rename folder" onclick={() => onRenameFolder(folder)}>
        <Pencil class="size-3" />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        class="size-6 text-muted-foreground hover:text-destructive"
        title="Delete folder"
        onclick={() => onDeleteFolder(folder)}
      >
        <Trash class="size-3" />
      </Button>
    </div>
  {/each}
  <Button
    variant={folderFilter.kind === "unfiled" ? "default" : "ghost"}
    onclick={() => onSelectFilter({ kind: "unfiled" })}
  >
    <Copy id="boards.unfiled_section" />
  </Button>
</div>
