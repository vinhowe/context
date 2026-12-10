<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import type { ChromeImportController } from "./chrome-import-state.svelte";

  const { ctrl }: { ctrl: ChromeImportController } = $props();

  const folders = $derived(ctrl.preview?.bookmarkFolders ?? []);

  function hostOf(rawUrl: string): string {
    try {
      return new URL(rawUrl).hostname;
    } catch {
      return rawUrl;
    }
  }
</script>

<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
  <div class="flex items-center gap-1">
    <Button
      variant={ctrl.bookmarkMode === "pin" ? "secondary" : "ghost"}
      size="sm"
      onclick={() => (ctrl.bookmarkMode = "pin")}
    >
      <Icon name="pin" class="size-3.5" />
      <Copy id="browser.chrome_import.bookmark_mode_pin" />
    </Button>
    <Button
      variant={ctrl.bookmarkMode === "tabs" ? "secondary" : "ghost"}
      size="sm"
      onclick={() => (ctrl.bookmarkMode = "tabs")}
    >
      <Icon name="globe" class="size-3.5" />
      <Copy id="browser.chrome_import.bookmark_mode_tabs" />
    </Button>
  </div>
  <div class="flex items-center gap-1">
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectAllBookmarks(true)}>
      <Copy id="browser.chrome_import.select_all" />
    </Button>
    <Button variant="ghost" size="sm" onclick={() => ctrl.selectAllBookmarks(false)}>
      <Copy id="browser.chrome_import.select_none" />
    </Button>
  </div>
</div>

<div class="min-h-56 flex-1 overflow-y-auto px-2 py-2">
  {#if folders.length === 0}
    <p class="py-12 text-center text-xs text-muted-foreground">
      <Copy id="browser.chrome_import.empty_bookmarks" />
    </p>
  {:else}
    <div class="flex flex-col gap-1">
      {#each folders as folder, folderIdx (`${folder.id}:${folderIdx}`)}
        {@const urls = folder.bookmarks.map((b) => b.url)}
        {@const selectedInFolder = urls.filter((u) => ctrl.selectedBookmarkUrls.has(u)).length}
        {@const allChecked = urls.length > 0 && selectedInFolder === urls.length}
        {@const expanded = ctrl.expandedFolders.has(folder.id)}
        <div class="rounded-panel border border-border/70 bg-background">
          <div class="flex items-center gap-2 px-2.5 py-1.5">
            <input
              type="checkbox"
              checked={allChecked}
              indeterminate={selectedInFolder > 0 && !allChecked}
              onchange={() => ctrl.toggleFolderSelection(urls)}
              class="shrink-0 accent-primary"
            />
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              onclick={() => ctrl.toggleFolderExpanded(folder.id)}
            >
              <Icon
                name={expanded ? "chevron-down" : "chevron-right"}
                class="size-3.5 shrink-0 text-muted-foreground"
              />
              <Icon name="folder" class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate text-xs font-medium text-foreground">{folder.path}</span>
              <span class="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                {selectedInFolder} / {urls.length}
              </span>
            </button>
          </div>
          {#if expanded}
            <div class="flex flex-col gap-0.5 border-t border-border/60 px-2 py-1.5">
              {#each folder.bookmarks as bm, bmIdx (`${folder.id}:${bmIdx}:${bm.url}`)}
                {@const checked = ctrl.selectedBookmarkUrls.has(bm.url)}
                <label
                  class={cn(
                    "flex cursor-pointer items-center justify-between gap-2 rounded-control px-2 py-1 text-xs select-none",
                    checked ? "bg-secondary/50 text-foreground" : "text-muted-foreground hover:bg-muted/40",
                  )}
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      {checked}
                      onchange={() => ctrl.toggleBookmarkUrl(bm.url)}
                      class="shrink-0 accent-primary"
                    />
                    <span class="truncate text-foreground">{bm.title}</span>
                  </span>
                  <span class="shrink-0 text-2xs text-muted-foreground">{hostOf(bm.url)}</span>
                </label>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
