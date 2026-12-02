<script lang="ts">
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import X from "@lucide/svelte/icons/x";
  import type { BrowserDownloadSummary } from "$shared/browser-ipc";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type OverlayRect,
  } from "$shared/browser-overlay";

  const {
    anchor,
    downloads,
    onAction,
  }: {
    anchor: OverlayRect;
    downloads: readonly BrowserDownloadSummary[];
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  const pos = $derived(
    clampPopoverPosition(anchor, OVERLAY_META.downloads.width, {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function downloadPct(dl: BrowserDownloadSummary): number {
    if (dl.totalBytes <= 0) return dl.status === "completed" ? 100 : 40;
    return Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100));
  }
</script>

<div
  class="fixed inset-0 z-50"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onAction({ type: "dismiss" });
  }}
>
  <div
    class="fixed flex w-90 flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    <div class="flex items-center justify-between">
      <span class="text-xs font-medium text-foreground">Downloads</span>
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="flex h-6 items-center gap-1 rounded-sm px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onclick={() => onAction({ type: "clear-downloads" })}
        >
          <Trash2 class="size-3" />
          <span>Clear finished</span>
        </button>
        <button
          type="button"
          title="Close"
          class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          onclick={() => onAction({ type: "dismiss" })}
        >
          <X class="size-3.5" />
        </button>
      </div>
    </div>

    {#if downloads.length === 0}
      <p class="py-4 text-center text-xs text-muted-foreground">No downloads yet.</p>
    {:else}
      <div class="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
        {#each downloads as dl (dl.id)}
          <div class="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
            <div class="min-w-0 flex-1">
              <div class="truncate text-foreground">{dl.filename}</div>
              <div class="mt-0.5 flex items-center gap-2">
                {#if dl.status === "progressing" || dl.status === "paused"}
                  <div class="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                    <div class="h-full bg-foreground" style={`width: ${downloadPct(dl)}%`}></div>
                  </div>
                {/if}
                <span class="shrink-0 font-mono text-2xs text-muted-foreground">
                  {dl.status === "progressing" ? `${downloadPct(dl)}%` : dl.status}, {formatBytes(dl.receivedBytes)}
                </span>
              </div>
            </div>
            {#if dl.status === "progressing"}
              <button
                type="button"
                title="Pause"
                class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "pause" })}
              >
                <Pause class="size-3" />
              </button>
              <button
                type="button"
                title="Cancel"
                class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "cancel" })}
              >
                <X class="size-3" />
              </button>
            {:else if dl.status === "paused"}
              <button
                type="button"
                title="Resume"
                class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "resume" })}
              >
                <Play class="size-3" />
              </button>
              <button
                type="button"
                title="Cancel"
                class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "cancel" })}
              >
                <X class="size-3" />
              </button>
            {:else if dl.status === "completed"}
              <button
                type="button"
                class="h-6 rounded-sm px-2 text-2xs text-foreground hover:bg-accent"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "open" })}
              >
                Open
              </button>
              <button
                type="button"
                title="Reveal in Finder"
                class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                onclick={() => onAction({ type: "download-action", id: dl.id, action: "reveal" })}
              >
                <FolderOpen class="size-3" />
              </button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>
